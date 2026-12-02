import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { familyOffline, type OfflineIdentity, type CacheLock } from "../src/family-offline.js";

test("离线缓存和队列隔离，切换身份及失败重放不丢失操作", async () => {
  const data = new Map<string, unknown>();
  data.set("state", {secret:"旧版全局缓存"});
  const cache = familyOffline({read: async k => structuredClone(data.get(k)), write:async (k,v) => {data.set(k,structuredClone(v));}});
  const a: OfflineIdentity = {familyId:1,sessionId:randomUUID(),role:"child",parentId:null};
  const b: OfflineIdentity = {familyId:2,sessionId:randomUUID(),role:"parent",parentId:3};
  const operation = () => ({path:`/tasks/${randomUUID()}/complete`,body:{request_id:randomUUID(),version:1}});
  await assert.rejects(cache.restore(),/联网/);
  cache.bind(a);
  assert.equal((await cache.restore()).state,undefined);
  const op=operation();
  await Promise.all([cache.saveState({...a,secret:"家庭一"}),cache.enqueue(op)]);
  assert.equal((await cache.restore()).pending.length,1);
  cache.bind(b);
  assert.deepEqual((await cache.restore()).pending,[]);
  assert.equal((await cache.restore()).state,undefined);
  assert.throws(()=>cache.saveState({...a}),/身份/);
  await cache.saveState({...b,secret:"家庭二"});
  cache.bind(a);
  let sent=0;
  await assert.rejects(cache.replay(async()=>b,async()=>{sent++;}),/身份/);
  assert.equal(sent,0);
  assert.equal((await cache.restore()).pending.length,1);
  await assert.rejects(cache.replay(async()=>a,async()=>{throw new Error("网络中断");}),/网络中断/);
  assert.deepEqual((await cache.restore()).pending,[op]);
  // Changing identity while a verification request is in flight prevents send.
  await assert.rejects(cache.replay(async()=>{cache.bind(b);return a;},async()=>{sent++;}),/身份/);
  assert.equal(sent,0);
  cache.bind(a);
  // If the response arrives after a switch, preserve the old request UUID so
  // server idempotency can safely resolve its uncertain outcome later.
  await assert.rejects(cache.replay(async()=>a,async()=>{sent++;cache.bind(b);}),/身份/);
  cache.bind(a);
  assert.deepEqual((await cache.restore()).pending,[op]);
  await cache.replay(async()=>a,async (request,headers)=>{
    assert.deepEqual(request,op);
    assert.equal(headers['X-Growth-Family'],'1');
    assert.equal(headers['X-Growth-Session'],a.sessionId);
  });
  assert.equal((await cache.restore()).pending.length,0);
  await cache.enqueue(operation());
  cache.bind({...a,sessionId:randomUUID()});
  assert.equal((await cache.restore()).pending.length,0);
  cache.bind(a);
  assert.equal((await cache.restore()).pending.length,1);
  assert.throws(()=>cache.enqueue({path:'/savings/request',body:{request_id:randomUUID()}}),/联网/);
  cache.detach(); await assert.rejects(cache.restore(),/联网/);
  // A late cache read must never surface the previous family's data.
  let release!: (value:unknown)=>void;
  const delayed=familyOffline({read:()=>new Promise(resolve=>{release=resolve;}),write:async()=>{}});
  delayed.bind(a); const reading=delayed.restore();
  await Promise.resolve(); delayed.bind(b);
  release({identity:a,state:{secret:'家庭一'},pending:[]});
  await assert.rejects(reading,/身份/);
});

test("同源两个标签页同时写入和重放，不覆盖队列或重复提交", async () => {
  const data = new Map<string, unknown>(), locks = new Map<string, Promise<unknown>>();
  const lock: CacheLock = (name, work) => {
    const next = (locks.get(name) || Promise.resolve()).then(work);
    locks.set(name, next.catch(() => {})); return next;
  };
  const store = {read:async(k:string)=>structuredClone(data.get(k)),write:async(k:string,v:unknown)=>{data.set(k,structuredClone(v));}};
  const first=familyOffline(store,lock), second=familyOffline(store,lock);
  const identity: OfflineIdentity={familyId:1,sessionId:randomUUID(),role:"child",parentId:null};
  first.bind(identity);second.bind(identity);
  const op=()=>({path:`/tasks/${randomUUID()}/complete`,body:{request_id:randomUUID()}});
  await Promise.all([first.enqueue(op()),second.enqueue(op()),first.saveState({...identity})]);
  assert.equal((await first.restore()).pending.length,2);
  const sent:string[]=[];
  const send=async(request:any)=>{sent.push(request.body.request_id);};
  await Promise.all([first.replay(async()=>identity,send),second.replay(async()=>identity,send)]);
  assert.equal(sent.length,2);assert.equal(new Set(sent).size,2);
  assert.equal((await second.restore()).pending.length,0);
  const pending=op();await first.enqueue(pending);await second.archivePending();
  assert.equal((await first.restore()).pending.length,0);
  const archives=[...data.entries()].filter(([k])=>k.includes(':discarded:'));
  assert.equal(archives.length,1);assert.deepEqual((archives[0][1] as any).pending,[pending]);
});
