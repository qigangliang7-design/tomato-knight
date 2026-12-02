import { readCache, writeCache, listCacheKeys } from "./storage";
import { browserLock, type CacheLock, type OfflineIdentity, type OfflineOperation } from "./family-offline";
type Saved = {identity: OfflineIdentity; pending: OfflineOperation[]; resolvedPending?: OfflineOperation[]; reviewedAt?: string};
type Store = {read(key:string):Promise<unknown>;write(key:string,value:unknown):Promise<void>;keys():Promise<string[]>};
export type RecoveryItem = {key:string; operations:OfflineOperation[]; reviewedAt?:string};
export function familyRecovery(verify:()=>Promise<OfflineIdentity>, store:Store={read:readCache,write:writeCache,keys:listCacheKeys}, lock:CacheLock=browserLock) {
  async function parent() {
    const a=await verify();
    if(a.role!=="parent" || !Number.isSafeInteger(a.familyId) || a.familyId<1) throw new Error("请家长联网登录后查看");
    return a;
  }
  function allowed(key:string,b:any,a:OfflineIdentity): b is Saved {
    const i=b?.identity;
    if(!i || i.familyId!==a.familyId || !Array.isArray(b.pending)) return false;
    const base=`family-cache-v2:${i.familyId}:${i.sessionId}:${i.role}:${i.parentId ?? "child"}`;
    return (key===base && i.sessionId!==a.sessionId) || (key.startsWith(base+":discarded:") && /^\d+$/.test(key.slice((base+":discarded:").length)));
  }
  async function unchanged(a:OfflineIdentity) {
    const current=await parent();
    if(current.familyId!==a.familyId || current.sessionId!==a.sessionId) throw new Error("登录身份已变化，请重新查看");
  }
  async function list():Promise<RecoveryItem[]> {
    const a=await parent(), result:RecoveryItem[]=[];
    for(const key of await store.keys()) {
      if(!key.startsWith(`family-cache-v2:${a.familyId}:`)) continue;
      const b=await store.read(key) as Saved;
      if(!allowed(key,b,a)) continue;
      const ops=b.reviewedAt ? b.resolvedPending : b.pending;
      if(ops?.length) result.push({key,operations:structuredClone(ops),reviewedAt:b.reviewedAt});
    }
    await unchanged(a);return result;
  }
  async function resolve(key:string) {
    const a=await parent();
    if(!key.startsWith(`family-cache-v2:${a.familyId}:`)) throw new Error("记录不属于当前家庭");
    const base=key.split(":discarded:")[0];
    await lock(base+":replay",()=>lock(base,async()=>{
      const b=await store.read(key) as Saved;
      if(!allowed(key,b,a)) throw new Error("记录不可处理");
      await unchanged(a);
      if(b.reviewedAt)return;
      await store.write(key,{...b,resolvedPending:structuredClone(b.pending),pending:[],reviewedAt:new Date().toISOString()});
    }));
  }
  return {list,resolve};
}
