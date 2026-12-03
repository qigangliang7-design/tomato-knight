import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {database} from '../server/db.js';
import {buildFamilyApp} from '../server/family-app.js';
import {trialInvites} from '../server/trial-invites.js';
test('试用邀请单次、7天、撤销和并发名额限制，失败不消耗邀请',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'growth-invites-')),old=process.env.DATA_DIR;
  process.env.DATA_DIR=dir;
  const db=await database(undefined,{multiFamily:true});
  const app=await buildFamilyApp(db,{setupToken:'test',trialRegistration:true});
  let address=1;
  const post=(path:string,data:any)=>app.inject({method:'POST',url:'/api'+path,remoteAddress:`127.0.0.${address++}`,headers:{'x-growth-client':'1'},payload:data});
  const registration=(code:string,username:string,extra={})=>post('/register',{code,username,password:'password-testing-123',nickname:'测试家庭',acceptedTrial:true,...extra});
  try {
    const setup=await post('/setup',{token:'test',username:'original',password:'password-testing-123',nickname:'原家庭'});
    assert.equal(setup.statusCode,200,setup.body);
    const admin=randomUUID();
    await db.query("INSERT INTO platform_admins(id,username,password_hash) VALUES($1,'operator','test-only-unused')",[admin]);
    const service=trialInvites(db);
    await assert.rejects(service.issue(randomUUID()),{statusCode:403});
    const invite=await service.issue(admin,'朋友试用');
    const stored=(await db.query('SELECT * FROM trial_invites WHERE id=$1',[invite.id])).rows[0];
    assert.notEqual(stored.code_hash,invite.code);
    assert.equal(new Date(stored.expires_at).getTime()-new Date(stored.created_at).getTime(),7*86400000);
    assert.equal((await registration(invite.code,'original')).statusCode,409);
    assert.equal((await registration(invite.code,'first',{acceptedTrial:false})).statusCode,400);
    assert.equal((await db.query('SELECT used_at FROM trial_invites WHERE id=$1',[invite.id])).rows[0].used_at,null);
    const attempts=await Promise.all([registration(invite.code,'first'),registration(invite.code,'second')]);
    assert.deepEqual(attempts.map(r=>r.statusCode).sort(),[200,409]);
    const success=attempts.find(r=>r.statusCode===200)!;
    const session=`growth_session=${success.cookies[0].value}`;
    const s=await app.inject({url:'/api/state',headers:{cookie:session}});
    assert.equal(s.statusCode,200,s.body);
    assert.notEqual(s.json().familyId,1);
    assert.equal(s.json().family.balance,0);assert.equal(s.json().savings.seconds,0);
    assert.deepEqual(s.json().tasks,[]);assert.equal(s.json().parents.length,1);
    await assert.rejects(service.revoke(admin,invite.id),{statusCode:409});
    // Expiration after registration never disables the created family.
    await db.query("UPDATE trial_invites SET expires_at=now()-interval '1 day' WHERE id=$1",[invite.id]);
    assert.equal((await app.inject({url:'/api/state',headers:{cookie:session}})).statusCode,200);
    const expired=await service.issue(admin);
    await db.query("UPDATE trial_invites SET expires_at=now()-interval '1 second' WHERE id=$1",[expired.id]);
    assert.equal((await registration(expired.code,'expired')).statusCode,409);
    const revoked=await service.issue(admin);await service.revoke(admin,revoked.id);await service.revoke(admin,revoked.id);
    assert.equal((await registration(revoked.code,'revoked')).statusCode,409);
    // Original + first + two more = 4. Unlimited by default: 5th & 6th both succeed.
    for(const name of ['third','fourth'])assert.equal((await registration((await service.issue(admin)).code,name)).statusCode,200);
    const fifth=await service.issue(admin),sixth=await service.issue(admin);
    const unlimited=await Promise.all([registration(fifth.code,'fifth'),registration(sixth.code,'sixth')]);
    assert.deepEqual(unlimited.map(r=>r.statusCode).sort(),[200,200]);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM families')).rows[0].n,6);
    // Optional explicit cap still serializes concurrent registrations for the last slot.
    await db.query('UPDATE trial_settings SET max_families=7 WHERE id=1');
    const finalA=await service.issue(admin),finalB=await service.issue(admin);
    const last=await Promise.all([registration(finalA.code,'seventh'),registration(finalB.code,'eighth')]);
    assert.deepEqual(last.map(r=>r.statusCode).sort(),[200,409]);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM families')).rows[0].n,7);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM parents')).rows[0].n,7);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM savings_wallet')).rows[0].n,7);
    const unused=last[0].statusCode===409?finalA:finalB;
    assert.equal((await db.query('SELECT used_at FROM trial_invites WHERE id=$1',[unused.id])).rows[0].used_at,null);
    const audit=JSON.stringify((await db.query('SELECT * FROM platform_audit')).rows);
    assert.ok(!audit.includes(invite.code));assert.ok(!audit.includes('password-testing-123'));
    assert.equal((await app.inject({method:'POST',url:'/api/admin/invites',headers:{'x-growth-client':'1',cookie:session},payload:{}})).statusCode,401);
  }finally{
    await app.close();await db.close();
    if(old===undefined)delete process.env.DATA_DIR;else process.env.DATA_DIR=old;
    await rm(dir,{recursive:true,force:true});
  }
});
