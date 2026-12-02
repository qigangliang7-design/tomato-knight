import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {database} from '../server/db.js';
import {buildFamilyApp} from '../server/family-app.js';

test('正式多家庭入口：静态文件托管、/admin SPA、路径穿越拦截、健康检查版本与注册开关',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'family-prod-entry-')),old=process.env.DATA_DIR;
  const staticDir=join(dir,'dist');
  await mkdir(join(staticDir,'assets'),{recursive:true});
  await writeFile(join(staticDir,'index.html'),'<!doctype html><div id="root"></div>');
  await writeFile(join(staticDir,'assets','app.js'),'console.log(1);');
  process.env.DATA_DIR=join(dir,'db');
  const db=await database(undefined,{multiFamily:true});
  const appClosed=await buildFamilyApp(db,{setupToken:'test',origin:'https://example.test',production:true,trialRegistration:false,staticDir});
  const appOpen=await buildFamilyApp(db,{setupToken:'test',origin:'https://example.test',production:true,trialRegistration:true,staticDir});
  try {
    const health=await appClosed.inject('/api/health');
    assert.equal(health.statusCode,200);
    assert.deepEqual(health.json(),{ok:true,mode:'multi-family',version:'1.2.0'});

    const home=await appClosed.inject('/');
    assert.equal(home.statusCode,200);
    assert.match(String(home.headers['content-type']),/text\/html/);
    assert.equal(home.headers['cache-control'],'no-cache');

    const admin=await appClosed.inject('/admin');
    assert.equal(admin.statusCode,200);
    assert.match(String(admin.headers['content-type']),/text\/html/);

    const asset=await appClosed.inject('/assets/app.js');
    assert.equal(asset.statusCode,200);
    assert.match(String(asset.headers['cache-control']),/immutable/);

    // Path traversal & unknown routes blocked.
    assert.equal((await appClosed.inject('/../package.json')).statusCode,404);
    assert.equal((await appClosed.inject('/api/no-such-route')).statusCode,404);

    // TRIAL_REGISTRATION=0 keeps /api/register closed; TRIAL_REGISTRATION=1 exposes it.
    const regClosed=await appClosed.inject({method:'POST',url:'/api/register',headers:{'x-growth-client':'1',origin:'https://example.test'},payload:{}});
    assert.equal(regClosed.statusCode,404);
    const regOpen=await appOpen.inject({method:'POST',url:'/api/register',headers:{'x-growth-client':'1',origin:'https://example.test'},payload:{}});
    assert.equal(regOpen.statusCode,400);
  }finally{
    await appClosed.close();await appOpen.close();await db.close();
    if(old===undefined)delete process.env.DATA_DIR;else process.env.DATA_DIR=old;
    await rm(dir,{recursive:true,force:true});
  }
});
