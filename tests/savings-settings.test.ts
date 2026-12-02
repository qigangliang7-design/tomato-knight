import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { database } from "../server/db.js";
import { buildFamilyApp } from "../server/family-app.js";

test("savings toggle, configurable rules, auto-credit and disabled-period exclusion", async () => {
  const dir = await mkdtemp(join(tmpdir(), "growth-savings-cfg-"));
  process.env.DATA_DIR = dir;
  const db = await database(undefined, { multiFamily: true });
  const app = await buildFamilyApp(db, {
    setupToken: "setup-secret",
    origin: "http://127.0.0.1:3000",
  });

  const post = (url: string, body: any, cookie?: string) =>
    app.inject({
      method: "POST",
      url: "/api" + url,
      headers: {
        "x-growth-client": "1",
        origin: "http://127.0.0.1:3000",
        ...(cookie ? { cookie } : {}),
      },
      payload: { request_id: randomUUID(), ...body },
    });
  const get = (url: string, cookie: string) =>
    app.inject({ method: "GET", url: "/api" + url, headers: { cookie } });

  try {
    // 1. Setup parent & pair child
    const setup = await post("/setup", {
      token: "setup-secret",
      username: "parent1",
      password: "password1234",
      nickname: "小豆",
    });
    assert.equal(setup.statusCode, 200);
    const parent = setup.headers["set-cookie"] as string;
    const code = (await post("/pairing-code", {}, parent)).json().code;
    const child = (await post("/pair", { code, name: "iPad" })).headers[
      "set-cookie"
    ] as string;

    // Create a task for focus sessions
    const taskId = (
      await post(
        "/tasks",
        {
          title: "数学练习",
          category: "学习",
          icon: "🧮",
          description: "",
          scheduled_date: new Intl.DateTimeFormat("en-CA", {
            timeZone: "Asia/Shanghai",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
          }).format(new Date()),
          suggested_start_time: "",
          estimated_seconds: 1800,
          points: 2,
          sort_order: 0,
        },
        parent,
      )
    ).json().id;

    // 2. Enable auto-credit and customize label/ratio/termDays
    const cfgRes = await post(
      "/settings",
      {
        nickname: "小豆",
        daily_cap: 20,
        savings_enabled: true,
        savings_reward_label: "动画片时间",
        savings_exchange_ratio: 4,
        weekly_game_limit: 20,
        savings_term_enabled: true,
        savings_term_days: 7,
        savings_auto_credit: true,
      },
      parent,
    );
    assert.equal(cfgRes.statusCode, 200);

    // Start and finish a 40-minute focus session -> auto-credits immediately
    const focus1 = randomUUID();
    const start1 = new Date(Date.now() - 40 * 60 * 1000).toISOString();
    assert.equal(
      (
        await post(
          "/focus",
          {
            id: focus1,
            task_id: taskId,
            kind: "focus",
            duration_seconds: 2400,
            started_at: start1,
          },
          child,
        )
      ).statusCode,
      200,
    );
    assert.equal(
      (
        await post(
          `/focus/${focus1}`,
          { action: "finish", version: 1, occurred_at: new Date().toISOString() },
          child,
        )
      ).statusCode,
      200,
    );

    const state1 = (await get("/savings-state", parent)).json();
    assert.equal(state1.enabled, true);
    assert.equal(state1.rewardLabel, "动画片时间");
    assert.equal(state1.exchangeRatio, 4);
    assert.equal(state1.termDays, 7);
    assert.equal(state1.autoCredit, true);
    assert.equal(state1.seconds, 2400);
    assert.equal(state1.pendingReviews, 0);
    assert.equal(state1.reviews[0].reviewer, "自动入账");

    // 3. Deposit 30 min term (should mature in 7 days, not 30)
    assert.equal(
      (
        await post(
          "/savings/child-term",
          { kind: "deposit", minutes: 30 },
          child,
        )
      ).statusCode,
      200,
    );
    const afterDeposit = (await get("/savings-state", parent)).json();
    assert.equal(afterDeposit.seconds, 600);
    assert.equal(afterDeposit.terms.length, 1);
    const termSpanDays = Math.round(
      (new Date(afterDeposit.terms[0].matures_at).getTime() -
        new Date(afterDeposit.terms[0].started_at).getTime()) /
        86400000,
    );
    assert.equal(termSpanDays, 7);

    // 4. Redeem 5 min reward at 4:1 ratio -> needs 20 min (1200s); currently only 600s -> rejected
    assert.equal(
      (
        await post(
          "/savings/parent-action",
          { kind: "redeem", game_minutes: 5 },
          parent,
        )
      ).statusCode,
      409,
    );

    // Add another 20 min focus -> auto-credits 1200s -> total 1800s -> redeem 5 min succeeds (deducts 1200s)
    const focus2 = randomUUID();
    assert.equal(
      (
        await post(
          "/focus",
          {
            id: focus2,
            task_id: taskId,
            kind: "focus",
            duration_seconds: 1200,
            started_at: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
          },
          child,
        )
      ).statusCode,
      200,
    );
    assert.equal(
      (
        await post(
          `/focus/${focus2}`,
          { action: "finish", version: 1, occurred_at: new Date().toISOString() },
          child,
        )
      ).statusCode,
      200,
    );
    assert.equal(
      (
        await post(
          "/savings/parent-action",
          { kind: "redeem", game_minutes: 5 },
          parent,
        )
      ).statusCode,
      200,
    );
    const afterRedeem = (await get("/savings-state", parent)).json();
    assert.equal(afterRedeem.seconds, 600);
    assert.equal(afterRedeem.weeklyRemaining, 15);

    // Changing ratio to 10:1 later should NOT corrupt already-used 5 min weeklyRemaining
    assert.equal(
      (
        await post(
          "/settings",
          {
            nickname: "小豆",
            daily_cap: 20,
            savings_exchange_ratio: 10,
          },
          parent,
        )
      ).statusCode,
      200,
    );
    assert.equal(
      (await get("/savings-state", parent)).json().weeklyRemaining,
      15,
    );

    // 5. Disable term savings: blocks new deposits, still allows early withdraw of existing term
    assert.equal(
      (
        await post(
          "/settings",
          { nickname: "小豆", daily_cap: 20, savings_term_enabled: false },
          parent,
        )
      ).statusCode,
      200,
    );
    assert.equal(
      (
        await post(
          "/savings/child-term",
          { kind: "deposit", minutes: 30 },
          child,
        )
      ).statusCode,
      403,
    );

    // 6. Disable savings completely: preserves balance & term, blocks writes, excludes new focus
    assert.equal(
      (
        await post(
          "/settings",
          { nickname: "小豆", daily_cap: 20, savings_enabled: false },
          parent,
        )
      ).statusCode,
      200,
    );
    assert.equal(
      (
        await post(
          "/savings/parent-action",
          { kind: "withdraw", term_id: afterDeposit.terms[0].id },
          parent,
        )
      ).statusCode,
      403,
    );

    // Focus while savings_enabled = false -> NOT eligible for savings
    const focusWhileOff = randomUUID();
    assert.equal(
      (
        await post(
          "/focus",
          {
            id: focusWhileOff,
            task_id: taskId,
            kind: "focus",
            duration_seconds: 900,
            started_at: new Date(Date.now() - 15 * 60 * 1000).toISOString(),
          },
          child,
        )
      ).statusCode,
      200,
    );
    assert.equal(
      (
        await post(
          `/focus/${focusWhileOff}`,
          { action: "finish", version: 1, occurred_at: new Date().toISOString() },
          child,
        )
      ).statusCode,
      200,
    );

    // Re-enable savings -> old 600s & 1 term preserved, focusWhileOff NOT credited or pending review!
    assert.equal(
      (
        await post(
          "/settings",
          { nickname: "小豆", daily_cap: 20, savings_enabled: true },
          parent,
        )
      ).statusCode,
      200,
    );
    const reopened = (await get("/savings-state", parent)).json();
    assert.equal(reopened.enabled, true);
    assert.equal(reopened.seconds, 600);
    assert.equal(reopened.terms.length, 1);
    assert.equal(reopened.pendingReviews, 0);
    assert.ok(!reopened.reviews.some((r: any) => r.id === focusWhileOff));

    // Existing term can still be withdrawn even while savings_term_enabled = false
    assert.equal(
      (
        await post(
          "/savings/parent-action",
          { kind: "withdraw", term_id: reopened.terms[0].id },
          parent,
        )
      ).statusCode,
      200,
    );
    assert.equal((await get("/savings-state", parent)).json().seconds, 2400);
  } finally {
    await app.close();
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
