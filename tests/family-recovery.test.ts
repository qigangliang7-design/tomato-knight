import {test} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {familyRecovery} from "../src/family-recovery.js";
import type {OfflineIdentity} from "../src/family-offline.js";
test('历史暂存只供本家庭家长核对，处理后保留副本且不重放',async()=>{
  const parent:OfflineIdentity={familyId:1,sessionId:randomUUID(),role:'parent',parentId:1};
  const child:OfflineIdentity={familyId:1,sessionId:randomUUID(),role:'child',parentId:null};
  const other:OfflineIdentity={familyId:2,sessionId:randomUUID(),role:'parent',parentId:3};
  const key=(i:OfflineIdentity)=>`family-cache-v2:${i.familyId}:${i.sessionId}:${i.role}:${i.parentId ?? 'child'}`;
  const op={path:`/tasks/${randomUUID()}/complete`,body:{request_id:randomUUID(),version:1}};
  const data=new Map<string,any>([
    [key(child),{identity:child,pending:[op]}],
    [key(parent),{identity:parent,pending:[op]}],
    [key(parent)+':discarded:123',{identity:parent,pending:[op]}],
    [key(other),{identity:other,pending:[op]}],
    ['pending',[op]],
  ]);
  const store={read:async(k:string)=>structuredClone(data.get(k)),write:async(k:string,v:unknown)=>{data.set(k,structuredClone(v));},keys:async()=>[...data.keys()]};
  let current=parent;
  const service=familyRecovery(async()=>current,store);
  const items=await service.list();
  assert.equal(items.length,2);assert.ok(items.every(i=>i.key.startsWith('family-cache-v2:1:')));
  assert.ok(!items.some(i=>i.key===key(parent)));
  await assert.rejects(service.resolve(key(other)),/不属于/);
  await assert.rejects(service.resolve(key(parent)),/不可处理/);
  await service.resolve(key(child));
  assert.deepEqual(data.get(key(child)).pending,[]);
  assert.deepEqual(data.get(key(child)).resolvedPending,[op]);
  const stamp=data.get(key(child)).reviewedAt;
  await service.resolve(key(child));assert.equal(data.get(key(child)).reviewedAt,stamp);
  assert.deepEqual((await service.list()).find(i=>i.key===key(child))?.operations,[op]);
  assert.deepEqual(data.get(key(other)).pending,[op]);
  current=child;await assert.rejects(service.list(),/家长/);
  await assert.rejects(service.resolve(key(child)),/家长/);
  let checks=0;
  const switched=familyRecovery(async()=>++checks===1?parent:other,store);
  await assert.rejects(switched.list(),/身份已变化/);
  checks=0;
  await assert.rejects(switched.resolve(key(parent)+':discarded:123'),/身份已变化/);
  assert.equal(data.get(key(parent)+':discarded:123').reviewedAt,undefined);
});
