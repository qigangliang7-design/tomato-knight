import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {FastifyRequest} from 'fastify';
import {database} from '../server/db.js';
import {buildFamilyApp} from '../server/family-app.js';
import {createInitialPlatformAdmin} from '../server/platform-auth.js';
import {familyAuth} from '../server/family-auth.js';
import {passwordResets} from '../server/password-resets.js';
import {resetParentPasswordByUsername} from '../scripts/reset-password.js';

test('多家庭运维脚本：按账号名应急重置密码隔离其他家庭与儿童配对，并作废旧重置链接',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'ops-scripts-')),old=process.env.DATA_DIR;
  process.env.DATA_DIR=dir;
  const db=await database(undefined,{multiFamily:true});
  const app=await buildFamilyApp(db,{setupToken:'test',origin:'http://localhost'});
  const post=(path:string,data:any={},cookie='')=>app.inject({
    method:'POST',url:'/api'+path,
    headers:{'x-growth-client':'1',origin:'http://localhost',cookie},payload:data,
  });
  const get=(path:string,cookie='')=>app.inject({url:'/api'+path,headers:{cookie}});
  const cookieOf=(r:any)=>`${r.cookies[0].name}=${r.cookies[0].value}`;
  try {
    const f1=await post('/setup',{token:'test',username:'family1',password:'old-f1-password',nickname:'家庭一'});
    assert.equal(f1.statusCode,200);const f1Cookie=cookieOf(f1);
    await db.query("INSERT INTO families(nickname,balance) VALUES('家庭二',25)");
    const f2ParentId=(await db.query(
      "INSERT INTO parents(family_id,family_role,username,password_hash) SELECT 2,'owner','family2',password_hash FROM parents WHERE family_id=1 RETURNING id",
    )).rows[0].id;
    const auth=familyAuth(db);
    const f2ParentCookie='growth_session='+await db.transaction(q=>auth.createSession(q,2,'parent','家长',f2ParentId));
    const f2ChildCookie='growth_session='+await db.transaction(q=>auth.createSession(q,2,'child','儿童',null));

    const admin=await createInitialPlatformAdmin(db,'ops-admin','ops-admin-pass-123');
    assert.equal(admin.username,'ops-admin');
    await assert.rejects(createInitialPlatformAdmin(db,'second-admin','second-admin-pass'),{statusCode:409});

    const adminLogin=await post('/admin/login',{username:'ops-admin',password:'ops-admin-pass-123'});
    assert.equal(adminLogin.statusCode,200);const adminCookie=cookieOf(adminLogin);
    const req={cookies:Object.fromEntries([adminCookie.split('=')])} as unknown as FastifyRequest;
    const pendingReset=await passwordResets(db).issue(req,2,f2ParentId,'family2');

    // Validation & missing/disabled rejection.
    await assert.rejects(resetParentPasswordByUsername(db,'no-such-user','valid-password-123'),/不存在或已停用/);
    await assert.rejects(resetParentPasswordByUsername(db,'family2','short'),/10～128/);
    await assert.rejects(resetParentPasswordByUsername(db,'ab','valid-password-123'),/3～40/);
    await db.query('UPDATE parents SET disabled_at=now() WHERE id=$1',[f2ParentId]);
    await assert.rejects(resetParentPasswordByUsername(db,'family2','valid-password-123'),/不存在或已停用/);
    await db.query('UPDATE parents SET disabled_at=NULL WHERE id=$1',[f2ParentId]);

    // Reset Family 2 parent password via ops helper.
    const result=await resetParentPasswordByUsername(db,' family2 ','new-f2-password-999');
    assert.deepEqual(result,{familyId:2,parentId:f2ParentId,username:'family2'});

    // Family 2 old parent session & old password revoked; pending reset token revoked; child & Family 1 intact.
    assert.equal((await get('/session',f2ParentCookie)).statusCode,401);
    assert.equal((await get('/session',f2ChildCookie)).statusCode,200);
    assert.equal((await get('/session',f1Cookie)).statusCode,200);
    assert.equal((await post('/login',{username:'family2',password:'old-f1-password'})).statusCode,401);
    assert.equal((await post('/login',{username:'family2',password:'new-f2-password-999'})).statusCode,200);
    assert.equal((await post('/password-reset',{token:pendingReset.token,password:'hijack-password-123'})).statusCode,409);

    // Audit safely records completion without leaking password.
    const audit=await get('/admin/audit',adminCookie);
    assert.equal(audit.statusCode,200);
    const item=audit.json().items.find((i:any)=>i.action==='完成密码重置');
    assert.ok(item);assert.equal(item.entity_id,String(f2ParentId));assert.equal(item.admin_id,null);
    assert.ok(!audit.body.includes('new-f2-password-999'));
    const rawLogs=JSON.stringify((await db.query('SELECT * FROM platform_audit')).rows);
    assert.ok(!rawLogs.includes('new-f2-password-999'));
  }finally{
    await app.close();await db.close();
    if(old===undefined)delete process.env.DATA_DIR;else process.env.DATA_DIR=old;
    await rm(dir,{recursive:true,force:true});
  }
});
