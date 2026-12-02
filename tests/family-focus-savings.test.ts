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
import { registerFamilyFocus } from "../server/family-focus.js";
import { registerFamilySavings } from "../server/family-savings.js";
import { registerFamilyBusiness } from "../server/family-business.js";

test("两家庭计时与储蓄隔离，复评、定期翻倍及每周额度正确", async () => {
  const p = new PGlite();
  const db: Database = { query: (s, v) => p.query(s, v), transaction: fn => p.transaction(fn), close: () => p.close() };
  const app = Fastify();
  try {
    await p.exec(await readFile(new URL("../server/schema.sql", import.meta.url), "utf8"));
    for (const migration of ["001_pairing_no_expiry", "002_parents_bonus", "003_savings", "004_multi_family", "009_multi_savings_terms", "010_reward_icon", "011_weekly_game_limit", "013_savings_settings"])
      await p.exec(await readFile(new URL(`../server/migrations/${migration}.sql`, import.meta.url), "utf8"));
    await p.exec("INSERT INTO families(nickname) VALUES('朋友家'); UPDATE families SET daily_cap=2;");
    await app.register(cookie);
    app.setErrorHandler((e: any, _req, reply) => reply.code(e instanceof z.ZodError ? 400 : e.statusCode || 500).send({ error: e.message }));
    registerFamilyBusiness(app, db);
    registerFamilyFocus(app, db);
    registerFamilySavings(app, db);
    await p.exec("INSERT INTO savings_wallet(family_id) VALUES(2)");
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
    const read = async (kind: string, session = parents[0]) => {
      const r = await app.inject({method:"GET",url:`/api/${kind}-state`,headers:{cookie:session}});
      assert.equal(r.statusCode,200,r.body); return r.json();
    };
    const tasks: string[] = [], timers: string[] = [];
    const start = new Date(Date.now()-600000).toISOString();
    for(let i=0;i<2;i++) {
      tasks.push((await good('/tasks',taskInput,parents[i])).id);
      timers.push(randomUUID());
      await good('/focus',{id:timers[i],task_id:tasks[i],kind:'focus',duration_seconds:1800,started_at:start},children[i]);
      assert.equal((await read('focus',parents[i])).focus.id,timers[i]);
      assert.equal((await read('focus',parents[i])).tasks[0].focus_seconds,600);
    }
    const beforeOther = await read('savings',parents[1]);
    assert.equal((await post(`/focus/${timers[1]}`,{action:'finish',version:1,occurred_at:new Date().toISOString()},children[0])).statusCode,409);
    assert.equal((await post(`/savings/review/${timers[1]}`,{factor:2,version:0})).statusCode,404);
    assert.deepEqual(await read('savings',parents[1]),beforeOther);
    // Pause time does not accrue, and both families can hold their own timer.
    await good(`/focus/${timers[0]}`,{action:'pause',version:1,occurred_at:new Date(new Date(start).getTime()+300000).toISOString()},children[0]);
    assert.equal((await read('focus')).tasks[0].focus_seconds,300);
    await good(`/focus/${timers[0]}`,{action:'resume',version:2,occurred_at:new Date().toISOString()},children[0]);
    await good(`/focus/${timers[0]}`,{action:'finish',version:3,occurred_at:new Date().toISOString()},children[0]);
    await good(`/focus/${timers[1]}`,{action:'finish',version:1,occurred_at:new Date().toISOString()},children[1]);
    assert.equal((await post('/focus',{id:randomUUID(),task_id:tasks[1],kind:'focus',duration_seconds:900,started_at:new Date().toISOString()},children[0])).statusCode,409);
    assert.equal((await post('/focus',{id:randomUUID(),task_id:tasks[1],kind:'break',duration_seconds:180,started_at:new Date().toISOString()},children[0])).statusCode,409);
    assert.equal((await post(`/savings/review/${timers[0]}`,{factor:2,version:0},children[0])).statusCode,403);
    await good(`/savings/review/${timers[0]}`,{factor:2,version:0});
    assert.equal((await read('savings')).seconds,300);
    await good(`/savings/review/${timers[0]}`,{factor:1,version:1,reason:'一半存入'});
    assert.equal((await read('savings')).seconds,150);
    await good(`/savings/review/${timers[0]}`,{factor:0,version:2,reason:'不计入'});
    assert.equal((await read('savings')).seconds,0);
    assert.equal((await post(`/savings/review/${timers[0]}`,{factor:2,version:1,reason:'旧版本'})).statusCode,409);
    assert.equal((await post('/savings/request',{kind:'redeem'},children[0])).statusCode,409);
    assert.equal((await read('savings')).pending.length,0);
    assert.equal((await read('savings',children[0])).reviews,undefined);
    // Seed completed focus time through a real timer, then review it.
    for(let i=0;i<2;i++) {
      const id=randomUUID();
      await good('/focus',{id,task_id:tasks[i],kind:'focus',duration_seconds:7200,started_at:new Date(Date.now()-7201000).toISOString()},children[i]);
      await good(`/focus/${id}`,{action:'finish',version:1,occurred_at:new Date().toISOString()},children[i]);
      await good(`/savings/review/${id}`,{factor:2,version:0},parents[i]);
      await good('/savings/request',{kind:'deposit'},children[i]);
    }
    const pending = (await read('savings',parents[1])).pending[0].id;
    assert.equal((await post(`/savings/requests/${pending}/approve`)).statusCode,409);
    const decide = async (i: number, decision='approve') => {
      const id=(await read('savings',parents[i])).pending[0].id;
      await good(`/savings/requests/${id}/${decision}`,{},parents[i]); return id;
    };
    await decide(0); await decide(1);
    assert.equal((await read('savings')).term.principal,1800);
    const untouched = await read('savings',parents[1]);
    assert.equal((await post('/savings/request',{kind:'withdraw'},children[0])).statusCode,403);
    // Mature only this family's term; repeated reads must not grant twice.
    for(const principal of [3600,7200]) {
      await p.query("UPDATE savings_terms SET matures_at=now()-interval '1 second' WHERE family_id=1 AND status='active'");
      const matured=await read('savings');
      assert.equal(matured.term.status,'matured');
      assert.deepEqual(await read('savings'),matured);
      await good('/savings/request',{kind:'renew'},children[0]); await decide(0);
      assert.equal((await read('savings')).term.principal,principal);
    }
    assert.deepEqual(await read('savings',parents[1]),untouched);
    // Early withdrawal returns this round's principal, not another doubling.
    await good('/savings/request',{kind:'withdraw'}); await decide(0);
    assert.equal((await read('savings')).seconds,12600);
    assert.equal((await read('savings')).term,null);
    for(let n=0;n<6;n++) {
      await good('/savings/request',{kind:'redeem'},children[0]);
      const id=await decide(0);
      assert.equal((await post(`/savings/requests/${id}/approve`)).statusCode,409);
    }
    assert.equal((await read('savings')).seconds,1800);
    assert.equal((await read('savings')).weeklyRemaining,0);
    assert.equal((await post('/savings/request',{kind:'redeem'},children[0])).statusCode,409);
    assert.equal((await read('savings',parents[1])).weeklyRemaining,30);
    assert.deepEqual(await read('savings',parents[1]),untouched);
    await good('/savings/request',{kind:'redeem'},children[1]); await decide(1);
    assert.equal((await read('savings',parents[1])).weeklyRemaining,25);
    // An approval rechecks funds; request-time checks alone are insufficient.
    await good('/savings/request',{kind:'redeem'},children[1]);
    await p.query('UPDATE savings_wallet SET seconds=0 WHERE family_id=2');
    const last=(await read('savings',parents[1])).pending[0].id;
    assert.equal((await post(`/savings/requests/${last}/approve`,{},parents[1])).statusCode,409);
    await decide(1,'reject');
    assert.equal((await state()).family.balance,0); // Savings never becomes task points.
  } finally { await app.close(); await db.close(); }
});
