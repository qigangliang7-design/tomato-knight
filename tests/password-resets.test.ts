import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import type {FastifyRequest} from 'fastify';
import {database,type Database} from '../server/db.js';
import {buildFamilyApp} from '../server/family-app.js';
import {createInitialPlatformAdmin} from '../server/platform-auth.js';
import {familyAuth} from '../server/family-auth.js';
import {passwordResets} from '../server/password-resets.js';

test('密码重置核心：权限、到期、单次并发、撤销旧登录及事务回滚',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'password-resets-')),old=process.env.DATA_DIR;
  process.env.DATA_DIR=dir;
  const db=await database(undefined,{multiFamily:true});
  const app=await buildFamilyApp(db,{setupToken:'test'});
  let failAudit=false,revokeBeforeTransaction=false;
  const wrapped:Database={...db,transaction:async fn=>{
    if(revokeBeforeTransaction){revokeBeforeTransaction=false;await db.query('UPDATE platform_sessions SET revoked=true');}
    return db.transaction(q=>fn({query:(sql,args)=>{
      if(failAudit && sql.startsWith('INSERT INTO platform_audit'))throw new Error('audit failure');
      return q.query(sql,args);
    }}));
  }};
  const service=passwordResets(wrapped);
  const post=(path:string,data:any={},cookie='')=>app.inject({method:'POST',url:'/api'+path,headers:{'x-growth-client':'1',cookie},payload:data});
  const cookieOf=(r:any)=>`${r.cookies[0].name}=${r.cookies[0].value}`;
  const request=(cookie:string)=>({cookies:Object.fromEntries(cookie?[cookie.split('=')]:[])} as unknown as FastifyRequest);
  const session=(cookie:string)=>app.inject({url:'/api/session',headers:{cookie}});
  try {
    const setup=await post('/setup',{token:'test',username:'parent',password:'old-password-123',nickname:'原家庭'});
    assert.equal(setup.statusCode,200);const parentCookie=cookieOf(setup);
    const parent=(await db.query('SELECT id FROM parents WHERE family_id=1')).rows[0].id;
    await db.query("INSERT INTO families(nickname,balance) VALUES('其他家庭',17)");
    const other=(await db.query("INSERT INTO parents(family_id,family_role,username,password_hash) SELECT 2,'owner','other',password_hash FROM parents WHERE id=$1 RETURNING id",[parent])).rows[0].id;
    const auth=familyAuth(db);
    const otherCookie='growth_session='+await db.transaction(q=>auth.createSession(q,2,'parent','家长',other));
    const childCookie='growth_session='+await db.transaction(q=>auth.createSession(q,1,'child','儿童',null));
    const secondParentCookie='growth_session='+await db.transaction(q=>auth.createSession(q,1,'parent','家长',parent));
    await createInitialPlatformAdmin(db,'operator','admin-password-123');
    const login=async()=>{const r=await post('/admin/login',{username:'operator',password:'admin-password-123'});assert.equal(r.statusCode,200);return cookieOf(r);};
    let admin=await login();
    const issue=()=>service.issue(request(admin),1,parent);
    for(const c of ['',parentCookie,childCookie])await assert.rejects(service.issue(request(c),1,parent),{statusCode:401});
    await assert.rejects(service.issue(request(admin),1,other),{statusCode:404});
    await assert.rejects(service.issue(request(admin),1,999),{statusCode:404});
    const first=await issue();
    const row=(await db.query('SELECT * FROM password_resets WHERE id=$1',[first.id])).rows[0];
    assert.equal(row.token_hash,createHash('sha256').update(first.token).digest('hex'));
    assert.ok(Math.abs(Date.parse(row.expires_at)-Date.parse(row.created_at)-30*60*1000)<1000);
    const second=await issue();
    await assert.rejects(service.consume(first.token,'new-password-123'),{statusCode:409});
    await db.query("UPDATE password_resets SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[second.id]);
    await assert.rejects(service.consume(second.token,'new-password-123'),{statusCode:409});
    await assert.rejects(service.consume('invalid','new-password-123'),{statusCode:409});
    await assert.rejects(service.consume('a'.repeat(64),'new-password-123'),{statusCode:409});
    const valid=await issue();
    await assert.rejects(service.consume(valid.token,'short'));
    // Failure of reissuance must leave the previous token usable.
    failAudit=true;await assert.rejects(issue(),/audit failure/);failAudit=false;
    assert.equal((await db.query('SELECT revoked_at FROM password_resets WHERE id=$1',[valid.id])).rows[0].revoked_at,null);
    const snapshot=async()=>({parents:(await db.query('SELECT * FROM parents ORDER BY id')).rows,sessions:(await db.query('SELECT * FROM sessions ORDER BY id')).rows,resets:(await db.query('SELECT * FROM password_resets ORDER BY id')).rows});
    const before=await snapshot();
    failAudit=true;await assert.rejects(service.consume(valid.token,'new-password-123'),/audit failure/);failAudit=false;
    assert.deepEqual(await snapshot(),before);
    const results=await Promise.allSettled([service.consume(valid.token,'new-password-123'),service.consume(valid.token,'new-password-123')]);
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
    assert.equal(results.filter(r=>r.status==='rejected').length,1);
    for(const c of [parentCookie,secondParentCookie])assert.equal((await session(c)).statusCode,401);
    for(const c of [childCookie,otherCookie])assert.equal((await session(c)).statusCode,200);
    assert.equal((await post('/login',{username:'parent',password:'old-password-123'})).statusCode,401);
    assert.equal((await post('/login',{username:'parent',password:'new-password-123'})).statusCode,200);
    assert.deepEqual((await db.query('SELECT * FROM parents WHERE id=$1',[other])).rows[0],before.parents.find(p=>p.id===other));
    assert.equal((await db.query('SELECT balance FROM families WHERE id=2')).rows[0].balance,17);
    const logs=(await db.query("SELECT * FROM platform_audit WHERE action IN ('生成密码重置凭据','完成密码重置')")).rows;
    assert.equal(logs.filter(l=>l.action==='完成密码重置').length,1);
    const saved=JSON.stringify({logs,resets:(await db.query('SELECT * FROM password_resets')).rows});
    for(const value of [first.token,second.token,valid.token,'new-password-123','old-password-123'])assert.ok(!saved.includes(value));
    // Reset does not implicitly resume a paused family.
    await db.query("UPDATE families SET status='suspended' WHERE id=1");
    const paused=await issue();await service.consume(paused.token,'paused-password-123');
    assert.equal((await db.query('SELECT status FROM families WHERE id=1')).rows[0].status,'suspended');
    assert.equal((await post('/login',{username:'parent',password:'paused-password-123'})).statusCode,403);
    const disabled=await issue();await db.query('UPDATE parents SET disabled_at=now() WHERE id=$1',[parent]);
    await assert.rejects(service.consume(disabled.token,'disabled-password-123'),{statusCode:409});
    await assert.rejects(issue(),{statusCode:404});
    await db.query('UPDATE parents SET disabled_at=NULL WHERE id=$1',[parent]);
    revokeBeforeTransaction=true;await assert.rejects(issue(),{statusCode:401});
    admin=await login();await post('/admin/logout',{},admin);await assert.rejects(issue(),{statusCode:401});
    admin=await login();await db.query("UPDATE platform_sessions SET expires_at=now()-interval '1 second'");await assert.rejects(issue(),{statusCode:401});
    admin=await login();await db.query('UPDATE platform_admins SET active=false');await assert.rejects(issue(),{statusCode:401});
  }finally{
    await app.close();await db.close();
    if(old===undefined)delete process.env.DATA_DIR;else process.env.DATA_DIR=old;
    await rm(dir,{recursive:true,force:true});
  }
});
