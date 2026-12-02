import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {database} from '../server/db.js';
import {buildFamilyApp} from '../server/family-app.js';
import {createInitialPlatformAdmin} from '../server/platform-auth.js';
test('平台管理员独立登录、权限隔离、撤销过期及限流',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'platform-auth-')),old=process.env.DATA_DIR;
 process.env.DATA_DIR=dir;
 const db=await database(undefined,{multiFamily:true});
 const app=await buildFamilyApp(db,{setupToken:'test',origin:'https://family.example',production:true});
 let ip=1;
 const post=(path:string,data:any={},cookie='',headers={},remoteAddress=`127.0.0.${ip++}`)=>app.inject({method:'POST',url:'/api'+path,headers:{'x-growth-client':'1',cookie,...headers},payload:data,remoteAddress});
 const cookieOf=(r:any)=>`${r.cookies[0].name}=${r.cookies[0].value}`;
 const read=(path:string,cookie='')=>app.inject({url:'/api'+path,headers:{cookie}});
 try {
  const setup=await post('/setup',{token:'test',username:'parent',password:'family-password-123',nickname:'家庭'});
  assert.equal(setup.statusCode,200,setup.body);const parent=cookieOf(setup);
  const pair=await post('/pairing-code',{request_id:randomUUID()},parent);
  const child=cookieOf(await post('/pair',{code:pair.json().code}));
  const admin=await createInitialPlatformAdmin(db,'operator','admin-password-123');
  await assert.rejects(createInitialPlatformAdmin(db,'second-admin','admin-password-456'),{statusCode:409});
  for(const session of ['',parent,child])assert.equal((await read('/admin/session',session)).statusCode,401);
  assert.equal((await post('/admin/login',{username:'parent',password:'family-password-123'})).statusCode,401);
  const login=await post('/admin/login',{username:'operator',password:'admin-password-123'});
  assert.equal(login.statusCode,200,login.body);const platform=cookieOf(login);
  const header=String(login.headers['set-cookie']);
  for(const value of ['HttpOnly','Secure','SameSite=Strict','Path=/api/admin'])assert.ok(header.includes(value),header);
  assert.equal((await read('/admin/session',platform)).statusCode,200);
  assert.equal((await read('/state',platform)).statusCode,401);
  assert.equal((await post('/admin/login',{username:'operator',password:'admin-password-123'},'',{origin:'https://other.example'})).statusCode,403);
  await post('/admin/logout',{},platform);
  assert.equal((await read('/admin/session',platform)).statusCode,401);
  assert.equal((await read('/state',parent)).statusCode,200);
  const again=cookieOf(await post('/admin/login',{username:'operator',password:'admin-password-123'}));
  await db.query('UPDATE platform_admins SET active=false WHERE id=$1',[admin.id]);
  assert.equal((await read('/admin/session',again)).statusCode,401);
  assert.equal((await post('/admin/login',{username:'operator',password:'admin-password-123'})).statusCode,401);
  await db.query('UPDATE platform_admins SET active=true WHERE id=$1',[admin.id]);
  await db.query("UPDATE platform_sessions SET expires_at=now()-interval '1 second'");
  assert.equal((await read('/admin/session',again)).statusCode,401);
  for(let n=0;n<6;n++){
   const r=await post('/admin/login',{username:'operator',password:'wrong'},'',{},'127.0.1.1');
   assert.equal(r.statusCode,n<5?401:429,r.body);
  }
  const audit=JSON.stringify((await db.query('SELECT * FROM platform_audit')).rows);
  assert.ok(audit.includes('平台管理员登录'));assert.ok(audit.includes('平台管理员退出'));
  assert.ok(!audit.includes('admin-password-123'));assert.ok(!audit.includes(login.cookies[0].value));
  const stored=JSON.stringify((await db.query('SELECT * FROM platform_sessions')).rows);
  assert.ok(!stored.includes(login.cookies[0].value));
 }finally{
  await app.close();await db.close();
  if(old===undefined)delete process.env.DATA_DIR;else process.env.DATA_DIR=old;
  await rm(dir,{recursive:true,force:true});
 }
});
