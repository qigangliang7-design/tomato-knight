import {createHash,randomBytes,randomUUID,scrypt,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
import {z} from 'zod';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {Database,Queryable} from './db.js';
import {familyFail as fail} from './family-context.js';
const derive=promisify(scrypt), digest=(s:string)=>createHash('sha256').update(s).digest('hex');
const credentials=z.object({username:z.string().trim().min(3).max(40),password:z.string().min(10).max(128)});
async function audit(q:Queryable,adminId:string,action:string,entity:string) {
  await q.query('INSERT INTO platform_audit(id,admin_id,action,entity_id) VALUES($1,$2,$3,$4)',[randomUUID(),adminId,action,entity]);
}
// Trusted local bootstrap only; deliberately not an HTTP endpoint. No family
// credentials, initialization token or user-supplied role grants admin access.
export async function createInitialPlatformAdmin(db:Database,username:string,password:string) {
  const b=credentials.parse({username,password});
  const salt=randomBytes(16).toString('hex'), key=await derive(b.password,salt,64) as Buffer;
  return db.transaction(async q=>{
    await q.query('SELECT id FROM trial_settings WHERE id=1 FOR UPDATE');
    if((await q.query('SELECT id FROM platform_admins LIMIT 1')).rows.length)fail('平台管理员已初始化',409);
    const id=randomUUID();
    await q.query('INSERT INTO platform_admins(id,username,password_hash) VALUES($1,$2,$3)',[id,b.username,salt+':'+key.toString('hex')]);
    await audit(q,id,'初始化平台管理员',id);return {id,username:b.username};
  });
}
export function platformAuth(db:Database) {
  async function authenticate(req:FastifyRequest) {
    const token=req.cookies.growth_platform_session;
    if(!token)return fail('请先登录平台管理后台',401);
    const row=(await db.query(`SELECT s.id AS session_id,a.id,a.username FROM platform_sessions s
      JOIN platform_admins a ON a.id=s.admin_id WHERE s.token_hash=$1 AND NOT s.revoked
      AND s.expires_at>now() AND a.active=true`,[digest(token)])).rows[0];
    if(!row)return fail('管理员登录已失效，请重新登录',401);
    return row as {id:string;username:string;session_id:string};
  }
  return {authenticate};
}
export function registerPlatformAuth(app:FastifyInstance,db:Database,production=false) {
  const auth=platformAuth(db),cookieOptions={httpOnly:true,secure:production,sameSite:'strict' as const,path:'/api/admin'};
  app.post('/api/admin/login',{config:{rateLimit:{max:5,timeWindow:'1 minute'}}},async(req,reply)=>{
    const b=z.object({username:z.string().trim().max(40),password:z.string().max(128)}).parse(req.body);
    const admin=(await db.query('SELECT * FROM platform_admins WHERE username=$1',[b.username])).rows[0];
    const [salt,stored]=admin?.password_hash.split(':') || ['invalid','00'.repeat(64)];
    const actual=await derive(b.password,salt,64) as Buffer,expected=Buffer.from(stored || '', 'hex');
    if(!admin || !admin.active || actual.length!==expected.length || !timingSafeEqual(actual,expected))fail('管理员账号或密码不正确',401);
    const token=await db.transaction(async q=>{
      const current=(await q.query('SELECT * FROM platform_admins WHERE id=$1 FOR UPDATE',[admin.id])).rows[0];
      if(!current?.active || current.password_hash!==admin.password_hash)fail('管理员账号或密码不正确',401);
      const token=randomBytes(32).toString('hex'),id=randomUUID();
      await q.query("INSERT INTO platform_sessions(id,admin_id,token_hash,expires_at) VALUES($1,$2,$3,now()+interval '8 hours')",[id,admin.id,digest(token)]);
      await audit(q,admin.id,'平台管理员登录',id);return token;
    });
    reply.setCookie('growth_platform_session',token,{...cookieOptions,maxAge:8*3600});
    return {username:admin.username};
  });
  app.get('/api/admin/session',async req=>{
    const a=await auth.authenticate(req);return {username:a.username};
  });
  app.post('/api/admin/logout',async(req,reply)=>{
    const token=req.cookies.growth_platform_session;
    if(token)await db.transaction(async q=>{
      const rows=(await q.query('UPDATE platform_sessions SET revoked=true WHERE token_hash=$1 AND revoked=false RETURNING id,admin_id',[digest(token)])).rows;
      for(const row of rows)await audit(q,row.admin_id,'平台管理员退出',row.id);
    });
    reply.clearCookie('growth_platform_session',cookieOptions);return {ok:true};
  });
  return auth;
}
