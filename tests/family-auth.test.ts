import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash, randomUUID, scryptSync } from "node:crypto";
import Fastify from "fastify";
import cookie from "@fastify/cookie";
import { PGlite } from "@electric-sql/pglite";
import type { Database } from "../server/db.js";
import { registerFamilyAuth } from "../server/family-auth.js";

test("登录身份按家庭确定，创建者权限不依赖编号，暂停即时拦截", async () => {
  const p = new PGlite();
  const db: Database = { query: (s, v) => p.query(s, v), transaction: (fn) => p.transaction(fn), close: () => p.close() };
  const app = Fastify();
  const hash = (s: string) => createHash("sha256").update(s).digest("hex");
  const password = "test-password-123";
  const encoded = "test-salt:" + scryptSync(password, "test-salt", 64).toString("hex");
  try {
    await p.exec(await readFile(new URL("../server/schema.sql", import.meta.url), "utf8"));
    await p.query("INSERT INTO parents VALUES(1,'original',$1)", [encoded]);
    await p.query("INSERT INTO sessions(id,token_hash,role,name,expires_at) VALUES($1,$2,'parent','旧登录',now()+interval '30 days')", [randomUUID(), hash("legacy-token")]);
    for (const name of ["001_pairing_no_expiry", "002_parents_bonus", "003_savings", "004_multi_family"])
      await p.exec(await readFile(new URL(`../server/migrations/${name}.sql`, import.meta.url), "utf8"));
    await p.exec("INSERT INTO families(nickname) VALUES('朋友家');");
    // IDs are deliberately different from the old fixed father/mother IDs.
    for (const [id, role, username] of [[30, "owner", "friend"], [31, "member", "friend-mom"]])
      await p.query("INSERT INTO parents(id,family_id,family_role,username,password_hash,display_name) VALUES($1,2,$2,$3,$4,$3)", [id, role, username, encoded]);
    await app.register(cookie);
    app.setErrorHandler((error: any, _req, reply) => reply.code(error.statusCode || 500).send({ error: error.message }));
    const auth = registerFamilyAuth(app, db);
    // Test-only protected endpoints exercise the same guard future routes use.
    app.get("/parent-only", async (req) => auth.authenticate(req, true));
    app.get("/owner-only", async (req) => {
      auth.requireOwner(await auth.authenticate(req));
      return { ok: true };
    });
    const get = (url: string, token = "") => app.inject({ method: "GET", url, headers: { cookie: token } });
    const login = (username: string, overrides = {}) => app.inject({ method: "POST", url: "/api/login", payload: { username, password, ...overrides } });
    const cookieOf = (r: any) => `growth_session=${r.cookies[0].value}`;
    assert.equal((await get("/api/session")).statusCode, 401);
    assert.equal((await login("friend", { password: "wrong" })).statusCode, 401);
    const legacy = await get("/api/session", "growth_session=legacy-token");
    assert.equal(legacy.json().familyId, 1);
    assert.equal(legacy.json().familyRole, "owner");
    const logged = await login("friend", { family_id: 1, familyRole: "member" });
    assert.equal(logged.statusCode, 200, logged.body);
    const owner = cookieOf(logged);
    assert.equal((await login("friend-mom")).statusCode, 401);
    const member = cookieOf(await login("friend"));
    const context = (await get("/api/session?familyId=1", owner)).json();
    assert.equal(context.familyId, 2);
    assert.equal(context.parentId, 30);
    assert.equal(context.familyRole, "owner");
    assert.equal((await get("/owner-only", owner)).statusCode, 200);
    assert.equal((await get("/owner-only", member)).statusCode, 200);
    assert.equal((await get("/parent-only", member)).statusCode, 200);
    const childToken = await db.transaction(q => auth.createSession(q, 2, "child", "朋友 iPad", null));
    const child = `growth_session=${childToken}`;
    assert.equal((await get("/api/session", child)).json().familyId, 2);
    assert.equal((await get("/parent-only", child)).statusCode, 403);
    assert.equal((await get("/owner-only", child)).statusCode, 403);
    await assert.rejects(db.transaction(q => auth.createSession(q, 1, "parent", "冒用", 30)), { statusCode: 403 });
    const count = (await p.query("SELECT count(*) FROM sessions")).rows[0];
    await p.exec("UPDATE families SET status='suspended' WHERE id=2");
    assert.equal((await login("friend")).statusCode, 403);
    assert.deepEqual((await p.query("SELECT count(*) FROM sessions")).rows[0], count);
    for (const session of [owner, member, child]) assert.equal((await get("/api/session", session)).statusCode, 403);
    assert.equal((await get("/api/session", "growth_session=legacy-token")).statusCode, 200);
    const logout = await app.inject({ method: "POST", url: "/api/logout", headers: { cookie: member }, payload: {} });
    assert.equal(logout.statusCode, 200);
    await p.exec("UPDATE families SET status='active' WHERE id=2");
    assert.equal((await get("/api/session", member)).statusCode, 401);
    assert.equal((await get("/api/session", owner)).statusCode, 200);
    await p.query("UPDATE sessions SET expires_at=now()-interval '1 second' WHERE token_hash=$1", [hash(childToken)]);
    assert.equal((await get("/api/session", child)).statusCode, 401);
  } finally {
    await app.close();
    await db.close();
  }
});
