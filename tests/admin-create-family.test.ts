import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {database} from '../server/db.js';
import {buildFamilyApp} from '../server/family-app.js';
import {createInitialPlatformAdmin} from '../server/platform-auth.js';

test('后台新建家庭（8位以上初始密码）+ 首次登录强制改密与填写孩子昵称',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'admin-create-family-')),old=process.env.DATA_DIR;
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
    const setup=await post('/setup',{token:'test',username:'dad1',password:'dad1-pass-123',nickname:'小豆'});
    assert.equal(setup.statusCode,200);const dad1Cookie=cookieOf(setup);
    assert.equal((await get('/session',dad1Cookie)).json().mustChangePassword,false);

    await createInitialPlatformAdmin(db,'sysadmin','sysadmin-pass-123');
    const adminCookie=cookieOf(await post('/admin/login',{username:'sysadmin',password:'sysadmin-pass-123'}));

    // Auth & validation checks.
    assert.equal((await post('/admin/families',{username:'dad2',password:'init1234'},'')).statusCode,401);
    assert.equal((await post('/admin/families',{username:'dad2',password:'init1234'},dad1Cookie)).statusCode,401);
    assert.equal((await post('/admin/families',{username:'dad2',password:'short77'},adminCookie)).statusCode,400);

    // Create family with 8-char initial password.
    const created=await post('/admin/families',{username:'张三',password:'init1234'},adminCookie);
    assert.equal(created.statusCode,200,created.body);
    assert.equal(created.json().parent_username,'张三');
    assert.equal(created.json().must_change_password,true);

    // Duplicate username rejected.
    assert.equal((await post('/admin/families',{username:'张三',password:'init1234'},adminCookie)).statusCode,409);

    // Admin family list displays parent_username and must_change_password without leaking password.
    const familiesRes=await get('/admin/families',adminCookie);
    assert.equal(familiesRes.statusCode,200);
    assert.ok(!familiesRes.body.includes('init1234'));
    const f2=familiesRes.json().items.find((x:any)=>x.parent_username==='张三');
    assert.ok(f2);assert.equal(f2.must_change_password,true);

    // Audit log records '后台创建家庭' without password.
    const auditRes=await get('/admin/audit',adminCookie);
    assert.ok(auditRes.json().items.some((x:any)=>x.action==='后台创建家庭' && x.entity_id===String(f2.id)));
    assert.ok(!auditRes.body.includes('init1234'));

    // New parent logs in with initial password -> mustChangePassword is true.
    const f2Login=await post('/login',{username:'张三',password:'init1234'});
    assert.equal(f2Login.statusCode,200);const f2Cookie=cookieOf(f2Login);
    assert.equal((await get('/session',f2Cookie)).json().mustChangePassword,true);

    // Onboarding rejects same password & short password.
    assert.equal((await post('/parent/complete-onboarding',{nickname:'乐乐',password:'init1234'},f2Cookie)).statusCode,400);
    assert.equal((await post('/parent/complete-onboarding',{nickname:'乐乐',password:'1234567'},f2Cookie)).statusCode,400);

    // Onboarding succeeds with 8-char new password & child nickname.
    const done=await post('/parent/complete-onboarding',{nickname:'乐乐',password:'newpass8'},f2Cookie);
    assert.equal(done.statusCode,200,done.body);
    assert.equal((await get('/session',f2Cookie)).json().mustChangePassword,false);
    assert.equal((await get('/state',f2Cookie)).json().family.nickname,'乐乐');

    // Old initial password rejected; new password accepted.
    assert.equal((await post('/login',{username:'张三',password:'init1234'})).statusCode,401);
    assert.equal((await post('/login',{username:'张三',password:'newpass8'})).statusCode,200);

    // Family #1 cannot be deleted; Family #2 can be deleted cleanly and frees capacity.
    assert.equal((await post('/admin/families/1/delete',{},adminCookie)).statusCode,403);
    assert.equal((await post(`/admin/families/${f2.id}/delete`,{},adminCookie)).statusCode,200);
    assert.equal((await get('/admin/families',adminCookie)).json().total,1);
    assert.equal((await post('/login',{username:'张三',password:'newpass8'})).statusCode,401);
    assert.equal((await get('/state',dad1Cookie)).statusCode,200);
    assert.ok((await get('/admin/audit',adminCookie)).json().items.some((x:any)=>x.action==='删除家庭' && x.entity_id===String(f2.id)));
  }finally{
    await app.close();await db.close();
    if(old===undefined)delete process.env.DATA_DIR;else process.env.DATA_DIR=old;
    await rm(dir,{recursive:true,force:true});
  }
});
