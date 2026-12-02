// Staged multi-family authentication. Wire into app.ts once all business routes
// are scoped; never expose multi-family login alongside the legacy routes.
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Database, Queryable } from "./db.js";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const deriveKey = promisify(scrypt);
const fail = (message: string, statusCode: number): never => {
  throw Object.assign(new Error(message), { statusCode });
};
export type FamilyActor = {
  id: string;
  family_id: number;
  role: "parent" | "child";
  parent_id: number | null;
  family_role: "owner" | "member" | null;
  actor_name: string;
  must_change_password?: boolean;
};

export function assertIdentityHeaders(
  req: FastifyRequest,
  actor: FamilyActor,
  message = "登录身份已变化，请刷新页面或重新登录后再试",
) {
  const expectedFamily = req.headers?.["x-growth-family"];
  const expectedSession = req.headers?.["x-growth-session"];
  if (expectedFamily !== undefined || expectedSession !== undefined) {
    if (expectedFamily !== String(actor.family_id) || expectedSession !== actor.id)
      fail(message, 409);
  }
}

export function familyAuth(db: Database, production = false) {
  async function authenticate(
    req: FastifyRequest,
    parent = false,
    options: { allowOnboarding?: boolean } = {},
  ): Promise<FamilyActor> {
    const token = req.cookies.growth_session;
    if (!token) return fail("请先登录或配对设备", 401);
    const { rows } = await db.query(
      `SELECT s.id,s.family_id,s.role,s.parent_id,p.family_role,
        CASE WHEN s.role='parent' THEN '家长' ELSE s.name END AS actor_name,
        COALESCE(p.must_change_password,false) AS must_change_password,f.status
       FROM sessions s JOIN families f ON f.id=s.family_id
       LEFT JOIN parents p ON p.id=s.parent_id AND p.family_id=s.family_id
       WHERE s.token_hash=$1 AND NOT s.revoked AND s.expires_at>now()
         AND (s.role='child' OR p.family_role='owner')`, [hash(token)],
    );
    const actor = rows[0];
    if (!actor) fail("登录已过期，请重新登录或配对", 401);
    if (actor.status !== "active") fail("家庭试用已暂停，请联系管理员", 403);
    if (parent && actor.role !== "parent") fail("此操作需要家长权限", 403);
    if (actor.role === "parent" && actor.must_change_password && !options.allowOnboarding)
      fail("请先完成首次登录设置（修改初始密码并填写孩子昵称）", 403);
    const { status: _, ...result } = actor;
    return result as FamilyActor;
  }

  function requireOwner(actor: FamilyActor) {
    if (actor.role !== "parent" || actor.family_role !== "owner")
      fail("请由创建家庭的家长管理成员", 403);
  }

  // Caller supplies a server-resolved family, never a client-requested family ID.
  // Keeping this inside a transaction lets pairing consume its code atomically.
  async function createSession(q: Queryable, familyId: number, role: "parent" | "child", name: string, parentId: number | null) {
    const family = (await q.query("SELECT status FROM families WHERE id=$1 FOR UPDATE", [familyId])).rows[0];
    if (!family || family.status !== "active") fail("家庭试用已暂停，请联系管理员", 403);
    if (role === "parent") {
      const parent = (await q.query("SELECT id FROM parents WHERE id=$1 AND family_id=$2 AND family_role='owner'", [parentId, familyId])).rows[0];
      if (!parent) fail("账号不属于该家庭", 403);
    } else if (parentId !== null) fail("儿童设备不能关联家长身份", 403);
    const token = randomBytes(32).toString("hex");
    await q.query(
      "INSERT INTO sessions(id,family_id,token_hash,role,name,parent_id,expires_at) VALUES($1,$2,$3,$4,$5,$6,now()+interval '30 days')",
      [randomUUID(), familyId, hash(token), role, name, parentId],
    );
    return token;
  }

  function setCookie(reply: FastifyReply, token: string) {
    reply.setCookie("growth_session", token, {
      httpOnly: true, secure: production, sameSite: "strict", path: "/", maxAge: 30 * 86400,
    });
  }

  async function login(req: FastifyRequest, reply: FastifyReply) {
    const input = z.object({ username: z.string().max(40), password: z.string().max(128) }).parse(req.body);
    const parent = (await db.query("SELECT * FROM parents WHERE username=$1 AND family_role='owner'", [input.username])).rows[0];
    const [salt, stored] = parent?.password_hash.split(":") || ["invalid", "00".repeat(64)];
    const key = await deriveKey(input.password, salt, 64) as Buffer;
    const expected = Buffer.from(stored || "", "hex");
    if (expected.length !== key.length || !timingSafeEqual(key, expected) || !parent)
      fail("账号或密码不正确", 401);
    const token = await db.transaction(async (q) => {
      // Recheck credentials after taking the family lock so a concurrent reset
      // cannot create a fresh session using the previous password.
      await q.query("SELECT id FROM families WHERE id=$1 FOR UPDATE", [parent.family_id]);
      const current = (await q.query("SELECT * FROM parents WHERE id=$1 AND family_id=$2", [parent.id, parent.family_id])).rows[0];
      if (!current || current.password_hash !== parent.password_hash) fail("账号或密码不正确", 401);
      return createSession(q, current.family_id, "parent", current.display_name, current.id);
    });
    setCookie(reply, token);
    return { role: "parent", familyId: parent.family_id };
  }

  // Logout remains available when a family is suspended.
  async function logout(req: FastifyRequest, reply: FastifyReply) {
    const token = req.cookies.growth_session;
    if (token) await db.query("UPDATE sessions SET revoked=true WHERE token_hash=$1", [hash(token)]);
    reply.clearCookie("growth_session", { path: "/" });
    return { ok: true };
  }

  // Child device exit verification: requires the family owner parent's password.
  async function childVerifyExit(req: FastifyRequest, reply: FastifyReply) {
    const token = req.cookies.growth_session;
    if (!token) return fail("请先配对设备", 401);
    const input = z.object({ password: z.string().min(1).max(128) }).parse(req.body);
    const session = (
      await db.query(
        "SELECT id, family_id, role FROM sessions WHERE token_hash=$1 AND NOT revoked AND expires_at>now()",
        [hash(token)],
      )
    ).rows[0];
    if (!session || session.role !== "child")
      fail("当前不是儿童设备登录状态", 401);
    const parent = (
      await db.query(
        "SELECT password_hash FROM parents WHERE family_id=$1 AND family_role='owner' AND disabled_at IS NULL",
        [session.family_id],
      )
    ).rows[0];
    const [salt, stored] = parent?.password_hash.split(":") || ["invalid", "00".repeat(64)];
    const key = (await deriveKey(input.password, salt, 64)) as Buffer;
    const expected = Buffer.from(stored || "", "hex");
    if (!parent || expected.length !== key.length || !timingSafeEqual(key, expected))
      fail("密码不对哦，请找爸爸妈妈来帮忙输入家长密码", 401);
    await db.query("UPDATE sessions SET revoked=true WHERE id=$1", [session.id]);
    reply.clearCookie("growth_session", { path: "/" });
    return { ok: true };
  }

  async function completeOnboarding(req: FastifyRequest) {
    const actor = await authenticate(req, true, { allowOnboarding: true });
    assertIdentityHeaders(req, actor, "登录身份已变化，请刷新页面或重新登录后再完成首次设置");
    if (!actor.must_change_password)
      fail("该账号已完成首次设置，无法重复使用此接口修改密码", 409);
    const b = z
      .object({
        nickname: z.string().trim().min(1).max(30),
        password: z.string().min(8).max(128),
      })
      .strict()
      .parse(req.body);
    const salt = randomBytes(16).toString("hex");
    const nextKey = (await deriveKey(b.password, salt, 64)) as Buffer;
    await db.transaction(async (q) => {
      const family = (
        await q.query("SELECT status FROM families WHERE id=$1 FOR UPDATE", [actor.family_id])
      ).rows[0];
      if (!family || family.status !== "active") fail("家庭试用已暂停，请联系管理员", 403);
      // Recheck session after taking the family lock so concurrent logout/reset cannot be bypassed.
      const session = (
        await q.query(
          "SELECT id FROM sessions WHERE id=$1 AND family_id=$2 AND parent_id=$3 AND role='parent' AND NOT revoked AND expires_at>clock_timestamp()",
          [actor.id, actor.family_id, actor.parent_id],
        )
      ).rows[0];
      if (!session) fail("登录已过期，请重新登录或配对", 401);
      const parent = (
        await q.query(
          "SELECT id, password_hash, must_change_password FROM parents WHERE id=$1 AND family_id=$2 AND family_role='owner' AND disabled_at IS NULL FOR UPDATE",
          [actor.parent_id, actor.family_id],
        )
      ).rows[0];
      if (!parent) fail("家长账号不存在或已停用", 404);
      if (!parent.must_change_password)
        fail("该账号已完成首次设置，无法重复使用此接口修改密码", 409);
      const [oldSalt, oldStored] = String(parent.password_hash || "").split(":");
      if (oldSalt && oldStored) {
        const sameKey = (await deriveKey(b.password, oldSalt, 64)) as Buffer;
        const expected = Buffer.from(oldStored, "hex");
        if (sameKey.length === expected.length && timingSafeEqual(sameKey, expected))
          fail("新密码不能与初始密码相同，请重新设置", 400);
      }
      await q.query(
        "UPDATE families SET nickname=$2, revision=revision+1 WHERE id=$1",
        [actor.family_id, b.nickname],
      );
      await q.query(
        "UPDATE parents SET password_hash=$2, must_change_password=false WHERE id=$1",
        [parent.id, salt + ":" + nextKey.toString("hex")],
      );
      await q.query(
        "UPDATE sessions SET revoked=true WHERE family_id=$1 AND parent_id=$2 AND id<>$3",
        [actor.family_id, parent.id, actor.id],
      );
      await q.query(
        "INSERT INTO audit_logs(family_id,id,actor_name,action,entity_id,details) VALUES($1,$2,$3,$4,$5,$6)",
        [actor.family_id, randomUUID(), actor.actor_name, "完成首次登录设置", String(parent.id), JSON.stringify({ nickname: b.nickname })],
      );
    });
    return { ok: true, nickname: b.nickname };
  }

  return { authenticate, requireOwner, createSession, setCookie, login, logout, childVerifyExit, completeOnboarding };
}

// The host registers cookies, error handling and the existing Origin/client-header
// checks before these routes. This module does not enable invitation registration.
export function registerFamilyAuth(app: FastifyInstance, db: Database, production = false) {
  const auth = familyAuth(db, production);
  app.post("/api/login", { config: { rateLimit: { max: 8, timeWindow: "1 minute" } } }, auth.login);
  app.post("/api/logout", auth.logout);
  app.post("/api/child/verify-exit", { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } }, auth.childVerifyExit);
  app.post("/api/parent/complete-onboarding", { config: { rateLimit: { max: 8, timeWindow: "1 minute" } } }, auth.completeOnboarding);
  app.get("/api/session", async (req) => {
    const actor = await auth.authenticate(req, false, { allowOnboarding: true });
    return { role: actor.role, familyId: actor.family_id, sessionId: actor.id, parentId: actor.parent_id,
      familyRole: actor.family_role, name: actor.actor_name, mustChangePassword: Boolean(actor.must_change_password) };
  });
  return auth;
}
