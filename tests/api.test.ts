import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { database } from "../server/db.js";
import { buildApp } from "../server/app.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
let db: Awaited<ReturnType<typeof database>>,
  app: Awaited<ReturnType<typeof buildApp>>,
  parent = "",
  child = "",
  dir = "";
const day = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
async function post(url: string, body: any = {}, cookie = parent) {
  return app.inject({
    method: "POST",
    url: "/api" + url,
    headers: { "x-growth-client": "1", cookie },
    payload: { request_id: randomUUID(), ...body },
  });
}
async function state(cookie = parent) {
  const r = await app.inject({
    method: "GET",
    url: "/api/state",
    headers: { cookie },
  });
  assert.equal(r.statusCode, 200, r.body);
  return r.json();
}
async function task(points = 2, overrides: any = {}) {
  const r = await post("/tasks", {
    title: "数学第1面",
    category: "学习",
    icon: "✏️",
    scheduled_date: day(),
    estimated_seconds: 900,
    points,
    ...overrides,
  });
  assert.equal(r.statusCode, 200, r.body);
  return r.json().id;
}
async function reward(cost = 2) {
  const r = await post("/rewards", { title: "亲子游戏", cost });
  assert.equal(r.statusCode, 200, r.body);
  return r.json().id;
}
before(async () => {
  dir = await mkdtemp(join(tmpdir(), "growth-tests-"));
  process.env.DATA_DIR = join(dir, "db");
  db = await database();
  app = await buildApp(db, {
    setupToken: "test-setup-token",
    origin: "http://localhost",
  });
  const r = await post(
    "/setup",
    {
      token: "test-setup-token",
      username: "parent",
      password: "testing-password-123",
      nickname: "小树",
    },
    "",
  );
  assert.equal(r.statusCode, 200, r.body);
  parent = r.cookies[0].name + "=" + r.cookies[0].value;
  const pair = await post("/pairing-code");
  const c = await post("/pair", { code: pair.json().code }, "");
  assert.equal(c.statusCode, 200, c.body);
  child = c.cookies[0].name + "=" + c.cookies[0].value;
});
after(async () => {
  await app?.close();
  await db?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});
