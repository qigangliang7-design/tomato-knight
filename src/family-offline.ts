// Staged cache/queue controller. Bind only after a successful /api/session or
// /api/state response; legacy unscoped cache is deliberately never imported.
import { readCache, writeCache } from "./storage";

export type OfflineIdentity = {
  familyId: number; sessionId: string; role: "parent" | "child"; parentId: number | null;
};
export type OfflineOperation = { path: string; body: Record<string, unknown> };
type Bundle = { identity: OfflineIdentity; state?: unknown; pending: OfflineOperation[] };
export type CacheLock = <T>(name: string, work: () => Promise<T>) => Promise<T>;
export const browserLock: CacheLock = (name, work) => {
  if (typeof navigator === "undefined") return work(); // Non-browser unit tests.
  if (!navigator.locks) throw new Error("浏览器暂不支持安全的离线同步，请更新浏览器后重试");
  return navigator.locks.request(name, work);
};
export type CacheStore = { read(key: string): Promise<unknown>; write(key: string, value: unknown): Promise<void> };
const storage: CacheStore = { read: readCache, write: writeCache };
const key = (identity: OfflineIdentity) => {
  if (!Number.isSafeInteger(identity.familyId) || identity.familyId < 1 ||
      !/^[a-f0-9-]{36}$/i.test(identity.sessionId) ||
      !["parent", "child"].includes(identity.role) ||
      (identity.role === "child" ? identity.parentId !== null : !Number.isSafeInteger(identity.parentId) || identity.parentId! < 1))
    throw new Error("登录身份不完整，请联网重新登录");
  return `family-cache-v2:${identity.familyId}:${identity.sessionId}:${identity.role}:${identity.parentId ?? "child"}`;
};
const same = (a: OfflineIdentity, b: OfflineIdentity) => key(a) === key(b);
const changed = () => new Error("登录身份已变化，已停止读取或提交旧操作");

export function familyOffline(store: CacheStore = storage, lock: CacheLock = browserLock) {
  let current: OfflineIdentity | undefined, generation = 0, running = false;
  let serial: Promise<unknown> = Promise.resolve();
  function bind(identity: OfflineIdentity) {
    key(identity);
    current = structuredClone(identity);
    generation++;
  }
  function detach() { current = undefined; generation++; }
  function capture() {
    if (!current) throw new Error("请先联网确认登录身份");
    const identity = structuredClone(current), epoch = generation;
    return { identity, check() { if (epoch !== generation) throw changed(); } };
  }
  async function load(identity: OfflineIdentity): Promise<Bundle> {
    const cached = await store.read(key(identity)) as Bundle | undefined;
    if (!cached) return { identity, pending: [] };
    if (!cached.identity || !same(cached.identity, identity) || !Array.isArray(cached.pending)) throw changed();
    return structuredClone(cached);
  }
  // Serialize read-modify-write so a state refresh cannot overwrite the queue.
  function change(action: (bundle: Bundle) => void) {
    const scope = capture();
    const work = serial.then(() => lock(key(scope.identity), async () => {
      scope.check();
      const bundle = await load(scope.identity); scope.check();
      action(bundle);
      await store.write(key(scope.identity), bundle); scope.check();
    }));
    serial = work.catch(() => {});
    return work;
  }
  async function restore() {
    const scope = capture(); await serial;
    const bundle = await load(scope.identity); scope.check();
    return bundle;
  }
  function saveState(state: unknown) {
    const s = state as any, scope = capture();
    if (!s || !same(scope.identity, {familyId:s.familyId,sessionId:s.sessionId,role:s.role,parentId:s.parentId ?? null})) throw changed();
    const value = structuredClone(state);
    return change(bundle => { bundle.state = value; });
  }
  function enqueue(operation: OfflineOperation) {
    // Only existing offline timer actions and task completion are queueable.
    if (!/^\/tasks\/[a-f0-9-]{36}\/complete$/i.test(operation.path) &&
        !/^\/focus(?:\/[a-f0-9-]{36})?$/i.test(operation.path))
      throw new Error("这个操作需要联网完成");
    if (typeof operation.body.request_id !== "string" || !/^[a-f0-9-]{36}$/i.test(operation.body.request_id))
      throw new Error("暂存操作缺少请求编号");
    const value = structuredClone(operation);
    return change(bundle => { bundle.pending.push(value); });
  }
  async function replay(verify: () => Promise<OfflineIdentity>, send: (op: OfflineOperation, headers: Record<string,string>) => Promise<void>) {
    if (running) return;
    const scope = capture(); running = true;
    try { await lock(key(scope.identity) + ":replay", async () => {
      while (true) {
        scope.check();
        const bundle = await restore(); scope.check();
        const operation = bundle.pending[0]; if (!operation) return;
        const actual = await verify(); scope.check();
        if (!same(scope.identity, actual)) throw changed();
        await send(operation, {"X-Growth-Family":String(scope.identity.familyId),"X-Growth-Session":scope.identity.sessionId});
        scope.check();
        await change(b => {
          if (b.pending[0]?.body.request_id !== operation.body.request_id) throw changed();
          b.pending.shift();
        });
      }
    });
    } finally { running = false; }
  }
  // Failed or interrupted submissions remain in their original session's queue.
  // Integration must clear rendered state immediately on detach/bind and must
  // not auto-replay preserved data after a new login creates a different session.
  async function archivePending() {
    const scope = capture();
    await serial;
    await lock(key(scope.identity) + ":replay", () => lock(key(scope.identity), async () => {
      scope.check(); const bundle = await load(scope.identity); scope.check();
      await store.write(key(scope.identity) + ":discarded:" + Date.now(), structuredClone(bundle));
      scope.check(); bundle.pending = [];
      await store.write(key(scope.identity), bundle); scope.check();
    }));
  }
  return { bind, detach, restore, saveState, enqueue, replay, archivePending };
}
