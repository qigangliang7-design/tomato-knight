import { randomBytes, createHash, scrypt } from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import type { Database } from "./db.js";
import { familyAuth } from "./family-auth.js";
import { familyContext, familyFail as fail } from "./family-context.js";
const derive = promisify(scrypt);
const hash = (s: string) => createHash("sha256").update(s).digest("hex");

export function registerFamilyMembers(app: FastifyInstance, db: Database, options: {setupToken:string; production?:boolean; trialRegistration?:boolean}) {
  const auth=familyAuth(db,options.production), {mutate,audit}=familyContext(db);
  const limited={config:{rateLimit:{max:8,timeWindow:"1 minute"}}};
  app.get('/api/status',async()=>({preview:false,trialRegistration:!!options.trialRegistration,initialized:!!(await db.query('SELECT id FROM parents LIMIT 1')).rows.length,serverTime:new Date().toISOString()}));
  app.post('/api/setup',limited,async(req,reply)=>{
    const b=z.object({token:z.string(),username:z.string().trim().min(3).max(40),password:z.string().min(10).max(128),nickname:z.string().trim().min(1).max(30)}).parse(req.body);
    if(!options.setupToken || hash(b.token)!==hash(options.setupToken)) fail('初始化口令不正确',403);
    const salt=randomBytes(16).toString('hex'), key=await derive(b.password,salt,64) as Buffer;
    const token=await db.transaction(async q=>{
      await q.query('SELECT id FROM families WHERE id=1 FOR UPDATE');
      if((await q.query('SELECT id FROM parents LIMIT 1')).rows.length) fail('已初始化，请登录',409);
      const parent=(await q.query("INSERT INTO parents(family_id,family_role,username,password_hash,display_name) VALUES(1,'owner',$1,$2,'家长') RETURNING id",[b.username,salt+':'+key.toString('hex')])).rows[0];
      await q.query('UPDATE families SET nickname=$1 WHERE id=1',[b.nickname]);
      return auth.createSession(q,1,'parent','家长',parent.id);
    });
    auth.setCookie(reply,token); return {role:'parent'};
  });
  for (const path of ['/api/parents','/api/parents/me']) app.post(path,async req=>{
    await auth.authenticate(req,true);
    fail('每个家庭使用一个家长账号，可在多台设备登录',409);
  });
  app.post('/api/pairing-code',req=>mutate(req,true,async(q,a)=>{
    const code=randomBytes(5).toString('hex').toUpperCase();
    await q.query('UPDATE pairing_codes SET used=true WHERE family_id=$family AND used=false');
    await q.query('INSERT INTO pairing_codes(family_id,code_hash,expires_at) VALUES($family,$1,NULL)',[hash(code)]);
    await audit(q,a,'生成设备配对码',String(a.family_id),{});
    return {code,expiresAt:null};
  }));
  app.post('/api/pair',limited,async(req,reply)=>{
    const b=z.object({code:z.string().trim().max(40),name:z.string().trim().min(1).max(40).default('儿童 iPad')}).parse(req.body);
    const codeHash=hash(b.code.toUpperCase());
    const token=await db.transaction(async q=>{
      // Resolve family before locking, then recheck the code under that lock.
      const initial=(await q.query('SELECT family_id FROM pairing_codes WHERE code_hash=$1',[codeHash])).rows[0];
      if(!initial) fail('配对码无效、已使用或已被新码替换',403);
      const family=(await q.query('SELECT status FROM families WHERE id=$1 FOR UPDATE',[initial.family_id])).rows[0];
      if(!family || family.status!=='active') fail('家庭试用已暂停，请联系管理员',403);
      const code=(await q.query('SELECT * FROM pairing_codes WHERE code_hash=$1 AND family_id=$2 FOR UPDATE',[codeHash,initial.family_id])).rows[0];
      if(!code || code.used || (code.expires_at && new Date(code.expires_at).getTime()<=Date.now())) fail('配对码无效、已使用或已被新码替换',403);
      const issued=await auth.createSession(q,initial.family_id,'child',b.name,null);
      await q.query('UPDATE pairing_codes SET used=true WHERE code_hash=$1',[codeHash]);
      return issued;
    });
    auth.setCookie(reply,token);return {role:'child'};
  });
  app.post('/api/devices/:id/revoke',req=>mutate(req,true,async(q,a)=>{
    const id=z.string().uuid().parse((req.params as any).id);
    const r=await q.query("UPDATE sessions SET revoked=true WHERE family_id=$family AND id=$1 AND role='child' RETURNING id",[id]);
    if(!r.rows.length) fail('设备不存在',404);
    await audit(q,a,'撤销儿童设备',id,{});return {ok:true};
  }));
}
