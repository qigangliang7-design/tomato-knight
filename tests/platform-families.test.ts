import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {database} from '../server/db.js';
import {buildFamilyApp} from '../server/family-app.js';
import {createInitialPlatformAdmin} from '../server/platform-auth.js';

test('平台家庭列表仅管理员可读，分页包含暂停家庭且不泄露家庭业务数据',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'platform-families-')),old=process.env.DATA_DIR;
  process.env.DATA_DIR=dir;
  const db=await database(undefined,{multiFamily:true});
  const app=await buildFamilyApp(db,{setupToken:'test'});
  const post=(path:string,data:any={},cookie='')=>app.inject({method:'POST',url:'/api'+path,headers:{'x-growth-client':'1',cookie},payload:data});
  const get=(cookie='',query='')=>app.inject({url:'/api/admin/families'+query,headers:{cookie}});
  const cookieOf=(r:any)=>`${r.cookies[0].name}=${r.cookies[0].value}`;
  try {
    const setup=await post('/setup',{token:'test',username:'parent',password:'family-password-123',nickname:'原家庭'});
    assert.equal(setup.statusCode,200);const parent=cookieOf(setup);
    const pair=(await post('/pairing-code',{request_id:randomUUID()},parent)).json();
    const child=cookieOf(await post('/pair',{code:pair.code}));
    await db.query("INSERT INTO families(nickname,status,balance) VALUES('暂停家庭','suspended',37),('新家庭','active',19)");
    const before=(await db.query('SELECT * FROM families ORDER BY id')).rows;
    await createInitialPlatformAdmin(db,'operator','admin-password-123');
    const login=async()=>{
      const r=await post('/admin/login',{username:'operator',password:'admin-password-123'});
      assert.equal(r.statusCode,200,r.body);return cookieOf(r);
    };
    let admin=await login();
    for(const c of ['',parent,child])assert.equal((await get(c)).statusCode,401);
    const response=await get(admin),list=response.json();
    assert.equal(response.statusCode,200,response.body);
    assert.equal(response.headers['cache-control'],'no-store');
    assert.equal(list.total,3);assert.equal(list.nextOffset,null);
    assert.deepEqual(list.items.map((i:any)=>[i.id,i.nickname,i.status]),before.map(i=>[i.id,i.nickname,i.status]));
    for(const item of list.items){
      assert.deepEqual(Object.keys(item).sort(),['created_at','id','must_change_password','nickname','parent_username','status']);
      assert.ok(Number.isFinite(Date.parse(item.created_at)));
    }
    const first=(await get(admin,'?limit=2')).json(),last=(await get(admin,'?limit=2&offset=2')).json();
    assert.equal(first.nextOffset,2);assert.equal(last.nextOffset,null);
    assert.deepEqual([...first.items,...last.items],list.items);
    assert.deepEqual((await get(admin,'?offset=99')).json(),{items:[],total:3,activeCount:2,suspendedCount:1,maxFamilies:null,nextOffset:null});
    for(const query of ['?limit=0','?limit=101','?limit=1.5','?offset=-1','?offset=10001','?offset=abc'])assert.equal((await get(admin,query)).statusCode,400,query);
    assert.deepEqual((await db.query('SELECT * FROM families ORDER BY id')).rows,before);
    assert.equal((await app.inject({url:'/api/state',headers:{cookie:admin}})).statusCode,401);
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
