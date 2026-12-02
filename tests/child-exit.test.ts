import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {database} from '../server/db.js';
import {buildFamilyApp} from '../server/family-app.js';

test('儿童端退出需验证本家庭家长密码：错误密码拦截、跨家庭密码拒绝、正确密码撤销儿童会话并限流',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'child-exit-')),old=process.env.DATA_DIR;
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
    const setup=await post('/setup',{token:'test',username:'parent1',password:'parent1-secret-123',nickname:'小豆'});
    assert.equal(setup.statusCode,200);const parentCookie=cookieOf(setup);
    const pairCode=(await post('/pairing-code',{request_id:randomUUID()},parentCookie)).json().code;
    const childCookie=cookieOf(await post('/pair',{code:pairCode,name:'儿童 iPad'}));

    // Parent session cannot use child verify-exit.
    assert.equal((await post('/child/verify-exit',{password:'parent1-secret-123'},parentCookie,'10.0.0.1')).statusCode,401);

    // Wrong password rejected; child stays logged in.
    const wrong=await post('/child/verify-exit',{password:'wrong-password'},childCookie,'10.0.0.2');
    assert.equal(wrong.statusCode,401);
    assert.match(wrong.json().error,/爸爸妈妈/);
    assert.equal((await get('/session',childCookie)).statusCode,200);

    // Rate limit 5/min enforced.
    for(let i=0;i<5;i++){
      assert.equal((await post('/child/verify-exit',{password:'bad-pass'},childCookie,'10.0.0.3')).statusCode,401);
    }
    assert.equal((await post('/child/verify-exit',{password:'parent1-secret-123'},childCookie,'10.0.0.3')).statusCode,429);

    // Correct parent password revokes child session while keeping parent session intact.
    const ok=await post('/child/verify-exit',{password:'parent1-secret-123'},childCookie,'10.0.0.4');
    assert.equal(ok.statusCode,200);
    assert.equal((await get('/session',childCookie)).statusCode,401);
    assert.equal((await get('/session',parentCookie)).statusCode,200);
  }finally{
    await app.close();await db.close();
    if(old===undefined)delete process.env.DATA_DIR;else process.env.DATA_DIR=old;
    await rm(dir,{recursive:true,force:true});
  }
});
