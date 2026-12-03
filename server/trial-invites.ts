import { createHash, randomBytes, randomUUID, scrypt } from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import type { Database, Queryable } from "./db.js";
import { familyAuth } from "./family-auth.js";
import { familyFail as fail } from "./family-context.js";
const derive=promisify(scrypt);
const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
async function log(q:Queryable,adminId:string|null,action:string,id:string,details:unknown={}) {
  await q.query('INSERT INTO platform_audit(id,admin_id,action,entity_id,details) VALUES($1,$2,$3,$4,$5)',[randomUUID(),adminId,action,id,JSON.stringify(details)]);
}

// A family owner ID is never treated as a platform administrator.
export function trialInvites(db:Database) {
  async function admin(q:Queryable,id:string,sessionId?:string) {
    z.string().uuid().parse(id);
    if(!(await q.query('SELECT id FROM platform_admins WHERE id=$1 AND active=true FOR UPDATE',[id])).rows.length)
      fail('需要平台管理员权限',403);
    if(sessionId && !(await q.query('SELECT id FROM platform_sessions WHERE id=$1 AND admin_id=$2 AND NOT revoked AND expires_at>now() FOR UPDATE',[sessionId,id])).rows.length)
      fail('管理员登录已失效，请重新登录',401);
  }
  async function issue(adminId:string,note='',sessionId?:string) {
    note=z.string().trim().max(200).parse(note);
    return db.transaction(async q=>{
      await admin(q,adminId,sessionId);
      const code=randomBytes(16).toString('hex').toUpperCase(),id=randomUUID();
      const row=(await q.query('INSERT INTO trial_invites(id,code_hash,note,created_by) VALUES($1,$2,$3,$4) RETURNING expires_at',[id,digest(code),note,adminId])).rows[0];
      await log(q,adminId,'创建试用邀请',id,{note});
      return {id,code,expiresAt:row.expires_at};
    });
  }
  async function revoke(adminId:string,id:string,sessionId?:string) {
    z.string().uuid().parse(id);
    return db.transaction(async q=>{
      await admin(q,adminId,sessionId);
      const invite=(await q.query('SELECT * FROM trial_invites WHERE id=$1 FOR UPDATE',[id])).rows[0];
      if(!invite)fail('邀请不存在',404);
      if(invite.used_at)fail('邀请已使用，不能撤销已注册家庭',409);
      if(invite.revoked_at)return;
      await q.query('UPDATE trial_invites SET revoked_at=now() WHERE id=$1',[id]);
      await log(q,adminId,'撤销试用邀请',id);
    });
  }
  async function list(adminId:string,sessionId:string,limit:number,offset:number) {
    return db.transaction(async q=>{
      await admin(q,adminId,sessionId);
      const rows=(await q.query(`SELECT id,note,created_at,expires_at,revoked_at,used_at,used_family_id,
        CASE WHEN used_at IS NOT NULL THEN 'used' WHEN revoked_at IS NOT NULL THEN 'revoked'
        WHEN expires_at<=now() THEN 'expired' ELSE 'active' END AS status
        FROM trial_invites ORDER BY created_at DESC,id DESC LIMIT $1 OFFSET $2`,[limit,offset])).rows;
      const total=(await q.query('SELECT count(*)::int AS n FROM trial_invites')).rows[0].n;
      const families=(await q.query('SELECT count(*)::int AS n FROM families')).rows[0].n;
      const max=(await q.query('SELECT max_families FROM trial_settings WHERE id=1')).rows[0].max_families;
      return {items:rows,total,nextOffset:offset+rows.length<total?offset+rows.length:null,families,maxFamilies:max,remainingFamilies:max===null?null:Math.max(0,max-families)};
    });
  }
  return {issue,revoke,list};
}

export function registerTrialRegistration(app:FastifyInstance,db:Database,production=false) {
  const auth=familyAuth(db,production);
  app.post('/api/register',{config:{rateLimit:{max:8,timeWindow:'1 minute'}}},async(req,reply)=>{
    const b=z.object({code:z.string().trim().min(1).max(128),username:z.string().trim().min(3).max(40),password:z.string().min(10).max(128),nickname:z.string().trim().min(1).max(30),acceptedTrial:z.literal(true)}).parse(req.body);
    const salt=randomBytes(16).toString('hex'),derived=await derive(b.password,salt,64) as Buffer;
    let result:{token:string;familyId:number};
    try {
      result=await db.transaction(async q=>{
        // Single capacity lock serializes different invite registrations too.
        const config=(await q.query('SELECT max_families FROM trial_settings WHERE id=1 FOR UPDATE')).rows[0];
        if(!(await q.query("SELECT id FROM parents WHERE family_id=1 AND family_role='owner'")).rows.length)fail('请先由管理员完成系统初始化',409);
        const invite=(await q.query('SELECT *,expires_at<=now() AS expired FROM trial_invites WHERE code_hash=$1 FOR UPDATE',[digest(b.code.toUpperCase())])).rows[0];
        if(!invite || invite.expired || invite.revoked_at || invite.used_at)fail('邀请码无效、已过期或已使用，请联系邀请你的管理员',409);
        const count=(await q.query('SELECT count(*)::int AS n FROM families')).rows[0].n;
        if(config.max_families!==null && count>=config.max_families)fail('本批试用名额已满，请联系管理员',409);
        if((await q.query('SELECT id FROM parents WHERE username=$1',[b.username])).rows.length)fail('这个账号名已被使用',409);
        const family=(await q.query('INSERT INTO families(nickname) VALUES($1) RETURNING id',[b.nickname])).rows[0];
        const parent=(await q.query("INSERT INTO parents(family_id,family_role,username,password_hash,display_name) VALUES($1,'owner',$2,$3,'家长') RETURNING id",[family.id,b.username,salt+':'+derived.toString('hex')])).rows[0];
        await q.query('INSERT INTO savings_wallet(family_id) VALUES($1)',[family.id]);
        const token=await auth.createSession(q,family.id,'parent','家长',parent.id);
        await q.query('UPDATE trial_invites SET used_at=now(),used_family_id=$2 WHERE id=$1',[invite.id,family.id]);
        await log(q,null,'使用试用邀请',invite.id,{familyId:family.id,acceptedTrial:true,noticeVersion:'trial-v1'});
        return {token,familyId:family.id};
      });
    } catch(e:any) {
      if(e.code==='23505')fail('账号或邀请已被使用，请刷新后重试',409);
      throw e;
    }
    auth.setCookie(reply,result.token);
    return {role:'parent',familyId:result.familyId};
  });
}
