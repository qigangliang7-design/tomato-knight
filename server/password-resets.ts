import {createHash,randomBytes,randomUUID,scrypt} from 'node:crypto';
import {promisify} from 'node:util';
import {z} from 'zod';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {Database,Queryable} from './db.js';
import {platformAuth} from './platform-auth.js';
import {familyFail as fail} from './family-context.js';
const derive=promisify(scrypt),digest=(token:string)=>createHash('sha256').update(token).digest('hex');
const numberId=z.number().int().min(1).max(2147483647);
const paramId=z.coerce.number().int().min(1).max(2147483647);
const invalid=()=>fail('重置凭据无效、已过期或已使用，请联系管理员重新生成',409);
async function log(q:Queryable,adminId:string|null,action:string,parentId:number,familyId:number) {
  await q.query('INSERT INTO platform_audit(id,admin_id,action,entity_id,details) VALUES($1,$2,$3,$4,$5)',
    [randomUUID(),adminId,action,String(parentId),JSON.stringify({familyId})]);
}
export function passwordResets(db:Database) {
  async function issue(req:FastifyRequest,familyId:number,parentId:number,expectedUsername?:string) {
    const admin=await platformAuth(db).authenticate(req);
    numberId.parse(familyId);numberId.parse(parentId);
    return db.transaction(async q=>{
      if(!(await q.query('SELECT id FROM platform_admins WHERE id=$1 AND active=true FOR UPDATE',[admin.id])).rows.length)
        fail('管理员登录已失效，请重新登录',401);
      if(!(await q.query('SELECT id FROM platform_sessions WHERE id=$1 AND admin_id=$2 AND NOT revoked FOR UPDATE',[admin.session_id,admin.id])).rows.length)
        fail('管理员登录已失效，请重新登录',401);
      await q.query('SELECT id FROM families WHERE id=$1 FOR UPDATE',[familyId]);
      const parent=(await q.query("SELECT id,username FROM parents WHERE id=$1 AND family_id=$2 AND family_role='owner' AND disabled_at IS NULL FOR UPDATE",[parentId,familyId])).rows[0];
      if(!(await q.query('SELECT id FROM platform_sessions WHERE id=$1 AND expires_at>clock_timestamp()',[admin.session_id])).rows.length)
        fail('管理员登录已失效，请重新登录',401);
      if(!parent)fail('目标家长账号不存在或已停用',404);
      if(expectedUsername!==undefined && parent.username!==expectedUsername)
        fail('目标账号核对不一致，请刷新后重试',409);
      await q.query('UPDATE password_resets SET revoked_at=clock_timestamp() WHERE parent_id=$1 AND used_at IS NULL AND revoked_at IS NULL',[parentId]);
      const token=randomBytes(32).toString('hex'),id=randomUUID();
      const row=(await q.query('INSERT INTO password_resets(id,family_id,parent_id,token_hash,created_by) VALUES($1,$2,$3,$4,$5) RETURNING expires_at',[id,familyId,parentId,digest(token),admin.id])).rows[0];
      await log(q,admin.id,'生成密码重置凭据',parentId,familyId);
      return {id,token,expiresAt:row.expires_at};
    });
  }
  async function consume(token:string,password:string) {
    if(!z.string().regex(/^[0-9a-f]{64}$/).safeParse(token).success)invalid();
    z.string().min(8).max(128).parse(password);
    // Hash outside the transaction, then recheck expiry after acquiring locks.
    const salt=randomBytes(16).toString('hex'),key=await derive(password,salt,64) as Buffer;
    return db.transaction(async q=>{
      const candidate=(await q.query('SELECT family_id,parent_id FROM password_resets WHERE token_hash=$1',[digest(token)])).rows[0];
      if(!candidate)return invalid();
      // Same family -> parent -> reset order as issuance and family login.
      await q.query('SELECT id FROM families WHERE id=$1 FOR UPDATE',[candidate.family_id]);
      const parent=(await q.query("SELECT id FROM parents WHERE id=$1 AND family_id=$2 AND family_role='owner' AND disabled_at IS NULL FOR UPDATE",[candidate.parent_id,candidate.family_id])).rows[0];
      const reset=(await q.query('SELECT id FROM password_resets WHERE token_hash=$1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at>clock_timestamp() FOR UPDATE',[digest(token)])).rows[0];
      if(!parent || !reset)return invalid();
      await q.query('UPDATE parents SET password_hash=$2, must_change_password=false WHERE id=$1',[parent.id,salt+':'+key.toString('hex')]);
      await q.query('UPDATE sessions SET revoked=true WHERE family_id=$1 AND parent_id=$2',[candidate.family_id,parent.id]);
      await q.query('UPDATE password_resets SET used_at=clock_timestamp() WHERE id=$1',[reset.id]);
      await log(q,null,'完成密码重置',parent.id,candidate.family_id);
      return {ok:true};
    });
  }
  return {issue,consume};
}
// Routes rely on family-app.ts origin checks (x-growth-client + Origin) and no-store headers.
// Tokens and passwords are accepted only in POST bodies, never logged or placed in URLs.
export function registerPasswordResets(app:FastifyInstance,db:Database) {
  const auth=platformAuth(db),service=passwordResets(db);
  app.get('/api/admin/families/:id/password-reset-target',async req=>{
    await auth.authenticate(req);
    const familyId=paramId.parse((req.params as any).id);
    const row=(await db.query(`SELECT f.id AS family_id,f.nickname AS family_nickname,f.status AS family_status,
      p.id AS parent_id,p.username FROM families f
      LEFT JOIN parents p ON p.family_id=f.id AND p.family_role='owner' AND p.disabled_at IS NULL
      WHERE f.id=$1`,[familyId])).rows[0];
    if(!row)fail('家庭不存在',404);
    if(!row.parent_id)fail('目标家长账号不存在或已停用',404);
    return {
      familyId:row.family_id,
      familyNickname:row.family_nickname,
      familyStatus:row.family_status,
      parentId:row.parent_id,
      username:row.username,
    };
  });
  app.post('/api/admin/families/:id/password-resets',{config:{rateLimit:{max:5,timeWindow:'1 minute'}}},async req=>{
    await auth.authenticate(req);
    const familyId=paramId.parse((req.params as any).id);
    const b=z.object({parentId:numberId,username:z.string().trim().min(1).max(40)}).strict().parse(req.body);
    const issued=await service.issue(req,familyId,b.parentId,b.username);
    return {...issued,familyId,parentId:b.parentId,username:b.username};
  });
  app.post('/api/password-reset',{config:{rateLimit:{max:5,timeWindow:'1 minute'}}},async req=>{
    const b=z.object({token:z.string(),password:z.string()}).strict().parse(req.body);
    return service.consume(b.token,b.password);
  });
}
