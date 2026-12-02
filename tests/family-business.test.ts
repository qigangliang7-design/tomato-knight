import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import Fastify from "fastify";
import cookie from "@fastify/cookie";
import { PGlite } from "@electric-sql/pglite";
import { z } from "zod";
import type { Database } from "../server/db.js";
import { familyAuth } from "../server/family-auth.js";
import { registerFamilyBusiness } from "../server/family-business.js";

test("两家庭任务、积分、礼品隔离，余额验证和幂等保持正确", async () => {
  const p = new PGlite();
  const db: Database = { query: (s, v) => p.query(s, v), transaction: fn => p.transaction(fn), close: () => p.close() };
  const app = Fastify();
  try {
    await p.exec(await readFile(new URL("../server/schema.sql", import.meta.url), "utf8"));
    for (const migration of ["001_pairing_no_expiry", "002_parents_bonus", "003_savings", "004_multi_family", "010_reward_icon"])
      await p.exec(await readFile(new URL(`../server/migrations/${migration}.sql`, import.meta.url), "utf8"));
    await p.exec("INSERT INTO families(nickname) VALUES('朋友家'); UPDATE families SET daily_cap=2;");
    await app.register(cookie);
    app.setErrorHandler((e: any, _req, reply) => reply.code(e instanceof z.ZodError ? 400 : e.statusCode || 500).send({ error: e.message }));
    registerFamilyBusiness(app, db);
    const auth = familyAuth(db);
    const parents: string[] = [], children: string[] = [];
    for (const family of [1, 2]) {
      const parent = (await p.query<{ id: number }>("INSERT INTO parents(family_id,family_role,username,password_hash) VALUES($1,'owner',$2,'unused') RETURNING id", [family, `parent-${family}`])).rows[0].id;
      parents.push("growth_session=" + await db.transaction(q => auth.createSession(q, family, "parent", "家长", parent)));
      children.push("growth_session=" + await db.transaction(q => auth.createSession(q, family, "child", "iPad", null)));
    }
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    const taskInput = { title: "数学作业", category: "学习", estimated_seconds: 900, scheduled_date: today, points: 2 };
    const post = (url: string, body: any = {}, session = parents[0]) => app.inject({ method: "POST", url: "/api" + url, headers: { cookie: session }, payload: { request_id: randomUUID(), ...body } });
    const good = async (url: string, body: any = {}, session = parents[0]) => {
      const r = await post(url, body, session);
      assert.equal(r.statusCode, 200, `${url}: ${r.body}`);
      return r.json();
    };
    const state = async (session = parents[0]) => {
      const r = await app.inject({ method: "GET", url: "/api/business-state?family_id=999", headers: { cookie: session } });
      assert.equal(r.statusCode, 200, r.body);
      return r.json();
    };
    const tasks: string[] = [], rewards: string[] = [];
    for (let i = 0; i < 2; i++) {
      tasks.push((await good("/tasks", { ...taskInput, title: `家庭${i + 1}任务`, family_id: 999 }, parents[i])).id);
      rewards.push((await good("/rewards", { title: `家庭${i + 1}礼品`, cost: 15 }, parents[i])).id);
      const s = await state(parents[i]);
      assert.deepEqual(s.tasks.map((t: any) => t.id), [tasks[i]]);
      assert.deepEqual(s.rewards.map((r: any) => r.id), [rewards[i]]);
      assert.equal(s.family.id, i + 1);
      const denied = await post(`/rewards/${rewards[i]}/request`, {}, children[i]);
      assert.equal(denied.statusCode, 409);
      assert.match(denied.json().error, /积分还不够/);
      assert.equal((await state(parents[i])).redemptions.length, 0);
    }
    assert.equal((await post("/tasks", taskInput, children[0])).statusCode, 403);
    // Reject a queued request after a cookie/account switch, even if its action
    // has no entity ID (such as a bonus). No write may occur before this check.
    const ownSession = (await p.query<{id:string}>("SELECT id FROM sessions WHERE family_id=1 AND role='parent'")).rows[0].id;
    for (const headers of [
      {"x-growth-family":"1", "x-growth-session":ownSession},
      {"x-growth-family":"2", "x-growth-session":ownSession},
      {"x-growth-family":"2"},
    ]) {
      const denied = await app.inject({method:"POST",url:"/api/bonus",headers:{cookie:parents[1],...headers},payload:{request_id:randomUUID(),amount:100,reason:"错误身份的离线操作"}});
      assert.equal(denied.statusCode,409,denied.body);
    }
    assert.equal((await state(parents[1])).family.balance,0);
    // Separate families may reuse the same request UUID without sharing results.
    const shared = randomUUID();
    const bonusBody = { request_id: shared, amount: 20, reason: "额外鼓励" };
    for (const parent of parents) await good("/bonus", bonusBody, parent);
    await good("/bonus", bonusBody);
    assert.equal((await state()).family.balance, 20);
    assert.equal((await post("/bonus", { ...bonusBody, amount: 21 })).statusCode, 409);
    for (let i = 0; i < 2; i++) {
      const result = await good(`/tasks/${tasks[i]}/complete`, { version: 1 }, children[i]);
      assert.equal(result.awarded, 2);
      await good(`/tasks/${tasks[i]}/complete`, { version: 1 }, children[i]);
      assert.equal((await state(parents[i])).family.balance, 22);
    }
    const application = (await good(`/rewards/${rewards[1]}/request`, {}, children[1])).id;
    const before = await state(parents[1]);
    const bonusId = before.ledger.find((l: any) => l.kind === "bonus").source_id;
    const foreign = [
      [`/tasks/${tasks[1]}/edit`, { ...taskInput, version: 2 }],
      [`/tasks/${tasks[1]}/cancel`, { version: 2 }],
      [`/tasks/${tasks[1]}/complete`, { version: 2 }],
      [`/tasks/${tasks[1]}/undo`, { reason: "误操作" }],
      [`/rewards/${rewards[1]}/edit`, { title: "恶意修改", cost: 1, version: 1 }],
      [`/rewards/${rewards[1]}/request`, {}],
      [`/redemptions/${application}/confirm`, {}],
      [`/redemptions/${application}/reject`, {}],
      [`/redemptions/${application}/refund`, { reason: "跨家庭退款" }],
      [`/bonus/${bonusId}/revoke`, { reason: "跨家庭撤销" }],
    ] as const;
    for (const [url, body] of foreign) {
      const r = await post(url, body);
      assert.ok([404, 409].includes(r.statusCode), `${url}: ${r.statusCode} ${r.body}`);
    }
    assert.deepEqual(await state(parents[1]), before);
    for (const key of ["ledger", "audit", "redemptions", "tasks", "rewards"])
      assert.ok((await state())[key].every((row: any) => row.family_id === 1), key);
    assert.equal((await state(children[0])).audit, undefined);
    // Copy and daily caps are per-family, and corrections keep their audit trail.
    assert.equal((await good("/tasks/copy", { from: today, to: "2099-01-01" })).count, 1);
    const extra = (await good("/tasks", taskInput)).id;
    assert.equal((await good(`/tasks/${extra}/complete`, { version: 1 }, children[0])).awarded, 0);
    await good(`/tasks/${tasks[0]}/undo`, { reason: "确认点错了" });
    assert.equal((await state()).family.balance, 20);
    await good(`/tasks/${tasks[0]}/complete`, { version: 3 }, children[0]);
    assert.equal((await state()).family.balance, 22);
    const editable = (await good("/tasks", taskInput)).id;
    await good(`/tasks/${editable}/edit`, { ...taskInput, title: "改好任务", version: 1 });
    await good(`/tasks/${editable}/cancel`, { version: 2 });
    assert.ok(!(await state()).tasks.some((t: any) => t.id === editable));
    // Two requests can coexist, but confirmation always checks current balance.
    const first = (await good(`/rewards/${rewards[0]}/request`, {}, children[0])).id;
    assert.equal((await good(`/rewards/${rewards[0]}/request`, {}, children[0])).id, first);
    const secondReward = (await good("/rewards", { title: "第二个礼物", cost: 10 })).id;
    const second = (await good(`/rewards/${secondReward}/request`, {}, children[0])).id;
    assert.equal((await post(`/redemptions/${first}/confirm`, {}, children[0])).statusCode, 403);
    const attempts = await Promise.all([post(`/redemptions/${first}/confirm`), post(`/redemptions/${first}/confirm`)]);
    assert.deepEqual(attempts.map(r => r.statusCode).sort(), [200, 409]);
    assert.equal((await state()).family.balance, 7);
    assert.equal((await post(`/redemptions/${second}/confirm`)).statusCode, 409);
    const ownBonus = (await state()).ledger.find((l: any) => l.kind === "bonus").source_id;
    assert.equal((await post(`/bonus/${ownBonus}/revoke`, { reason: "余额不足" })).statusCode, 409);
    await good(`/redemptions/${first}/refund`, { reason: "本次取消" });
    assert.equal((await post(`/redemptions/${first}/refund`, { reason: "重复退回" })).statusCode, 409);
    await good(`/rewards/${secondReward}/edit`, { title: "调整奖励", cost: 11, version: 1 });
    assert.equal((await post(`/redemptions/${second}/confirm`)).statusCode, 409);
    await good(`/redemptions/${second}/reject`);
    await good(`/bonus/${ownBonus}/revoke`, { reason: "更正奖励" });
    assert.equal((await state()).family.balance, 2);
    assert.equal((await post(`/bonus/${ownBonus}/revoke`, { reason: "重复撤销" })).statusCode, 409);
    await good("/settings", { nickname: "我的家庭", daily_cap: 5, family_id: 2 });
    assert.equal((await state(parents[1])).family.nickname, "朋友家");
    assert.deepEqual(await state(parents[1]), before);
    // Unauthenticated calls cannot read or write business data.
    assert.equal((await app.inject({ method: "GET", url: "/api/business-state" })).statusCode, 401);
    assert.equal((await post("/bonus", { amount: 1, reason: "未登录" }, "")).statusCode, 401);
  } finally {
    await app.close();
    await db.close();
  }
});
