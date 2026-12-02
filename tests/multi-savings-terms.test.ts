import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {database} from '../server/db.js';
import {buildFamilyApp} from '../server/family-app.js';
import {parseBatchLines} from '../src/BatchTasksModal.js';

test('多笔定期储蓄：支持 30/60/90 分钟存入、最多同时 3 笔、独立到期与续存取回',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'multi-savings-')),old=process.env.DATA_DIR;
  process.env.DATA_DIR=dir;
  const db=await database(undefined,{multiFamily:true});
  const app=await buildFamilyApp(db,{setupToken:'test',origin:'http://localhost'});
  const post=(path:string,data:any={},cookie='')=>app.inject({
    method:'POST',url:'/api'+path,
    headers:{'x-growth-client':'1',origin:'http://localhost',cookie},
    payload:{request_id:randomUUID(),...data},
  });
  const get=(path:string,cookie='')=>app.inject({url:'/api'+path,headers:{cookie}});
  const cookieOf=(r:any)=>`${r.cookies[0].name}=${r.cookies[0].value}`;
  try {
    const setup=await post('/setup',{token:'test',username:'parent',password:'family-password-123',nickname:'小豆'});
    assert.equal(setup.statusCode,200);const parent=cookieOf(setup);
    // Give 240 minutes (14400 seconds) available balance.
    await db.query('UPDATE savings_wallet SET seconds=14400 WHERE family_id=1');

    // Reject invalid minutes option.
    assert.equal((await post('/savings/request',{kind:'deposit',minutes:45},parent)).statusCode,400);

    // Deposit 30, 60, 90 minutes (total 180 min -> remaining 60 min).
    for(const minutes of [30,60,90]){
      const req=await post('/savings/request',{kind:'deposit',minutes},parent);
      assert.equal(req.statusCode,200,req.body);
      const state=(await get('/savings-state',parent)).json();
      assert.equal(state.pending.length,1);
      assert.equal(Number(state.pending[0].principal),minutes*60);
      const approve=await post(`/savings/requests/${state.pending[0].id}/approve`,{},parent);
      assert.equal(approve.statusCode,200,approve.body);
    }

    const afterThree=(await get('/savings-state',parent)).json();
    assert.equal(afterThree.terms.length,3);
    assert.deepEqual(afterThree.terms.map((t:any)=>t.principal),[1800,3600,5400]);
    assert.equal(afterThree.seconds,3600);

    // 4th concurrent deposit must be rejected even though 60 min remains.
    assert.equal((await post('/savings/request',{kind:'deposit',minutes:30},parent)).statusCode,409);

    // Mature terms #1 and #2 simultaneously; renew #1, withdraw #2.
    const [t1,t2,t3]=afterThree.terms;
    await db.query("UPDATE savings_terms SET matures_at=now()-interval '1 minute' WHERE id IN ($1,$2)",[t1.id,t2.id]);
    const maturedState=(await get('/savings-state',parent)).json();
    assert.equal(maturedState.terms.find((t:any)=>t.id===t1.id).status,'matured');
    assert.equal(maturedState.terms.find((t:any)=>t.id===t2.id).status,'matured');
    assert.equal(maturedState.terms.find((t:any)=>t.id===t3.id).status,'active');

    // Renew t1 (30 -> 60 min principal).
    assert.equal((await post('/savings/request',{kind:'renew',term_id:t1.id},parent)).statusCode,200);
    let pendingId=(await get('/savings-state',parent)).json().pending[0].id;
    assert.equal((await post(`/savings/requests/${pendingId}/approve`,{},parent)).statusCode,200);

    // Withdraw t2 (60 * 2 = 120 min returned to wallet -> 3600 + 7200 = 10800).
    assert.equal((await post('/savings/request',{kind:'withdraw',term_id:t2.id},parent)).statusCode,200);
    pendingId=(await get('/savings-state',parent)).json().pending[0].id;
    assert.equal((await post(`/savings/requests/${pendingId}/approve`,{},parent)).statusCode,200);

    const finalState=(await get('/savings-state',parent)).json();
    assert.equal(finalState.terms.length,2);
    assert.equal(finalState.seconds,10800);
    assert.equal(finalState.terms.find((t:any)=>t.id===t1.id).principal,3600);
    assert.equal(finalState.terms.find((t:any)=>t.id===t1.id).status,'active');

    // Now that open terms = 2 < 3, a new 90-min deposit is allowed again.
    assert.equal((await post('/savings/request',{kind:'deposit',minutes:90},parent)).statusCode,200);

    // Custom weekly game limit setting updates weeklyLimit & weeklyRemaining.
    assert.equal((await post('/settings',{nickname:'小豆',daily_cap:20,weekly_game_limit:45},parent)).statusCode,200);
    const updatedLimit=(await get('/savings-state',parent)).json();
    assert.equal(updatedLimit.weeklyLimit,45);
    assert.equal(updatedLimit.weeklyRemaining,45);

    // Approve the pending 90-min deposit first, then test 10-min & 15-min game redemptions.
    const pending90=updatedLimit.pending[0].id;
    assert.equal((await post(`/savings/requests/${pending90}/approve`,{},parent)).statusCode,200);
    await db.query('UPDATE savings_wallet SET seconds=10800 WHERE family_id=1');
    // Request 10 min game (= 60 min / 3600s focus) and approve.
    assert.equal((await post('/savings/request',{kind:'redeem',game_minutes:10},parent)).statusCode,200);
    const pendingRedeem=(await get('/savings-state',parent)).json().pending[0].id;
    assert.equal((await post(`/savings/requests/${pendingRedeem}/approve`,{},parent)).statusCode,200);
    const afterRedeem10=(await get('/savings-state',parent)).json();
    assert.equal(afterRedeem10.seconds,7200);
    assert.equal(afterRedeem10.weeklyRemaining,35);

    // Parent direct action: redeem 15 min game (= 90 min / 5400s focus) directly.
    assert.equal((await post('/savings/parent-action',{kind:'redeem',game_minutes:15},parent)).statusCode,200);
    const afterParentRedeem=(await get('/savings-state',parent)).json();
    assert.equal(afterParentRedeem.seconds,1800);
    assert.equal(afterParentRedeem.weeklyRemaining,20);
    // Insufficient focus balance for 10 min game (needs 3600s, only 1800s left).
    assert.equal((await post('/savings/parent-action',{kind:'redeem',game_minutes:10},parent)).statusCode,409);

    // Parent direct action: early withdraw of an active term returns principal.
    const activeTerm=afterParentRedeem.terms[0];
    assert.equal((await post('/savings/parent-action',{kind:'withdraw',term_id:activeTerm.id},parent)).statusCode,200);
    const afterEarly=(await get('/savings-state',parent)).json();
    assert.equal(afterEarly.terms.length,afterParentRedeem.terms.length-1);
    assert.equal(afterEarly.seconds,1800+activeTerm.principal);

    // Child self-service: deposit, matured renew, matured withdraw succeed directly; early withdraw rejected (403).
    const pairCode=(await post('/pairing-code',{},parent)).json().code;
    const child=cookieOf(await post('/pair',{code:pairCode,name:'儿童 iPad'}));
    assert.equal((await post('/savings/child-term',{kind:'deposit',minutes:30},child)).statusCode,200);
    const childAfterDeposit=(await get('/savings-state',child)).json();
    const newestTerm=childAfterDeposit.terms[childAfterDeposit.terms.length-1];
    assert.equal(newestTerm.principal,1800);
    assert.equal((await post('/savings/child-term',{kind:'withdraw',term_id:newestTerm.id},child)).statusCode,403);
    await db.query("UPDATE savings_terms SET matures_at=now()-interval '1 minute' WHERE id=$1",[newestTerm.id]);
    assert.equal((await post('/savings/child-term',{kind:'withdraw',term_id:newestTerm.id},child)).statusCode,200);
    const childAfterWithdraw=(await get('/savings-state',child)).json();
    assert.equal(childAfterWithdraw.seconds,childAfterDeposit.seconds+3600);
  }finally{
    await app.close();await db.close();
    if(old===undefined)delete process.env.DATA_DIR;else process.env.DATA_DIR=old;
    await rm(dir,{recursive:true,force:true});
  }
});

test('批量任务文本解析：支持纯名称、附带积分、竖线分类与微信群作业格式',()=>{
  const parsed=parseBatchLines('1. 数学第1面\n英语听读 3分\n- 整理书包 | 自理 | 1分\n\n',{category:'学习',icon:'✏️',points:2});
  assert.equal(parsed.length,3);
  assert.deepEqual(parsed.map(p=>({title:p.title,category:p.category,points:p.points})),[
    {title:'数学第1面',category:'学习',points:2},
    {title:'英语听读',category:'学习',points:3},
    {title:'整理书包',category:'自理',points:1},
  ]);

  const wechat=parseBatchLines(
    '13-4语1、读15.16课各3次,预习17课。2.完成练习卷(2面)；【数学】13周4\n1、背乘法口诀7、8、9\n2、复习：',
    {category:'学习',icon:'✏️',points:2},
  );
  assert.deepEqual(wechat.map(p=>p.title),[
    '语文：读15.16课各3次',
    '语文：预习17课',
    '语文：完成练习卷(2面)',
    '数学：背乘法口诀7、8、9',
    '数学：复习',
  ]);
  assert.equal(wechat[0].icon,'📚');
  assert.equal(wechat[3].icon,'🧮');
});
