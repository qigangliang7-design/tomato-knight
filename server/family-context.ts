import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { FastifyRequest } from "fastify";
import type { Database, Queryable } from "./db.js";
import { assertIdentityHeaders, familyAuth, type FamilyActor } from "./family-auth.js";
import { notifyFamilyChanged } from "./family-events.js";

export const familyFail = (message: string, statusCode = 400): never => {
  throw Object.assign(new Error(message), { statusCode });
};

// SQL contains an explicit $family marker at every ownership boundary. Bind it
// as a parameter from the verified session, never from query/body input.
export function familyQuery(q: Queryable, familyId: number): Queryable {
  return { query(sql, values = []) {
    if (!sql.includes("$family")) throw new Error("Missing family scope in business query");
    return q.query(sql.replaceAll("$family", `$${values.length + 1}`), [...values, familyId]);
  } };
}

export function familyContext(db: Database) {
  const auth = familyAuth(db);
  async function locked<T>(req: FastifyRequest, parent: boolean, fn: (q: Queryable, actor: FamilyActor) => Promise<T>) {
    const actor = await auth.authenticate(req, parent);
    // Offline replay must still belong to the session that queued it, even if
    // another tab changed the browser cookie between checking and submitting.
    assertIdentityHeaders(req, actor, "登录身份已变化，暂存操作未提交，请重新登录原账号处理");
    return db.transaction(async (raw) => {
      const family = (await raw.query("SELECT status FROM families WHERE id=$1 FOR UPDATE", [actor.family_id])).rows[0];
      if (!family || family.status !== "active") familyFail("家庭试用已暂停，请联系管理员", 403);
      // Check again after waiting for the lock, including concurrent logout/reset.
      const session = (await raw.query(
        `SELECT s.id, COALESCE(p.must_change_password,false) AS must_change_password
         FROM sessions s LEFT JOIN parents p ON p.id=s.parent_id AND p.family_id=s.family_id
         WHERE s.id=$1 AND s.family_id=$2 AND NOT s.revoked AND s.expires_at>clock_timestamp()`,
        [actor.id, actor.family_id],
      )).rows[0];
      if (!session) familyFail("登录已过期，请重新登录或配对", 401);
      if (actor.role === "parent" && session.must_change_password)
        familyFail("请先完成首次登录设置（修改初始密码并填写孩子昵称）", 403);
      return fn(familyQuery(raw, actor.family_id), actor);
    });
  }
  async function mutate(req: FastifyRequest, parent: boolean, fn: (q: Queryable, actor: FamilyActor) => Promise<any>) {
    const requestId = z.string().uuid().parse((req.body as any)?.request_id);
    const fingerprint = createHash("sha256").update(JSON.stringify({ method: req.method, url: req.url, body: req.body })).digest("hex");
    let changedFamilyId: number | null = null;
    const result = await locked(req, parent, async (q, actor) => {
      const prev = (await q.query("SELECT * FROM operations WHERE family_id=$family AND request_id=$1", [requestId])).rows[0];
      if (prev) {
        if (prev.actor_id !== actor.id || prev.request_hash !== fingerprint) familyFail("重复请求内容不一致", 409);
        return prev.result;
      }
      const res = await fn(q, actor) ?? { ok: true };
      await q.query("UPDATE families SET revision=revision+1 WHERE id=$family");
      await q.query("INSERT INTO operations(family_id,request_id,actor_id,request_hash,result) VALUES($family,$1,$2,$3,$4)", [requestId, actor.id, fingerprint, JSON.stringify(res)]);
      changedFamilyId = actor.family_id;
      return res;
    });
    if (changedFamilyId !== null) notifyFamilyChanged(changedFamilyId);
    return result;
  }
  async function audit(q: Queryable, actor: FamilyActor, action: string, id: string, details: any) {
    await q.query("INSERT INTO audit_logs(family_id,id,actor_id,action,entity_id,details,actor_name) VALUES($family,$1,$2,$3,$4,$5,$6)",
      [randomUUID(), actor.id, action, id, JSON.stringify(details), actor.actor_name]);
  }
  return { read: locked, mutate, audit };
}
