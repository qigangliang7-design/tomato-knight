import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {database,type Database} from '../server/db.js';
import {buildFamilyApp} from '../server/family-app.js';
import {createInitialPlatformAdmin} from '../server/platform-auth.js';
import {familyAuth} from '../server/family-auth.js';
import {familyEventPoll} from '../server/family-events.js';

test('管理员暂停恢复家庭：权限、审计原子性、数据保留及其他家庭隔离',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'family-status-')),old=process.env.DATA_DIR;
  process.env.DATA_DIR=dir;
  const db=await database(undefined,{multiFamily:true});
  let rejectAudit=false,revokeBeforeTransaction=false;
  const wrapped:Database={...db,transaction:async fn=>{
    if(revokeBeforeTransaction){revokeBeforeTransaction=false;await db.query('UPDATE platform_sessions SET revoked=true');}
    return db.transaction(q=>fn({query:(sql,args)=>{
      if(rejectAudit && sql.startsWith('INSERT INTO platform_audit'))throw Object.assign(new Error('audit unavailable'),{statusCode:503});
      return q.query(sql,args);
    }}));
  }};
  const app=await buildFamilyApp(wrapped,{setupToken:'test',origin:'http://localhost'});
  const post=(path:string,data:any={},cookie='')=>app.inject({method:'POST',url:'/api'+path,headers:{'x-growth-client':'1',cookie},payload:data});
  const get=(path:string,cookie:string)=>app.inject({url:'/api'+path,headers:{cookie}});
  const cookieOf=(r:any)=>`${r.cookies[0].name}=${r.cookies[0].value}`;
  try {
    const setup=await post('/setup',{token:'test',username:'parent',password:'family-password-123',nickname:'原家庭'});
    assert.equal(setup.statusCode,200);const parent=cookieOf(setup);
    await db.query("INSERT INTO families(nickname,balance) VALUES('另一家庭',17)");
    await db.query('INSERT INTO savings_wallet(family_id) VALUES(2)');
    const p2=(await db.query("INSERT INTO parents(family_id,family_role,username,password_hash) SELECT 2,'owner','other',password_hash FROM parents WHERE family_id=1 RETURNING id")).rows[0].id;
    const auth=familyAuth(db);
    const other='growth_session='+await db.transaction(q=>auth.createSession(q,2,'parent','家长',p2));
    const child='growth_session='+await db.transaction(q=>auth.createSession(q,1,'child','儿童',null));
    const pair=(await post('/pairing-code',{request_id:randomUUID()},parent)).json();
    const task=randomUUID();
    await db.query("INSERT INTO tasks(id,family_id,title,category,icon,scheduled_date,estimated_seconds,points) VALUES($1,1,'保留任务','学习','书',current_date,900,2)",[task]);
    // Snapshot every family-owned table, not merely counts; do not snapshot audit/session changes below.
    const tables=(await db.query("SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='family_id' AND table_name<>'sessions' ORDER BY table_name")).rows.map(r=>r.table_name);
    const snapshot=async()=>{
      const result:Record<string,unknown>={};
      for(const table of tables)result[table]=(await db.query(`SELECT to_jsonb(t) AS row FROM "${table}" t ORDER BY to_jsonb(t)::text`)).rows;
      result.families=(await db.query("SELECT to_jsonb(f)-'status' AS row FROM families f ORDER BY id")).rows;
      return result;
    };
    const before=await snapshot();
    const adminId=(await createInitialPlatformAdmin(db,'operator','admin-password-123')).id;
    const login=async()=>{const r=await post('/admin/login',{username:'operator',password:'admin-password-123'});assert.equal(r.statusCode,200);return cookieOf(r);};
    let admin=await login();
    const set=(status:string,cookie=admin,id='1')=>post(`/admin/families/${id}/status`,{status},cookie);
    for(const c of ['',parent,child])for(const s of ['active','suspended'])assert.equal((await set(s,c)).statusCode,401);
    for(const id of ['0','-1','1.5','abc','2147483648'])assert.equal((await set('suspended',admin,id)).statusCode,400);
    assert.equal((await set('deleted')).statusCode,400);
    assert.equal((await set('suspended',admin,'999')).statusCode,404);
    for(const headers of [{cookie:admin},{cookie:admin,'x-growth-client':'1',origin:'https://untrusted.example'}]){
      assert.equal((await app.inject({method:'POST',url:'/api/admin/families/1/status',headers,payload:{status:'suspended'}})).statusCode,403);
    }
    let ended=0;const poll=familyEventPoll(db,{cookies:{growth_session:child.split('=')[1]}} as any,()=>{},()=>{ended++;});
    await poll.tick();
    const responses=await Promise.all([set('suspended'),set('suspended')]);
    for(const r of responses)assert.equal(r.statusCode,200,r.body);
    assert.deepEqual(responses.map(r=>r.json().changed).sort(),[false,true]);
    for(const c of [parent,child]){
      assert.equal((await get('/state',c)).statusCode,403);
      assert.equal((await post(`/tasks/${task}/complete`,{request_id:randomUUID()},c)).statusCode,403);
    }
    assert.equal((await post('/login',{username:'parent',password:'family-password-123'})).statusCode,403);
    assert.equal((await post('/pair',{code:pair.code})).statusCode,403);
    await poll.tick();assert.equal(ended,1);
    assert.equal((await get('/state',other)).statusCode,200);
    assert.equal((await get('/admin/families',admin)).json().items.find((r:any)=>r.id===1).status,'suspended');
    assert.deepEqual(await snapshot(),before);
    // Audit failure must roll back a restore, rather than silently omitting the log.
    rejectAudit=true;assert.equal((await set('active')).statusCode,503);rejectAudit=false;
    assert.equal((await get('/state',parent)).statusCode,403);
    await post('/logout',{},child);
    assert.equal((await set('active')).json().changed,true);
    assert.equal((await set('active')).json().changed,false);
    assert.equal((await get('/state',parent)).statusCode,200);
    assert.equal((await get('/state',other)).statusCode,200);
    assert.equal((await get('/state',child)).statusCode,401);
    assert.equal((await post('/login',{username:'parent',password:'family-password-123'})).statusCode,200);
    assert.deepEqual(await snapshot(),before);
    const logs=(await db.query("SELECT admin_id,action,entity_id,details FROM platform_audit WHERE action IN ('暂停家庭','恢复家庭') ORDER BY created_at,id")).rows;
    assert.deepEqual(logs,[{admin_id:adminId,action:'暂停家庭',entity_id:'1',details:{from:'active',to:'suspended'}},{admin_id:adminId,action:'恢复家庭',entity_id:'1',details:{from:'suspended',to:'active'}}]);
    // Recheck after initial authentication: a concurrent logout cannot authorize a write.
    revokeBeforeTransaction=true;assert.equal((await set('suspended')).statusCode,401);
    assert.equal((await set('suspended')).statusCode,401);
    admin=await login();await post('/admin/logout',{},admin);assert.equal((await set('suspended')).statusCode,401);
    admin=await login();await db.query("UPDATE platform_sessions SET expires_at=now()-interval '1 second'");assert.equal((await set('suspended')).statusCode,401);
    admin=await login();await db.query('UPDATE platform_admins SET active=false');assert.equal((await set('suspended')).statusCode,401);
    assert.deepEqual(await snapshot(),before);
    assert.equal((await db.query("SELECT status FROM families WHERE id=1")).rows[0].status,'active');
    assert.equal((await db.query("SELECT count(*)::int AS n FROM platform_audit WHERE action IN ('暂停家庭','恢复家庭')")).rows[0].n,2);
  }finally{
    await app.close();await db.close();
    if(old===undefined)delete process.env.DATA_DIR;else process.env.DATA_DIR=old;
    await rm(dir,{recursive:true,force:true});
  }
});
