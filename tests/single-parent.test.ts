import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';
import {randomUUID,createHash,scryptSync} from 'node:crypto';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import {registerFamilyAuth} from '../server/family-auth.js';
import type {Database} from '../server/db.js';
test('单家长升级保留历史与儿童配对，停用第二账号，主账号支持多设备',async()=>{
 const p=new PGlite(),app=Fastify();
 const db:Database={query:(s,v)=>p.query(s,v),transaction:fn=>p.transaction(fn),close:()=>p.close()};
 const file=(s:string)=>readFile(new URL(s,import.meta.url),'utf8');
 const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
 try{
  await p.exec(await file('../server/schema.sql'));
  const password='single-parent-password',stored='salt:'+scryptSync(password,'salt',64).toString('hex');
  await p.query("INSERT INTO parents VALUES(1,'dad',$1)",[stored]);
  for(const n of ['001_pairing_no_expiry','002_parents_bonus','003_savings','004_multi_family','005_trial_invites'])await p.exec(await file('../server/migrations/'+n+'.sql'));
  await p.query("INSERT INTO parents(id,family_id,family_role,username,password_hash,display_name) VALUES(2,1,'member','mom',$1,'妈妈')",[stored]);
  const motherSession=randomUUID();
  await p.query("INSERT INTO sessions(id,family_id,token_hash,role,name,parent_id,expires_at) VALUES($1,1,$2,'parent','妈妈',2,now()+interval '30 days')",[motherSession,hash('old-mom')]);
  await p.query("INSERT INTO sessions(id,family_id,token_hash,role,name,expires_at) VALUES($1,1,$2,'child','iPad',now()+interval '30 days')",[randomUUID(),hash('child-token')]);
  await p.query("INSERT INTO audit_logs(id,family_id,actor_id,actor_name,action,entity_id,details) VALUES($1,1,$2,'妈妈','历史操作','original','{}')",[randomUUID(),motherSession]);
  await p.exec(await file('../server/migrations/006_single_parent.sql'));
  assert.equal((await p.query<any>("SELECT actor_name FROM audit_logs")).rows[0].actor_name,'妈妈');
  const archived=(await p.query<any>('SELECT * FROM parents WHERE id=2')).rows[0];
  assert.ok(archived.disabled_at);assert.equal(archived.password_hash,stored);
  await app.register(cookie);registerFamilyAuth(app,db);
  const login=(username:string)=>app.inject({method:'POST',url:'/api/login',payload:{username,password}});
  assert.equal((await login('mom')).statusCode,401);
  assert.equal((await app.inject({url:'/api/session',headers:{cookie:'growth_session=old-mom'}})).statusCode,401);
  assert.equal((await app.inject({url:'/api/session',headers:{cookie:'growth_session=child-token'}})).statusCode,200);
  const cookies:string[]=[];
  for(let i=0;i<2;i++){
   const r=await login('dad');assert.equal(r.statusCode,200,r.body);cookies.push('growth_session='+r.cookies[0].value);
  }
  for(const c of cookies){const r=await app.inject({url:'/api/session',headers:{cookie:c}});assert.equal(r.statusCode,200);assert.equal(r.json().name,'家长');}
  await assert.rejects(p.query("INSERT INTO parents(family_id,family_role,username,password_hash) VALUES(1,'member','new-mom','hash')"));
 }finally{await app.close();await db.close();}
});
