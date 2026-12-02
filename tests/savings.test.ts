import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {database} from '../server/db.js';
import {buildApp} from '../server/app.js';
import {weekStart} from '../server/savings.js';

test('每周额度使用中国时区周一边界',()=>{
 assert.equal(weekStart(Date.parse('2026-11-08T15:59:59Z')),'2026-11-01T16:00:00.000Z');
 assert.equal(weekStart(Date.parse('2026-11-08T16:00:00Z')),'2026-11-08T16:00:00.000Z');
});
test('复评、定期复利、提前取出、并发与每周额度',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'growth-savings-'));process.env.DATA_DIR=join(dir,'db');
 const db=await database();const app=await buildApp(db,{setupToken:'test-only'});
 let parent='',child='';
 const post=async(path:string,data:any={},cookie=parent)=>app.inject({method:'POST',url:'/api'+path,headers:{'x-growth-client':'1',cookie},payload:{request_id:randomUUID(),...data}});
 const state=async(cookie=parent)=>{const r=await app.inject({method:'GET',url:'/api/state',headers:{cookie}});assert.equal(r.statusCode,200,r.body);return r.json();};
 const ok=async(path:string,data:any={},cookie=parent)=>{const r=await post(path,data,cookie);assert.equal(r.statusCode,200,r.body);return r.json();};
 const settle=async()=>{await db.query("UPDATE savings_terms SET matures_at=now()-interval '1 second' WHERE status='active'");return (await state()).savings;};
 const decide=async(kind:string,cookie=child)=>{await ok('/savings/request',{kind},cookie);const s=(await state()).savings;const id=s.pending[0].id;await ok(`/savings/requests/${id}/approve`);return id;};
 try{
  const setup=await post('/setup',{token:'test-only',username:'dad',password:'test-password-123',nickname:'孩子'},'');parent=setup.cookies[0].name+'='+setup.cookies[0].value;
  const code=await ok('/pairing-code');const pair=await post('/pair',{code:code.code},'');child=pair.cookies[0].name+'='+pair.cookies[0].value;
  assert.equal((await post('/preview/session',{role:'mother'})).statusCode,404);
  const taskId=randomUUID();await db.query("INSERT INTO tasks(id,title,category,icon,scheduled_date,estimated_seconds,points) VALUES($1,'数学','学习','笔',CURRENT_DATE,900,2)",[taskId]);
  const focus=async(seconds:number,status='finished',remaining=0,kind='focus')=>{const id=randomUUID();await db.query('INSERT INTO focus_sessions(id,task_id,kind,status,duration_seconds,remaining_seconds,started_at,ended_at) VALUES($1,$2,$3,$4,$5,$6,now(),now())',[id,taskId,kind,status,seconds,remaining]);return id;};
  const id=await focus(7200);
  assert.equal((await post('/savings/review/'+id,{factor:2,version:0},child)).statusCode,403);
  const paused=await focus(900,'paused',300);const rest=await focus(180,'finished',0,'break');
  assert.equal((await post('/savings/review/'+paused,{factor:2,version:0})).statusCode,409);
  assert.equal((await post('/savings/review/'+rest,{factor:2,version:0})).statusCode,404);
  const body={factor:2,version:0,request_id:randomUUID()};
  const responses=await Promise.all([post('/savings/review/'+id,body),post('/savings/review/'+id,body)]);responses.forEach(r=>assert.equal(r.statusCode,200,r.body));
  assert.equal((await state()).savings.seconds,7200);
  assert.equal((await post('/savings/review/'+id,{factor:1,version:0})).statusCode,409);
  await ok('/savings/review/'+id,{factor:1,version:1,reason:'确认只存一半'});
  assert.equal((await state()).savings.seconds,3600);
  const short=await focus(900,'abandoned',300);await ok('/savings/review/'+short,{factor:1,version:0});
  assert.equal((await state()).savings.seconds,3900);
  const zero=await focus(300);await ok('/savings/review/'+zero,{factor:0,version:0});
  assert.equal((await state(child)).savings.reviews,undefined);
  const deposit=await decide('deposit');
  assert.equal((await state()).savings.seconds,2100);
  assert.equal((await state()).savings.term.principal,1800);
  assert.equal((await post('/savings/request',{kind:'deposit'},child)).statusCode,409);
  assert.equal((await post('/savings/request',{kind:'renew'},child)).statusCode,409);
  assert.equal((await post('/savings/request',{kind:'withdraw'},child)).statusCode,403);
  assert.equal((await post('/savings/requests/'+deposit+'/approve')).statusCode,409);
  let s=await settle();assert.equal(s.term.status,'matured');assert.equal(s.term.principal,1800);
  await state();assert.equal((await db.query("SELECT count(*)::int AS n FROM savings_history WHERE kind='mature'")).rows[0].n,1);
  await decide('renew');s=(await state()).savings;assert.equal(s.term.principal,3600);assert.equal(s.term.rounds,1);
  await settle();await decide('renew');s=(await state()).savings;assert.equal(s.term.principal,7200);
  await decide('withdraw',parent);s=(await state()).savings;assert.equal(s.term,null);assert.equal(s.seconds,9300);
  assert.equal((await state()).family.balance,0); // time savings never alter task points
  const extra=await focus(7200);await ok('/savings/review/'+extra,{factor:2,version:0});
  for(let n=0;n<6;n++)await decide('redeem');
  s=(await state()).savings;assert.equal(s.weeklyRemaining,0);
  assert.equal((await post('/savings/request',{kind:'redeem'},child)).statusCode,409);
  await db.query("UPDATE savings_requests SET decided_at=now()-interval '8 days' WHERE kind='redeem'");
  assert.equal((await state()).savings.weeklyRemaining,30);
  // Approval rechecks balance, not just the state at request time.
  await ok('/savings/request',{kind:'redeem'},child);const pending=(await state()).savings.pending[0];
  assert.equal((await post(`/savings/requests/${pending.id}/approve`,{},child)).statusCode,403);
  await db.query('UPDATE savings_wallet SET seconds=0');
  assert.equal((await post(`/savings/requests/${pending.id}/approve`)).statusCode,409);
  await ok(`/savings/requests/${pending.id}/reject`);
  assert.equal((await post('/savings/review/'+extra,{factor:0,version:1,reason:'纠正'})).statusCode,409);
 }finally{await app.close();await db.close();await rm(dir,{recursive:true,force:true});}
});