test("身份隔离、CSRF和初始化保护", async () => {
  assert.equal(
    (await post("/tasks", { title: "越权" }, child)).statusCode,
    403,
  );
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/settings",
        payload: { nickname: "bad", daily_cap: 1 },
        headers: { cookie: parent },
      })
    ).statusCode,
    403,
  );
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/logout",
        payload: {},
        headers: {
          cookie: parent,
          "x-growth-client": "1",
          origin: "https://evil.example",
        },
      })
    ).statusCode,
    403,
  );
  assert.equal(
    (
      await post(
        "/setup",
        {
          token: "test-setup-token",
          username: "parent2",
          password: "testing-password-123",
          nickname: "覆盖",
        },
        "",
      )
    ).statusCode,
    409,
  );
  assert.equal(
    (
      await app.inject({
        method: "GET",
        url: "/api/export",
        headers: { cookie: child },
      })
    ).statusCode,
    403,
  );
});
test("完成任务并发与重复请求只发一份积分", async () => {
  const before = (await state()).family.balance,
    id = await task(2),
    request_id = randomUUID();
  const rs = await Promise.all([
    post("/tasks/" + id + "/complete", { version: 1, request_id }, child),
    post("/tasks/" + id + "/complete", { version: 1, request_id }, child),
    post("/tasks/" + id + "/complete", { version: 1 }, child),
  ]);
  for (const r of rs) assert.equal(r.statusCode, 200, r.body);
  assert.equal((await state()).family.balance, before + 2);
  assert.equal(
    (
      await post(
        "/tasks/" + id + "/complete",
        { version: 9, request_id },
        child,
      )
    ).statusCode,
    409,
  );
});
test("日上限、纠正及再次完成不额外刷分", async () => {
  await post("/settings", { nickname: "小树", daily_cap: 3 });
  const id = await task(8);
  let r = await post("/tasks/" + id + "/complete", { version: 1 }, child);
  assert.equal(r.json().awarded, 1);
  assert.equal((await state()).todayPoints, 3);
  r = await post("/tasks/" + id + "/undo", { reason: "误触" });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal((await state()).todayPoints, 2);
  const t = (await state()).tasks.find((x: any) => x.id === id);
  r = await post("/tasks/" + id + "/complete", { version: t.version }, child);
  assert.equal(r.json().awarded, 1);
  assert.equal((await state()).todayPoints, 3);
  await post("/settings", { nickname: "小树", daily_cap: 20 });
});
test("奖励并发确认、余额校验及退款防重", async () => {
  const rid = await reward(2),
    r = await post("/rewards/" + rid + "/request", {}, child),
    id = r.json().id;
  const duplicate = await post("/rewards/" + rid + "/request", {}, child);
  assert.equal(duplicate.json().id, id);
  const before = (await state()).family.balance;
  const rs = await Promise.all([
    post("/redemptions/" + id + "/confirm"),
    post("/redemptions/" + id + "/confirm"),
  ]);
  assert.deepEqual(rs.map((r) => r.statusCode).sort(), [200, 409]);
  assert.equal((await state()).family.balance, before - 2);
  assert.equal(
    (await post("/redemptions/" + id + "/refund", { reason: "误兑换" }))
      .statusCode,
    200,
  );
  assert.equal(
    (await post("/redemptions/" + id + "/refund", { reason: "再点一次" }))
      .statusCode,
    409,
  );
  assert.equal((await state()).family.balance, before);
  const expensive = await reward(10000),
    request = await post("/rewards/" + expensive + "/request", {}, child);
  assert.equal(request.statusCode, 409);
  assert.match(request.json().error, /积分还不够/);
  assert.equal(
    (
      await db.query("SELECT id FROM redemptions WHERE reward_id=$1", [
        expensive,
      ])
    ).rows.length,
    0,
  );
});
test("任务版本冲突、取消后的离线完成和未来日期", async () => {
  const id = await task();
  await post("/tasks/" + id + "/cancel", { version: 1 });
  assert.equal(
    (await post("/tasks/" + id + "/complete", { version: 1 }, child))
      .statusCode,
    409,
  );
  const future = await task(2, { scheduled_date: "2099-01-01" });
  assert.equal(
    (await post("/tasks/" + future + "/complete", { version: 1 }, child))
      .statusCode,
    400,
  );
  assert.ok(!(await state(child)).tasks.some((t: any) => t.id === future));
});
test("专注暂停、继续、任务取消及重置", async () => {
  const id = await task(),
    fid = randomUUID();
  const start = new Date(Date.now() - 90000).toISOString();
  let r = await post(
    "/focus",
    {
      id: fid,
      task_id: id,
      kind: "focus",
      duration_seconds: 900,
      started_at: start,
    },
    child,
  );
  assert.equal(r.statusCode, 200, r.body);
  r = await post(
    "/focus/" + fid,
    { action: "pause", version: 1, occurred_at: new Date().toISOString() },
    child,
  );
  assert.equal(r.statusCode, 200, r.body);
  let f = (await state(child)).focus;
  assert.ok(f.remaining_seconds <= 811 && f.remaining_seconds >= 808);
  assert.equal(f.status, "paused");
  r = await post(
    "/focus/" + fid,
    { action: "resume", version: 2, occurred_at: new Date().toISOString() },
    child,
  );
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(
    (
      await post(
        "/focus/" + fid,
        { action: "pause", version: 1, occurred_at: new Date().toISOString() },
        child,
      )
    ).statusCode,
    409,
  );
  await post("/tasks/" + id + "/cancel", { version: 1 });
  f = (await state(child)).focus;
  assert.equal(f.status, "paused");
  assert.equal(
    (
      await post(
        "/focus/" + fid,
        {
          action: "resume",
          version: f.version,
          occurred_at: new Date().toISOString(),
        },
        child,
      )
    ).statusCode,
    409,
  );
  assert.equal(
    (
      await post(
        "/focus/" + fid,
        {
          action: "abandon",
          version: f.version,
          occurred_at: new Date().toISOString(),
        },
        child,
      )
    ).statusCode,
    200,
  );
  assert.equal((await state(child)).focus, null);
});
test("奖励改价后必须重新申请确认", async () => {
  const rid = await reward(1),
    request = await post("/rewards/" + rid + "/request", {}, child);
  await post("/rewards/" + rid + "/edit", {
    title: "亲子游戏",
    cost: 2,
    active: true,
    version: 1,
  });
  assert.equal(
    (await post("/redemptions/" + request.json().id + "/confirm")).statusCode,
    409,
  );
});
test("余额与完整流水一致，导出不包含认证信息", async () => {
  const s = await state(),
    sum = (await db.query("SELECT sum(amount)::int AS n FROM ledger")).rows[0]
      .n;
  assert.equal(s.family.balance, sum);
  const r = await app.inject({
    method: "GET",
    url: "/api/export",
    headers: { cookie: parent },
  });
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().format, "little-growth-export-v1");
  assert.ok(!r.body.includes("password_hash"));
  assert.ok(!r.body.includes("token_hash"));
  assert.ok(r.json().audit_logs.length > 0);
});
test("设备撤销后失去读取和修改权限", async () => {
  const s = await state(child);
  assert.equal(
    (await post("/devices/" + s.sessionId + "/revoke")).statusCode,
    200,
  );
  assert.equal(
    (
      await app.inject({
        method: "GET",
        url: "/api/state",
        headers: { cookie: child },
      })
    ).statusCode,
    401,
  );
});
test("数据库关闭再打开后家庭、积分和任务持久存在", async () => {
  const before = await state();
  await app.close();
  await db.close();
  db = await database();
  app = await buildApp(db, { setupToken: "test-setup-token" });
  const after = await state();
  assert.equal(after.family.balance, before.family.balance);
  assert.equal(after.tasks.length, before.tasks.length);
  assert.equal(after.sessionId, before.sessionId);
});
test("撤销误完成保留日额度，避免恢复完成绕过每日上限", async () => {
  await post("/settings", { nickname: "小树", daily_cap: 20 });
  const id = await task(20);
  const current = (await state()).tasks.find((x: any) => x.id === id);
  const result = await post("/tasks/" + id + "/complete", {
    version: current.version,
  });
  assert.equal(result.statusCode, 200, result.body);
  await post("/tasks/" + id + "/undo", { reason: "额度测试纠正" });
  const other = await task(20);
  const next = await post("/tasks/" + other + "/complete", { version: 1 });
  assert.equal(next.json().awarded, 0);
  const t = (await state()).tasks.find((x: any) => x.id === id);
  await post("/tasks/" + id + "/complete", { version: t.version });
  assert.equal((await state()).todayPoints, 20);
});
test("静态资源与路径边界", async () => {
  const r = await app.inject({ method: "GET", url: "/" });
  assert.equal(r.statusCode, 200);
  assert.match(r.headers["content-type"] || "", /text\/html/);
  assert.equal(
    (await app.inject({ method: "GET", url: "/.env" })).statusCode,
    404,
  );
  assert.equal(
    (await app.inject({ method: "GET", url: "/server/app.ts" })).statusCode,
    404,
  );
  assert.equal(
    (await app.inject({ method: "GET", url: "/api/not-found" })).statusCode,
    404,
  );
});
test("嵌入式数据库备份可恢复到独立空库且余额一致", async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const expected = await state();
  await app.close();
  await db.close();
  const source = new PGlite(join(dir, "db"));
  await source.waitReady;
  const archive = await source.dumpDataDir("none");
  await source.close();
  const restored = new PGlite(join(dir, "restored"), { loadDataDir: archive });
  const f = (await restored.query("SELECT balance FROM families"))
    .rows[0] as any;
  const sum = (await restored.query("SELECT sum(amount)::int AS n FROM ledger"))
    .rows[0] as any;
  assert.equal(f.balance, expected.family.balance);
  assert.equal(f.balance, sum.n);
  await restored.close();
  db = await database();
  app = await buildApp(db, { setupToken: "test-setup-token" });
});
test("兑换后纠错显示待抵扣且不允许透支新兑换", async () => {
  const s = await state();
  const completed = s.tasks.find((t: any) => t.status === "completed");
  assert.ok(completed);
  const rid = await reward(s.family.balance);
  const request = await post("/rewards/" + rid + "/request");
  assert.equal(
    (await post("/redemptions/" + request.json().id + "/confirm")).statusCode,
    200,
  );
  assert.equal((await state()).family.balance, 0);
  assert.equal(
    (
      await post("/tasks/" + completed.id + "/undo", {
        reason: "兑换后发现误完成",
      })
    ).statusCode,
    200,
  );
  assert.ok((await state()).family.balance < 0);
  const next = await reward(1);
  const req = await post("/rewards/" + next + "/request");
  assert.equal(req.statusCode, 409);
  assert.match(req.json().error, /积分还不够/);
  const current = (await state()).tasks.find((t: any) => t.id === completed.id);
  await post("/tasks/" + completed.id + "/complete", {
    version: current.version,
  });
  assert.equal((await state()).family.balance, 0);
  await post("/redemptions/" + request.json().id + "/refund", {
    reason: "结束边界测试",
  });
  assert.equal((await state()).family.balance, s.family.balance);
});
test("表格导出限定家长且转义表格公式", async () => {
  await task(0, { title: "=1+1" });
  const r = await app.inject({
    method: "GET",
    url: "/api/export.csv?type=tasks",
    headers: { cookie: parent },
  });
  assert.equal(r.statusCode, 200);
  assert.ok(r.body.includes('"\'=1+1"'));
  assert.match(r.headers["content-type"] || "", /text\/csv/);
  assert.equal(
    (
      await app.inject({
        method: "GET",
        url: "/api/export.csv?type=parents",
        headers: { cookie: parent },
      })
    ).statusCode,
    400,
  );
});
test("配对码无时间限制，仍然单次使用且重新生成替换旧码", async () => {
  const first = await post("/pairing-code");
  assert.equal(first.json().expiresAt, null);
  await db.query(
    "UPDATE pairing_codes SET expires_at=now()-interval '1 day' WHERE used=false",
  );
  const paired = await post("/pair", { code: first.json().code }, "");
  assert.equal(paired.statusCode, 200, paired.body);
  assert.equal(
    (await post("/pair", { code: first.json().code }, "")).statusCode,
    403,
  );
  const old = await post("/pairing-code"),
    current = await post("/pairing-code");
  assert.equal(
    (await post("/pair", { code: old.json().code }, "")).statusCode,
    403,
  );
  assert.equal(
    (await post("/pair", { code: current.json().code }, "")).statusCode,
    200,
  );
});
test("家长任务列表包含全部阶段累计专注，记录页关联任务名称", async () => {
  const id = await task(0, { title: "累计专注验证" });
  await db.query(
    "INSERT INTO focus_sessions(id,task_id,kind,status,duration_seconds,remaining_seconds,deadline_at,started_at) VALUES($1,$2,'focus','running',900,900,now()+interval '810 seconds',now()-interval '90 seconds')",
    [randomUUID(), id],
  );
  // More than the history page limit: task totals must never depend on that limit.
  for (let i = 0; i < 101; i++)
    await db.query(
      "INSERT INTO focus_sessions(id,task_id,kind,status,duration_seconds,remaining_seconds) VALUES($1,$2,'focus','abandoned',60,30)",
      [randomUUID(), id],
    );
  const s = await state(),
    t = s.tasks.find((x: any) => x.id === id);
  assert.ok(t.focus_seconds >= 3120 && t.focus_seconds <= 3122);
  assert.equal(t.focus_status, "running");
  assert.ok(s.focusHistory.some((x: any) => x.task_title === "累计专注验证"));
  await db.query(
    "UPDATE focus_sessions SET status='abandoned',remaining_seconds=810,deadline_at=NULL WHERE task_id=$1 AND status='running'",
    [id],
  );
  const paused = (await state()).tasks.find((x: any) => x.id === id);
  assert.equal(paused.focus_seconds, 3120);
  assert.equal(paused.focus_status, "finished");
});

