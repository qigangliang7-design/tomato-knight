import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {database} from '../server/db.js';
import {buildFamilyApp} from '../server/family-app.js';
import {createInitialPlatformAdmin} from '../server/platform-auth.js';

test('平台日志只读列表：权限、稳定分页、安全字段与敏感数据排除',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'platform-audit-')),old=process.env.DATA_DIR;
  process.env.DATA_DIR=dir;
  const db=await database(undefined,{multiFamily:true});
  const app=await buildFamilyApp(db,{setupToken:'test'});
  const post=(path:string,data:any={},cookie='')=>app.inject({method:'POST',url:'/api'+path,headers:{'x-growth-client':'1',cookie},payload:data});
  const get=(cookie='',query='')=>app.inject({url:'/api/admin/audit'+query,headers:{cookie}});
  const cookieOf=(r:any)=>`${r.cookies[0].name}=${r.cookies[0].value}`;
  try {
    const setup=await post('/setup',{token:'test',username:'parent',password:'family-password-123',nickname:'原家庭'});
    assert.equal(setup.statusCode,200);const parent=cookieOf(setup);
    const pair=(await post('/pairing-code',{request_id:randomUUID()},parent)).json();
    const child=cookieOf(await post('/pair',{code:pair.code}));
    await createInitialPlatformAdmin(db,'operator','admin-password-123');
    const login=async()=>{
      const r=await post('/admin/login',{username:'operator',password:'admin-password-123'});
      assert.equal(r.statusCode,200,r.body);return cookieOf(r);
    };
    let admin=await login();
    for(const c of ['',parent,child])assert.equal((await get(c)).statusCode,401);
    const invite=(await post('/admin/invites',{note:'SECRET-NOTE'},admin)).json();
    assert.ok(invite.code);
    const paused=await post('/admin/families/1/status',{status:'suspended'},admin);
    assert.equal(paused.statusCode,200);
    await post('/admin/families/1/status',{status:'active'},admin);
    const secret='SECRET-DETAILS';
    const tied=['00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002'];
    for(const id of tied)await db.query("INSERT INTO platform_audit(id,action,entity_id,details,created_at) VALUES($1,'使用试用邀请',$2,$3,'2099-01-01T00:00:00Z')",[id,invite.id,JSON.stringify({password:secret,token:secret,code:invite.code,tasks:[secret],note:secret})]);
    await db.query("INSERT INTO platform_audit(id,action,entity_id,details) VALUES($1,$2,$2,$3)",[randomUUID(),secret,JSON.stringify({nested:{secret}})]);
    await db.query("INSERT INTO platform_audit(id,action,entity_id) VALUES($1,'暂停家庭',$2)",[randomUUID(),secret]);
    await db.query("INSERT INTO platform_audit(id,action,entity_id,details) VALUES($1,'生成密码重置凭据','1',$2)",[randomUUID(),JSON.stringify({token:secret,url:'https://example.test/#'+secret})]);
    await db.query("INSERT INTO platform_audit(id,action,entity_id) VALUES($1,'完成密码重置',$2)",[randomUUID(),secret]);
    const before=(await db.query('SELECT * FROM platform_audit ORDER BY id')).rows;
    const response=await get(admin),list=response.json();
    assert.equal(response.statusCode,200,response.body);
    assert.equal(response.headers['cache-control'],'no-store');
    assert.equal(list.total,before.length);assert.equal(list.nextOffset,null);
    assert.deepEqual(list.items.slice(0,2).map((i:any)=>i.id),[tied[1],tied[0]]);
    for(const item of list.items){
      assert.deepEqual(Object.keys(item).sort(),['action','admin_id','created_at','entity_id','id']);
      assert.ok(Number.isFinite(Date.parse(item.created_at)));
    }
    assert.equal(list.items.find((i:any)=>i.action==='创建试用邀请').entity_id,invite.id);
    assert.equal(list.items.find((i:any)=>i.action==='恢复家庭').entity_id,'1');
    assert.equal(list.items.find((i:any)=>i.action==='生成密码重置凭据').entity_id,'1');
    assert.equal(list.items.find((i:any)=>i.action==='完成密码重置').entity_id,null);
    assert.equal(list.items.find((i:any)=>i.action==='平台管理员登录').entity_id,null);
    assert.equal(list.items.find((i:any)=>i.action==='其他操作').entity_id,null);
    assert.equal(list.items.find((i:any)=>i.id===tied[0]).admin_id,null);
    const credentials=(await db.query('SELECT password_hash FROM platform_admins')).rows[0].password_hash;
    const tokenHash=(await db.query('SELECT token_hash FROM platform_sessions')).rows[0].token_hash;
    for(const value of [secret,'SECRET-NOTE',invite.code,credentials,tokenHash,admin.split('=')[1]])assert.ok(!response.body.includes(value));
    const collected:any[]=[];
    let offset:number|null=0;
    while(offset!==null){
      const page:{items:any[];total:number;nextOffset:number|null}=(await get(admin,`?limit=2&offset=${offset}`)).json();
      assert.equal(page.total,list.total);collected.push(...page.items);offset=page.nextOffset;
    }
    assert.deepEqual(collected,list.items);
    assert.deepEqual((await get(admin,'?offset=9999')).json(),{items:[],total:list.total,nextOffset:null});
    for(const query of ['?limit=0','?limit=101','?limit=1.5','?limit=abc','?offset=-1','?offset=10001','?offset=abc'])assert.equal((await get(admin,query)).statusCode,400,query);
    assert.deepEqual((await db.query('SELECT * FROM platform_audit ORDER BY id')).rows,before);
    for(const method of ['POST','PUT','DELETE'] as const)assert.equal((await app.inject({method,url:'/api/admin/audit',headers:{cookie:admin,'x-growth-client':'1'}})).statusCode,404);
    // Test fixture only: exercise the genuinely empty table as well as an empty page.
    await db.query('DELETE FROM platform_audit');
    assert.deepEqual((await get(admin)).json(),{items:[],total:0,nextOffset:null});
    await post('/admin/logout',{},admin);assert.equal((await get(admin)).statusCode,401);
    admin=await login();
    await db.query("UPDATE platform_sessions SET expires_at=now()-interval '1 second'");
    assert.equal((await get(admin)).statusCode,401);
    admin=await login();
    await db.query('UPDATE platform_admins SET active=false');
    assert.equal((await get(admin)).statusCode,401);
  }finally{
    await app.close();await db.close();
    if(old===undefined)delete process.env.DATA_DIR;else process.env.DATA_DIR=old;
    await rm(dir,{recursive:true,force:true});
  }
});
