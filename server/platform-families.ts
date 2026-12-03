import {z} from 'zod';
import {randomBytes,randomUUID,scrypt} from 'node:crypto';
import {promisify} from 'node:util';
import type {FastifyInstance} from 'fastify';
import type {Database} from './db.js';
import {platformAuth} from './platform-auth.js';
import {familyFail as fail} from './family-context.js';
import {notifyFamilyChanged} from './family-events.js';

const derive=promisify(scrypt);

export function registerPlatformFamilies(app:FastifyInstance,db:Database) {
  const auth=platformAuth(db);
  app.post('/api/admin/families',{config:{rateLimit:{max:10,timeWindow:'1 minute'}}},async req=>{
    const admin=await auth.authenticate(req);
    const b=z.object({
      username:z.string().trim().min(2).max(40),
      password:z.string().min(8).max(128),
    }).strict().parse(req.body);
    const salt=randomBytes(16).toString('hex');
    const key=await derive(b.password,salt,64) as Buffer;
    try {
      return await db.transaction(async q=>{
        if(!(await q.query('SELECT id FROM platform_admins WHERE id=$1 AND active=true FOR UPDATE',[admin.id])).rows.length)
          fail('管理员登录已失效，请重新登录',401);
        const session=(await q.query('SELECT id FROM platform_sessions WHERE id=$1 AND admin_id=$2 AND NOT revoked FOR UPDATE',[admin.session_id,admin.id])).rows[0];
        if(!session)fail('管理员登录已失效，请重新登录',401);
        const config=(await q.query('SELECT max_families FROM trial_settings WHERE id=1 FOR UPDATE')).rows[0];
        if(!(await q.query('SELECT id FROM platform_sessions WHERE id=$1 AND expires_at>clock_timestamp()',[admin.session_id])).rows.length)
          fail('管理员登录已失效，请重新登录',401);
        const count=(await q.query('SELECT count(*)::int AS n FROM families')).rows[0].n;
        if(config.max_families!==null && count>=config.max_families)fail(`已达家庭名额上限（最多 ${config.max_families} 个家庭）`,409);
        if((await q.query('SELECT id FROM parents WHERE username=$1',[b.username])).rows.length)
          fail('这个家长账号名已被使用，请换一个',409);
        const family=(await q.query("INSERT INTO families(nickname) VALUES('小朋友') RETURNING id,nickname,status,created_at")).rows[0];
        const parent=(await q.query(
          "INSERT INTO parents(family_id,family_role,username,password_hash,display_name,must_change_password) VALUES($1,'owner',$2,$3,'家长',true) RETURNING id",
          [family.id,b.username,salt+':'+key.toString('hex')],
        )).rows[0];
        await q.query('INSERT INTO savings_wallet(family_id) VALUES($1)',[family.id]);
        await q.query(
          'INSERT INTO platform_audit(id,admin_id,action,entity_id,details) VALUES($1,$2,$3,$4,$5)',
          [randomUUID(),admin.id,'后台创建家庭',String(family.id),JSON.stringify({parentId:parent.id,username:b.username})],
        );
        return {
          id:family.id,
          nickname:family.nickname,
          status:family.status,
          created_at:family.created_at,
          parent_username:b.username,
          must_change_password:true,
        };
      });
    }catch(e:any){
      if(e.code==='23505')fail('这个家长账号名已被使用，请换一个',409);
      throw e;
    }
  });
  app.post('/api/admin/families/:id/status',async req=>{
    const admin=await auth.authenticate(req);
    const id=z.coerce.number().int().min(1).max(2147483647).parse((req.params as any).id);
    const {status}=z.object({status:z.enum(['active','suspended'])}).strict().parse(req.body);
    const res = await db.transaction(async q=>{
      // Match invite-management lock order; serialize with logout and family writes.
      if(!(await q.query('SELECT id FROM platform_admins WHERE id=$1 AND active=true FOR UPDATE',[admin.id])).rows.length)
        fail('管理员登录已失效，请重新登录',401);
      const session=(await q.query('SELECT id FROM platform_sessions WHERE id=$1 AND admin_id=$2 AND NOT revoked FOR UPDATE',[admin.session_id,admin.id])).rows[0];
      if(!session)fail('管理员登录已失效，请重新登录',401);
      const family=(await q.query('SELECT status FROM families WHERE id=$1 FOR UPDATE',[id])).rows[0];
      // Wall clock matters if acquiring the family lock took a long time.
      if(!(await q.query('SELECT id FROM platform_sessions WHERE id=$1 AND expires_at>clock_timestamp()',[admin.session_id])).rows.length)
        fail('管理员登录已失效，请重新登录',401);
      if(!family)fail('家庭不存在',404);
      if(family.status===status)return {ok:true,id,status,changed:false};
      await q.query('UPDATE families SET status=$2 WHERE id=$1',[id,status]);
      await q.query('INSERT INTO platform_audit(id,admin_id,action,entity_id,details) VALUES($1,$2,$3,$4,$5)',
        [randomUUID(),admin.id,status==='suspended'?'暂停家庭':'恢复家庭',String(id),JSON.stringify({from:family.status,to:status})]);
      return {ok:true,id,status,changed:true};
    });
    if (res.changed) notifyFamilyChanged(id);
    return res;
  });
  app.post('/api/admin/families/:id/delete',{config:{rateLimit:{max:10,timeWindow:'1 minute'}}},async req=>{
    const admin=await auth.authenticate(req);
    const id=z.coerce.number().int().min(1).max(2147483647).parse((req.params as any).id);
    if(id===1)fail('不能删除站点原家庭',403);
    const deleted = await db.transaction(async q=>{
      if(!(await q.query('SELECT id FROM platform_admins WHERE id=$1 AND active=true FOR UPDATE',[admin.id])).rows.length)
        fail('管理员登录已失效，请重新登录',401);
      const session=(await q.query('SELECT id FROM platform_sessions WHERE id=$1 AND admin_id=$2 AND NOT revoked FOR UPDATE',[admin.session_id,admin.id])).rows[0];
      if(!session)fail('管理员登录已失效，请重新登录',401);
      const family=(await q.query('SELECT id,nickname FROM families WHERE id=$1 FOR UPDATE',[id])).rows[0];
      if(!(await q.query('SELECT id FROM platform_sessions WHERE id=$1 AND expires_at>clock_timestamp()',[admin.session_id])).rows.length)
        fail('管理员登录已失效，请重新登录',401);
      if(!family)fail('家庭不存在',404);
      const owner=(await q.query("SELECT username FROM parents WHERE family_id=$1 AND family_role='owner' LIMIT 1",[id])).rows[0];
      for(const sql of [
        'DELETE FROM password_resets WHERE family_id=$1',
        'DELETE FROM savings_requests WHERE family_id=$1',
        'DELETE FROM savings_terms WHERE family_id=$1',
        'DELETE FROM savings_history WHERE family_id=$1',
        'DELETE FROM savings_wallet WHERE family_id=$1',
        'DELETE FROM focus_reviews WHERE family_id=$1',
        'DELETE FROM focus_sessions WHERE family_id=$1',
        'DELETE FROM completions WHERE family_id=$1',
        'DELETE FROM redemptions WHERE family_id=$1',
        'DELETE FROM ledger WHERE family_id=$1',
        'DELETE FROM tasks WHERE family_id=$1',
        'DELETE FROM rewards WHERE family_id=$1',
        'DELETE FROM pairing_codes WHERE family_id=$1',
        'DELETE FROM operations WHERE family_id=$1',
        'DELETE FROM audit_logs WHERE family_id=$1',
        'DELETE FROM sessions WHERE family_id=$1',
        'UPDATE trial_invites SET used_family_id=NULL WHERE used_family_id=$1',
        'DELETE FROM parents WHERE family_id=$1',
        'DELETE FROM families WHERE id=$1',
      ]) await q.query(sql,[id]);
      await q.query(
        'INSERT INTO platform_audit(id,admin_id,action,entity_id,details) VALUES($1,$2,$3,$4,$5)',
        [randomUUID(),admin.id,'删除家庭',String(id),JSON.stringify({username:owner?.username || null,nickname:family.nickname})],
      );
      return {ok:true,id};
    });
    notifyFamilyChanged(id);
    return deleted;
  });
  app.get('/api/admin/families',async req=>{
    await auth.authenticate(req);
    const {limit,offset}=z.object({
      limit:z.coerce.number().int().min(1).max(100).default(50),
      offset:z.coerce.number().int().min(0).max(10000).default(0),
    }).parse(req.query);
    // Explicit allowlist: no child activity, balances or account credentials.
    // Page rows and total share one statement's snapshot, even for an empty page.
    const rows=(await db.query(`WITH family_page AS (
      SELECT f.id,f.nickname,f.status,f.created_at,
        p.username AS parent_username,
        COALESCE(p.must_change_password,false) AS must_change_password
      FROM families f
      LEFT JOIN parents p ON p.family_id=f.id AND p.family_role='owner' AND p.disabled_at IS NULL
      ORDER BY f.id LIMIT $1 OFFSET $2
    ) SELECT (SELECT count(*)::int FROM families) AS total,
      (SELECT count(*)::int FROM families WHERE status='active') AS active_count,
      (SELECT count(*)::int FROM families WHERE status='suspended') AS suspended_count,
      (SELECT max_families FROM trial_settings WHERE id=1) AS max_families,
      COALESCE((SELECT json_agg(family_page ORDER BY id) FROM family_page),'[]'::json) AS items`,[limit,offset])).rows[0];
    return {
      items:rows.items,
      total:rows.total,
      activeCount:rows.active_count,
      suspendedCount:rows.suspended_count,
      maxFamilies:rows.max_families,
      nextOffset:offset+rows.items.length<rows.total?offset+rows.items.length:null,
    };
  });
}