test("双家长、额外奖励、重复请求和撤销权限", async () => {
  const pair = await post("/pairing-code");
  const paired = await post("/pair", { code: pair.json().code }, "");
  const child = paired.cookies[0].name + "=" + paired.cookies[0].value;
  const before = await state();
  const credentials = {
    username: "mother",
    display_name: "妈妈",
    password: "mother-password-123",
  };
  assert.equal((await post("/parents", credentials, child)).statusCode, 403);
  assert.equal(
    (await post("/parents", { ...credentials, username: "parent" })).statusCode,
    409,
  );
  const create = await post("/parents", credentials);
  assert.equal(create.statusCode, 200, create.body);
  assert.equal(
    (await post("/parents", { ...credentials, username: "third" })).statusCode,
    409,
  );
  const login = await post("/login", credentials, "");
  assert.equal(login.statusCode, 200, login.body);
  const mom = login.cookies[0].name + "=" + login.cookies[0].value;
  assert.equal((await state(mom)).parentId, 2);
  assert.equal((await state(child)).parents, undefined);
  assert.equal(
    (await post("/parents", { ...credentials, username: "third" }, mom))
      .statusCode,
    403,
  );
  assert.equal(
    (await post("/bonus", { amount: 2, reason: "越权" }, child)).statusCode,
    403,
  );
  assert.equal(
    (await post("/bonus", { amount: -1, reason: "无效" }, mom)).statusCode,
    400,
  );
  assert.equal(
    (await post("/bonus", { amount: 2, reason: " " }, mom)).statusCode,
    400,
  );
  await post("/settings", { nickname: before.family.nickname, daily_cap: 0 });
  const body = {
    amount: 5,
    reason: "遇到难题没有放弃",
    request_id: randomUUID(),
  };
  const results = await Promise.all([
    post("/bonus", body, mom),
    post("/bonus", body, mom),
  ]);
  results.forEach((r) => assert.equal(r.statusCode, 200, r.body));
  let s = await state();
  assert.equal(s.family.balance, before.family.balance + 5);
  assert.equal(s.todayPoints, before.todayPoints + 5);
  const bonus = s.ledger.find(
    (l: any) => l.kind === "bonus" && l.description.includes(body.reason),
  );
  assert.match(bonus.description, /妈妈/);
  assert.equal(
    s.audit.find((a: any) => a.entity_id === bonus.source_id).actor_name,
    "妈妈",
  );
  assert.ok(!JSON.stringify(s.audit).includes(credentials.password));
  assert.equal(
    (
      await post(
        `/bonus/${bonus.source_id}/revoke`,
        { reason: "误操作" },
        child,
      )
    ).statusCode,
    403,
  );
  const reverse = { reason: "误操作", request_id: randomUUID() };
  assert.equal(
    (await post(`/bonus/${bonus.source_id}/revoke`, reverse)).statusCode,
    200,
  );
  assert.equal(
    (await post(`/bonus/${bonus.source_id}/revoke`, reverse)).statusCode,
    200,
  );
  assert.equal(
    (await post(`/bonus/${bonus.source_id}/revoke`, { reason: "再撤销" }))
      .statusCode,
    409,
  );
  s = await state(mom);
  assert.equal(s.family.balance, before.family.balance);
  assert.equal(s.todayPoints, before.todayPoints);
  assert.equal(s.ledger.find((l: any) => l.id === bonus.id).reversed, true);
  assert.equal(
    Number(
      (await db.query("SELECT sum(amount) AS total FROM ledger")).rows[0].total,
    ),
    s.family.balance,
  );
  assert.equal(
    (await post("/parents/me", { display_name: "妈妈队长" }, mom)).statusCode,
    200,
  );
  assert.equal(
    (await state()).parents.find((p: any) => p.id === 2).display_name,
    "妈妈队长",
  );
});
