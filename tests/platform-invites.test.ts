import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {database} from '../server/db.js';
import {buildFamilyApp} from '../server/family-app.js';
import {createInitialPlatformAdmin} from '../server/platform-auth.js';
test('管理员邀请列表、状态、撤销和权限隔离',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'platform-invites-')),old=process.env.DATA_DIR;
 process.env.DATA_DIR=dir;
 const db=await database(undefined,{multiFamily:true});
 const app=await buildFamilyApp(db,{setupToken:'test',trialRegistration:true});
 const post=(path:string,data:any={},cookie='')=>app.inject({method:'POST',url:'/api'+path,headers:{'x-growth-client':'1',cookie},payload:data});
 const get=(path:string,cookie='')=>app.inject({url:'/api'+path,headers:{cookie}});
 const cookieOf=(r:any)=>`${r.cookies[0].name}=${r.cookies[0].value}`;
 try {
  const setup=await post('/setup',{token:'test',username:'parent',password:'family-password-123',nickname:'原家庭'});
  assert.equal(setup.statusCode,200);const parent=cookieOf(setup);
  const pair=(await post('/pairing-code',{request_id:randomUUID()},parent)).json();
  const child=cookieOf(await post('/pair',{code:pair.code}));
  await createInitialPlatformAdmin(db,'operator','admin-password-123');
  const login=await post('/admin/login',{username:'operator',password:'admin-password-123'});
  const admin=cookieOf(login);
  const create=async(note:string)=>{const r=await post('/admin/invites',{note},admin);assert.equal(r.statusCode,200,r.body);return r.json();};
  const active=await create('给朋友'),revoked=await create('撤销测试'),expired=await create('过期测试'),used=await create('已用测试');
  for(const c of ['',parent,child]){
   assert.equal((await get('/admin/invites',c)).statusCode,401);
   assert.equal((await post('/admin/invites',{},c)).statusCode,401);
   assert.equal((await post(`/admin/invites/${active.id}/revoke`,{},c)).statusCode,401);
  }
  assert.equal((await post(`/admin/invites/${revoked.id}/revoke`,{},admin)).statusCode,200);
  assert.equal((await post(`/admin/invites/${revoked.id}/revoke`,{},admin)).statusCode,200);
  await db.query("UPDATE trial_invites SET expires_at=now()-interval '1 second' WHERE id=$1",[expired.id]);
  const registration=await post('/register',{code:used.code,username:'friend',password:'friend-password-123',nickname:'朋友家庭',acceptedTrial:true});
  assert.equal(registration.statusCode,200,registration.body);
  assert.equal((await post(`/admin/invites/${used.id}/revoke`,{},admin)).statusCode,409);
  const response=await get('/admin/invites',admin),list=response.json();
  assert.equal(response.headers['cache-control'],'no-store');
  assert.equal(list.total,4);assert.equal(list.families,2);assert.equal(list.maxFamilies,null);assert.equal(list.remainingFamilies,null);
  for(const [id,status] of [[active.id,'active'],[revoked.id,'revoked'],[expired.id,'expired'],[used.id,'used']])assert.equal(list.items.find((r:any)=>r.id===id).status,status);
  assert.equal(list.items.find((r:any)=>r.id===used.id).used_family_id,registration.json().familyId);
  for(const i of [active,revoked,expired,used])assert.ok(!response.body.includes(i.code));
  assert.ok(!response.body.includes('code_hash'));
  assert.ok(!response.body.includes('password_hash'));
  const page=(await get('/admin/invites?limit=2&offset=0',admin)).json();
  assert.equal(page.items.length,2);assert.equal(page.nextOffset,2);
  const next=(await get('/admin/invites?limit=2&offset=2',admin)).json();
  assert.equal(next.nextOffset,null);assert.equal(new Set([...page.items,...next.items].map((i:any)=>i.id)).size,4);
  assert.equal((await get('/admin/invites?limit=101',admin)).statusCode,400);
  assert.equal((await post('/admin/invites',{note:'长'.repeat(201)},admin)).statusCode,400);
  assert.equal((await post('/admin/invites/bad-id/revoke',{},admin)).statusCode,400);
  assert.equal((await post(`/admin/invites/${randomUUID()}/revoke`,{},admin)).statusCode,404);
  const logs=(await db.query("SELECT * FROM platform_audit WHERE action='撤销试用邀请'")).rows;
  assert.equal(logs.length,1);
  assert.ok(!JSON.stringify((await db.query('SELECT * FROM platform_audit')).rows).includes(active.code));
  await post('/admin/logout',{},admin);
  assert.equal((await get('/admin/invites',admin)).statusCode,401);
  assert.equal((await post('/admin/invites',{},admin)).statusCode,401);
 }finally{
  await app.close();await db.close();
  if(old===undefined)delete process.env.DATA_DIR;else process.env.DATA_DIR=old;
  await rm(dir,{recursive:true,force:true});
 }
});
