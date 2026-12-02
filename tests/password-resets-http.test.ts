import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {database} from '../server/db.js';
import {buildFamilyApp} from '../server/family-app.js';
import {createInitialPlatformAdmin} from '../server/platform-auth.js';
import {familyAuth} from '../server/family-auth.js';

test('密码重置 HTTP 接口：目标核对、权限、来源检查、限流、审计映射与不泄露敏感信息',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'password-resets-http-')),old=process.env.DATA_DIR;
  process.env.DATA_DIR=dir;
  const db=await database(undefined,{multiFamily:true});
  const app=await buildFamilyApp(db,{setupToken:'test',origin:'http://localhost'});
  const post=(path:string,data:any={},cookie='',remoteAddress='127.0.0.1')=>app.inject({
    method:'POST',url:'/api'+path,remoteAddress,
    headers:{'x-growth-client':'1',origin:'http://localhost',cookie},payload:data,
  });
  const get=(path:string,cookie='')=>app.inject({url:'/api'+path,headers:{cookie}});
  const cookieOf=(r:any)=>`${r.cookies[0].name}=${r.cookies[0].value}`;
  try {
    const setup=await post('/setup',{token:'test',username:'parent',password:'old-password-123',nickname:'原家庭'});
    assert.equal(setup.statusCode,200);const parentCookie=cookieOf(setup);
    const parentId=(await db.query('SELECT id FROM parents WHERE family_id=1')).rows[0].id;
    await db.query("INSERT INTO families(nickname,balance) VALUES('其他家庭',17)");
    const otherId=(await db.query("INSERT INTO parents(family_id,family_role,username,password_hash) SELECT 2,'owner','other',password_hash FROM parents WHERE id=$1 RETURNING id",[parentId])).rows[0].id;
    const auth=familyAuth(db);
    const otherCookie='growth_session='+await db.transaction(q=>auth.createSession(q,2,'parent','家长',otherId));
    const childCookie='growth_session='+await db.transaction(q=>auth.createSession(q,1,'child','儿童',null));
    const adminInfo=await createInitialPlatformAdmin(db,'operator','admin-password-123');
    const login=async(ip='127.0.0.1')=>{
      const r=await post('/admin/login',{username:'operator',password:'admin-password-123'},'',ip);
      assert.equal(r.statusCode,200,r.body);return cookieOf(r);
    };
    let admin=await login();

    // 1. Target lookup: auth, params, minimal allowlist, missing/disabled handling.
    for(const c of ['',parentCookie,childCookie]){
      assert.equal((await get('/admin/families/1/password-reset-target',c)).statusCode,401);
      assert.equal((await post('/admin/families/1/password-resets',{parentId,username:'parent'},c,'10.0.0.10')).statusCode,401);
    }
    for(const bad of ['0','-1','1.5','abc','2147483648']){
      assert.equal((await get(`/admin/families/${bad}/password-reset-target`,admin)).statusCode,400);
      assert.equal((await post(`/admin/families/${bad}/password-resets`,{parentId,username:'parent'},admin,'10.0.0.11')).statusCode,400);
    }
    assert.equal((await get('/admin/families/999/password-reset-target',admin)).statusCode,404);
    const targetRes=await get('/admin/families/1/password-reset-target',admin);
    assert.equal(targetRes.statusCode,200,targetRes.body);
    assert.equal(targetRes.headers['cache-control'],'no-store');
    const target=targetRes.json();
    assert.deepEqual(Object.keys(target).sort(),['familyId','familyNickname','familyStatus','parentId','username']);
    assert.deepEqual(target,{familyId:1,familyNickname:'原家庭',familyStatus:'active',parentId,username:'parent'});
    const parentHash=(await db.query('SELECT password_hash FROM parents WHERE id=$1',[parentId])).rows[0].password_hash;
    assert.ok(!targetRes.body.includes(parentHash));

    // 2. Origin & CSRF header checks on both issue and consume routes.
    for(const headers of [
      {cookie:admin},
      {cookie:admin,'x-growth-client':'1',origin:'https://evil.example'},
    ]){
      assert.equal((await app.inject({method:'POST',url:'/api/admin/families/1/password-resets',headers,payload:{parentId,username:'parent'}})).statusCode,403);
      assert.equal((await app.inject({method:'POST',url:'/api/password-reset',headers,payload:{token:'a'.repeat(64),password:'new-password-123'}})).statusCode,403);
    }
    assert.equal((await app.inject({method:'GET',url:'/api/password-reset?token='+'a'.repeat(64)})).statusCode,404);

    // 3. Target account verification before issuing.
    assert.equal((await post('/admin/families/1/password-resets',{parentId,username:'wrong-user'},admin,'10.0.0.12')).statusCode,409);
    assert.equal((await post('/admin/families/1/password-resets',{parentId:otherId,username:'other'},admin,'10.0.0.12')).statusCode,404);
    assert.equal((await post('/admin/families/1/password-resets',{parentId,username:'parent',extra:1},admin,'10.0.0.12')).statusCode,400);

    // 4. Issue, reissue revokes old, consume resets password without auto-login.
    const firstRes=await post('/admin/families/1/password-resets',{parentId,username:'parent'},admin,'10.0.0.13');
    assert.equal(firstRes.statusCode,200,firstRes.body);
    assert.equal(firstRes.headers['cache-control'],'no-store');
    const first=firstRes.json();
    assert.equal(first.familyId,1);assert.equal(first.parentId,parentId);assert.equal(first.username,'parent');
    assert.match(first.token,/^[0-9a-f]{64}$/);

    const secondRes=await post('/admin/families/1/password-resets',{parentId,username:'parent'},admin,'10.0.0.13');
    assert.equal(secondRes.statusCode,200,secondRes.body);
    const second=secondRes.json();

    assert.equal((await post('/password-reset',{token:first.token,password:'new-password-123'},'','10.0.0.14')).statusCode,409);
    assert.equal((await post('/password-reset',{token:second.token,password:'short'},'','10.0.0.14')).statusCode,400);
    assert.equal((await post('/password-reset',{token:second.token,password:'new-password-123',extra:1},'','10.0.0.14')).statusCode,400);

    const consumeRes=await post('/password-reset',{token:second.token,password:'new-password-123'},'','10.0.0.15');
    assert.equal(consumeRes.statusCode,200,consumeRes.body);
    assert.equal(consumeRes.headers['cache-control'],'no-store');
    assert.equal(consumeRes.headers['set-cookie'],undefined);
    assert.deepEqual(consumeRes.json(),{ok:true});
    assert.equal((await post('/password-reset',{token:second.token,password:'another-pass-123'},'','10.0.0.15')).statusCode,409);

    // Old parent session & password invalid; new password works; child & other family intact.
    assert.equal((await get('/session',parentCookie)).statusCode,401);
    assert.equal((await get('/session',childCookie)).statusCode,200);
    assert.equal((await get('/session',otherCookie)).statusCode,200);
    assert.equal((await post('/login',{username:'parent',password:'old-password-123'},'','10.0.0.16')).statusCode,401);
    assert.equal((await post('/login',{username:'parent',password:'new-password-123'},'','10.0.0.16')).statusCode,200);

    // 5. Audit API safe mapping & no secret leakage.
    const auditRes=await get('/admin/audit',admin);
    assert.equal(auditRes.statusCode,200,auditRes.body);
    const auditItems=auditRes.json().items;
    const issuedLog=auditItems.find((i:any)=>i.action==='生成密码重置凭据');
    const consumedLog=auditItems.find((i:any)=>i.action==='完成密码重置');
    assert.ok(issuedLog);assert.equal(issuedLog.admin_id,adminInfo.id);assert.equal(issuedLog.entity_id,String(parentId));
    assert.ok(consumedLog);assert.equal(consumedLog.admin_id,null);assert.equal(consumedLog.entity_id,String(parentId));
    const dbLogs=JSON.stringify((await db.query('SELECT * FROM platform_audit')).rows);
    for(const secret of [first.token,second.token,'old-password-123','new-password-123','http://localhost']){
      assert.ok(!auditRes.body.includes(secret));
      assert.ok(!dbLogs.includes(secret));
    }

    // 6. Suspended family target lookup still works; disabled owner parent returns 404.
    await db.query("UPDATE families SET status='suspended' WHERE id=1");
    assert.equal((await get('/admin/families/1/password-reset-target',admin)).json().familyStatus,'suspended');
    await db.query('UPDATE parents SET disabled_at=now() WHERE id=$1',[parentId]);
    assert.equal((await get('/admin/families/1/password-reset-target',admin)).statusCode,404);
    await db.query('UPDATE parents SET disabled_at=NULL WHERE id=$1',[parentId]);

    // 7. Rate limiting on issue (5/min) and consume (5/min).
    for(let i=0;i<5;i++){
      assert.equal((await post('/admin/families/1/password-resets',{parentId,username:'parent'},admin,'10.0.0.21')).statusCode,200);
    }
    assert.equal((await post('/admin/families/1/password-resets',{parentId,username:'parent'},admin,'10.0.0.21')).statusCode,429);

    for(let i=0;i<5;i++){
      assert.equal((await post('/password-reset',{token:'b'.repeat(64),password:'new-password-123'},'','10.0.0.22')).statusCode,409);
    }
    assert.equal((await post('/password-reset',{token:'b'.repeat(64),password:'new-password-123'},'','10.0.0.22')).statusCode,429);

    // 8. Logged-out, expired and deactivated admin rejected.
    await post('/admin/logout',{},admin,'10.0.0.23');
    assert.equal((await get('/admin/families/1/password-reset-target',admin)).statusCode,401);
    assert.equal((await post('/admin/families/1/password-resets',{parentId,username:'parent'},admin,'10.0.0.23')).statusCode,401);
    admin=await login('10.0.0.24');
    await db.query("UPDATE platform_sessions SET expires_at=now()-interval '1 second'");
    assert.equal((await get('/admin/families/1/password-reset-target',admin)).statusCode,401);
    assert.equal((await post('/admin/families/1/password-resets',{parentId,username:'parent'},admin,'10.0.0.24')).statusCode,401);
    admin=await login('10.0.0.25');
    await db.query('UPDATE platform_admins SET active=false');
    assert.equal((await get('/admin/families/1/password-reset-target',admin)).statusCode,401);
    assert.equal((await post('/admin/families/1/password-resets',{parentId,username:'parent'},admin,'10.0.0.25')).statusCode,401);
  }finally{
    await app.close();await db.close();
    if(old===undefined)delete process.env.DATA_DIR;else process.env.DATA_DIR=old;
    await rm(dir,{recursive:true,force:true});
  }
});
