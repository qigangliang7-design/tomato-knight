// Staged multi-family savings; only use with familyQuery inside a locked transaction.
import { gameRequestError } from "../shared/redemption.js";
import { randomUUID } from "node:crypto";
import type { Database, Queryable } from "./db.js";
import { z } from "zod";
import { familyContext } from "./family-context.js";
import type { FastifyInstance } from "fastify";
const one = async (q: Queryable, s: string, v: any[] = []) =>
  (await q.query(s, v)).rows[0];
const fail = (message: string, statusCode = 409): never => {
  throw Object.assign(new Error(message), { statusCode });
};

export type SavingsConfig = {
  enabled: boolean;
  rewardLabel: string;
  exchangeRatio: number;
  termEnabled: boolean;
  termDays: number;
  autoCredit: boolean;
  weeklyLimit: number;
};

export async function savingsConfig(q: Queryable): Promise<SavingsConfig> {
  const f = await one(
    q,
    "SELECT savings_enabled,savings_reward_label,savings_exchange_ratio,savings_term_enabled,savings_term_days,savings_auto_credit,weekly_game_limit FROM families WHERE id=$family",
  );
  return {
    enabled: f?.savings_enabled !== false,
    rewardLabel: String(f?.savings_reward_label || "游戏时间"),
    exchangeRatio: Number(f?.savings_exchange_ratio ?? 6),
    termEnabled: f?.savings_term_enabled !== false,
    termDays: Number(f?.savings_term_days ?? 30),
    autoCredit: Boolean(f?.savings_auto_credit),
    weeklyLimit: Number(f?.weekly_game_limit ?? 30),
  };
}

export function weekStart(at = Date.now()) {
  const local = new Date(at + 8 * 3600000);
  const days = (local.getUTCDay() + 6) % 7;
  return new Date(
    Date.UTC(
      local.getUTCFullYear(),
      local.getUTCMonth(),
      local.getUTCDate() - days,
    ) -
      8 * 3600000,
  ).toISOString();
}
async function record(
  q: Queryable,
  kind: string,
  seconds: number,
  description: string,
  actor: string,
) {
  await q.query(
    "INSERT INTO savings_history(family_id,id,kind,seconds,description,actor) VALUES($family,$1,$2,$3,$4,$5)",
    [randomUUID(), kind, seconds, description, actor],
  );
}
export async function settleSavings(q: Queryable) {
  let changed = false;
  const terms = (
    await q.query(
      "SELECT * FROM savings_terms WHERE family_id=$family AND status='active' AND matures_at<=now()",
    )
  ).rows;
  for (const term of terms) {
    await q.query(
      "UPDATE savings_terms SET status='matured',version=version+1 WHERE family_id=$family AND id=$1",
      [term.id],
    );
    await record(
      q,
      "mature",
      Number(term.principal),
      "定期到期，本期本金翻倍",
      "系统",
    );
    changed = true;
  }

  const cfg = await savingsConfig(q);
  if (cfg.enabled && cfg.autoCredit) {
    const unreviewed = (
      await q.query(
        `SELECT f.id,f.status,f.duration_seconds,f.remaining_seconds
         FROM focus_sessions f
         WHERE f.family_id=$family
           AND f.kind='focus'
           AND f.savings_eligible=true
           AND (f.status IN ('finished','abandoned') OR (f.status='running' AND f.deadline_at<=now()))
           AND (f.duration_seconds-f.remaining_seconds>0 OR f.status='running')
           AND NOT EXISTS (SELECT 1 FROM focus_reviews r WHERE r.family_id=$family AND r.focus_id=f.id)
         ORDER BY f.started_at ASC`,
      )
    ).rows;
    for (const f of unreviewed) {
      const elapsed =
        f.status === "running"
          ? Number(f.duration_seconds)
          : Number(f.duration_seconds) - Number(f.remaining_seconds);
      if (elapsed <= 0) continue;
      const inserted = await q.query(
        "INSERT INTO focus_reviews(family_id,focus_id,factor,seconds,reviewer) VALUES($family,$1,2,$2,'自动入账') ON CONFLICT(focus_id) DO NOTHING RETURNING focus_id",
        [f.id, elapsed],
      );
      if (inserted.rows.length) {
        await q.query(
          "UPDATE savings_wallet SET seconds=seconds+$1 WHERE family_id=$family",
          [elapsed],
        );
        await record(q, "review", elapsed, "专注结束自动入账", "系统");
        changed = true;
      }
    }
  }

  if (changed) {
    await q.query("UPDATE families SET revision=revision+1 WHERE id=$family");
  }
}
export async function savingsState(q: Queryable, parent: boolean) {
  const wallet = await one(q, "SELECT seconds FROM savings_wallet WHERE family_id=$family");
  const cfg = await savingsConfig(q);
  const terms = (
    await q.query(
      "SELECT * FROM savings_terms WHERE family_id=$family AND status<>'closed' ORDER BY started_at ASC, id ASC",
    )
  ).rows.map((t) => ({ ...t, principal: Number(t.principal) }));
  const used = await one(
    q,
    "SELECT COALESCE(SUM(COALESCE(reward_minutes, GREATEST(1, ROUND(COALESCE(principal, 1800) / 360.0))::int)), 0)::int AS used_minutes FROM savings_requests WHERE family_id=$family AND kind='redeem' AND status='approved' AND decided_at >= $1",
    [weekStart()],
  );
  const reviews = (
    await q.query(
      `SELECT f.id,f.status,f.duration_seconds,f.remaining_seconds,f.started_at,t.title,r.factor,r.seconds,r.reviewer,r.version AS review_version FROM focus_sessions f LEFT JOIN tasks t ON t.id=f.task_id AND t.family_id=f.family_id LEFT JOIN focus_reviews r ON r.focus_id=f.id AND r.family_id=f.family_id WHERE f.family_id=$family AND f.kind='focus' AND f.savings_eligible=true AND (f.status IN ('finished','abandoned') OR (f.status='running' AND f.deadline_at<=now())) AND (f.duration_seconds-f.remaining_seconds>0 OR f.status='running') ORDER BY (r.focus_id IS NULL) DESC,f.started_at DESC LIMIT 100`,
    )
  ).rows.map((r) => ({
    ...r,
    elapsed:
      r.status === "running"
        ? r.duration_seconds
        : r.duration_seconds - r.remaining_seconds,
  }));
  return {
    enabled: cfg.enabled,
    rewardLabel: cfg.rewardLabel,
    exchangeRatio: cfg.exchangeRatio,
    termEnabled: cfg.termEnabled,
    termDays: cfg.termDays,
    autoCredit: cfg.autoCredit,
    seconds: Number(wallet.seconds),
    term: terms[0] || null,
    terms,
    weeklyLimit: cfg.weeklyLimit,
    weeklyRemaining: Math.max(0, cfg.weeklyLimit - Number(used?.used_minutes || 0)),
    pending: (
      await q.query(
        "SELECT * FROM savings_requests WHERE family_id=$family AND status='pending' ORDER BY created_at",
      )
    ).rows,
    history: (
      await q.query(
        "SELECT * FROM savings_history WHERE family_id=$family ORDER BY created_at DESC LIMIT 100",
      )
    ).rows,
    reviews: parent ? reviews : undefined,
    pendingReviews: reviews.filter((r) => r.factor === null).length,
  };
}
export function registerFamilySavings(app: FastifyInstance, db: Database) {
  const context = familyContext(db);
  const { audit } = context;
  const mutate: typeof context.mutate = (req, parent, fn) => context.mutate(req, parent, async (q, a) => {
    await settleSavings(q);
    return fn(q, a);
  });
  app.get("/api/savings-state", (req) => context.read(req, false, async (q, a) => {
    await settleSavings(q);
    return savingsState(q, a.role === "parent");
  }));
  app.post("/api/savings/review/:id", (req: any) =>
    mutate(req, true, async (q: Queryable, a: any) => {
      const cfg = await savingsConfig(q);
      if (!cfg.enabled) fail("时间储蓄罐已关闭，请在设置中开启后再操作", 403);
      const id = z.string().uuid().parse(req.params.id);
      const b = z
        .object({
          factor: z.number().int().min(0).max(2),
          version: z.number().int().min(0),
          reason: z.string().trim().max(200).default(""),
        })
        .parse(req.body);
      const f = await one(q, "SELECT * FROM focus_sessions WHERE family_id=$family AND id=$1", [id]);
      if (!f || f.kind !== "focus") fail("没有这段专注记录", 404);
      if (f.savings_eligible === false) fail("该段专注产生于储蓄罐关闭期间，不计入储蓄罐", 409);
      const expired =
        f.status === "running" &&
        new Date(f.deadline_at).getTime() <= Date.now();
      if (!expired && !["finished", "abandoned"].includes(f.status))
        fail("请先结束这一段专注");
      const elapsed = expired
        ? f.duration_seconds
        : f.duration_seconds - f.remaining_seconds;
      if (elapsed <= 0) fail("这段没有可复评的计时时间");
      const previous = await one(
        q,
        "SELECT * FROM focus_reviews WHERE family_id=$family AND focus_id=$1",
        [id],
      );
      if ((previous?.version || 0) !== b.version)
        fail("这段已被另一位家长处理，请刷新后查看");
      if (previous && !b.reason) fail("纠正复评时请填写原因", 400);
      const seconds = Math.floor((elapsed * b.factor) / 2),
        delta = seconds - Number(previous?.seconds || 0);
      const wallet = await one(
        q,
        "SELECT seconds FROM savings_wallet WHERE family_id=$family",
      );
      if (Number(wallet.seconds) + delta < 0)
        fail(
          `可用专注余额不足以纠正，请先取回定期；已兑换的${cfg.rewardLabel}需先与孩子核对`,
        );
      await q.query(
        "INSERT INTO focus_reviews(family_id,focus_id,factor,seconds,reviewer) VALUES($family,$1,$2,$3,$4) ON CONFLICT(focus_id) DO UPDATE SET factor=$2,seconds=$3,reviewer=$4,version=focus_reviews.version+1,reviewed_at=now() WHERE focus_reviews.family_id=$family",
        [id, b.factor, seconds, a.actor_name],
      );
      await q.query("UPDATE savings_wallet SET seconds=seconds+$1 WHERE family_id=$family", [
        delta,
      ]);
      await record(
        q,
        previous ? "correct" : "review",
        delta,
        previous
          ? `纠正复评：${b.reason}`
          : `${["本次不存入", "一半存入", "全额存入"][b.factor]} · 专注复评`,
        a.actor_name,
      );
      await audit(q, a, previous ? "纠正专注复评" : "专注复评", id, {
        ...b,
        seconds,
        delta,
      });
      return { ok: true };
    }),
  );
  app.post("/api/savings/request", (req: any) =>
    mutate(req, false, async (q: Queryable, a: any) => {
      const cfg = await savingsConfig(q);
      if (!cfg.enabled) fail("时间储蓄罐已关闭", 403);
      const b = z
        .object({
          kind: z.enum(["redeem", "deposit", "renew", "withdraw"]),
          minutes: z.union([z.literal(30), z.literal(60), z.literal(90)]).default(30),
          game_minutes: z.union([z.literal(5), z.literal(10), z.literal(15)]).default(5),
          term_id: z.string().uuid().optional(),
        })
        .parse(req.body);
      const { kind } = b;
      if ((kind === "deposit" || kind === "renew") && !cfg.termEnabled)
        fail("定期存款玩法已关闭", 403);
      if (
        await one(q, "SELECT id FROM savings_requests WHERE family_id=$family AND status='pending'")
      )
        fail("已有一项申请，等家长处理后再来");
      const s = await savingsState(q, false);
      let targetTerm: any = null;
      let principal: number | null = null;
      let rewardMinutes: number | null = null;
      if (kind === "redeem") {
        const focusSeconds = b.game_minutes * cfg.exchangeRatio * 60;
        if (s.weeklyRemaining < b.game_minutes)
          fail(`本周剩余${cfg.rewardLabel}额度不足（仅剩 ${s.weeklyRemaining} 分钟）`);
        if (s.seconds < focusSeconds) {
          const error = gameRequestError(
            s.seconds,
            s.weeklyRemaining,
            cfg.exchangeRatio,
            cfg.rewardLabel,
            cfg.weeklyLimit,
            b.game_minutes,
          );
          if (error) fail(error);
        }
        principal = focusSeconds;
        rewardMinutes = b.game_minutes;
      }
      if (kind === "deposit") {
        principal = b.minutes * 60;
        if (s.terms.length >= 3) fail("同时最多只能存入 3 笔定期");
        if (s.seconds < principal)
          fail(`需要 ${b.minutes} 分钟可用专注时间才能存入`);
      }
      if (["renew", "withdraw"].includes(kind)) {
        targetTerm = b.term_id
          ? s.terms.find((t: any) => t.id === b.term_id)
          : s.terms.length === 1
            ? s.terms[0]
            : null;
        if (!targetTerm) fail(s.terms.length ? "请指定要操作的定期" : "当前没有定期");
        if (kind === "renew" && targetTerm.status !== "matured")
          fail("到期后才能全部续存");
        if (
          kind === "withdraw" &&
          targetTerm.status === "active" &&
          a.role !== "parent"
        )
          fail("提前取出请家长操作", 403);
      }
      const id = randomUUID();
      await q.query(
        "INSERT INTO savings_requests(family_id,id,kind,term_id,term_version,principal,reward_minutes) VALUES($family,$1,$2,$3,$4,$5,$6)",
        [id, kind, targetTerm?.id || null, targetTerm?.version || null, principal, rewardMinutes],
      );
      await audit(q, a, "申请储蓄操作", id, {
        kind,
        ...(kind === "redeem" ? { game_minutes: b.game_minutes, ratio: cfg.exchangeRatio } : {}),
        ...(kind === "deposit" ? { minutes: b.minutes } : {}),
        ...(targetTerm ? { term_id: targetTerm.id } : {}),
      });
      return { ok: true };
    }),
  );
  // Child self-service for term savings: deposit, matured renew, and matured withdraw.
  // Early withdrawal of an active term and reward time redemption still require parent approval.
  app.post("/api/savings/child-term", (req: any) =>
    mutate(req, false, async (q: Queryable, a: any) => {
      const cfg = await savingsConfig(q);
      if (!cfg.enabled) fail("时间储蓄罐已关闭", 403);
      const b = z
        .object({
          kind: z.enum(["deposit", "renew", "withdraw"]),
          minutes: z.union([z.literal(30), z.literal(60), z.literal(90)]).default(30),
          term_id: z.string().uuid().optional(),
        })
        .parse(req.body);
      if ((b.kind === "deposit" || b.kind === "renew") && !cfg.termEnabled)
        fail("定期存款玩法已关闭", 403);
      const s = await savingsState(q, false);
      if (b.kind === "deposit") {
        const principal = b.minutes * 60;
        if (s.terms.length >= 3) fail("同时最多只能存入 3 笔定期");
        if (s.seconds < principal)
          fail(`可用专注时间不足，需要 ${b.minutes} 分钟才能存入`);
        const id = randomUUID();
        await q.query(
          "UPDATE savings_wallet SET seconds=seconds-$1 WHERE family_id=$family",
          [principal],
        );
        await q.query(
          "INSERT INTO savings_terms(family_id,id,principal,status,started_at,matures_at) VALUES($family,$1,$2,'active',now(),now()+($3::int * interval '1 day'))",
          [id, principal, cfg.termDays],
        );
        await record(q, "deposit", -principal, `存入${b.minutes}分钟，冻结${cfg.termDays}天`, a.actor_name);
        await audit(q, a, "存入定期", id, { minutes: b.minutes, termDays: cfg.termDays });
        return { ok: true };
      }
      const term = b.term_id
        ? s.terms.find((t: any) => t.id === b.term_id)
        : s.terms.length === 1
          ? s.terms[0]
          : null;
      if (!term) fail("目标定期不存在或已结束");
      if (term.status !== "matured")
        fail(
          b.kind === "renew"
            ? "到期后才能全部续存"
            : "定期尚未到期，提前取出请由家长操作",
          b.kind === "withdraw" ? 403 : 409,
        );
      if (b.kind === "renew") {
        if (term.principal > Number.MAX_SAFE_INTEGER / 2)
          fail("余额过大，请取回后处理");
        await q.query(
          "UPDATE savings_terms SET principal=principal*2,status='active',started_at=now(),matures_at=now()+($2::int * interval '1 day'),rounds=rounds+1,version=version+1 WHERE family_id=$family AND id=$1",
          [term.id, cfg.termDays],
        );
        await record(q, "renew", term.principal * 2, `本息全部续存${cfg.termDays}天`, a.actor_name);
        await audit(q, a, "到期续存定期", term.id, { principal: term.principal * 2, termDays: cfg.termDays });
        return { ok: true };
      }
      const returned = term.principal * 2;
      await q.query(
        "UPDATE savings_wallet SET seconds=seconds+$1 WHERE family_id=$family",
        [returned],
      );
      await q.query(
        "UPDATE savings_terms SET status='closed',version=version+1 WHERE family_id=$family AND id=$1",
        [term.id],
      );
      await record(q, "withdraw", returned, "取回到期本息", a.actor_name);
      await audit(q, a, "取回到期定期", term.id, { returned });
      return { ok: true };
    }),
  );
  app.post("/api/savings/parent-action", (req: any) =>
    mutate(req, true, async (q: Queryable, a: any) => {
      const cfg = await savingsConfig(q);
      if (!cfg.enabled) fail("时间储蓄罐已关闭，请在设置中开启后再操作", 403);
      const b = z
        .object({
          kind: z.enum(["redeem", "deposit", "renew", "withdraw"]),
          minutes: z.union([z.literal(30), z.literal(60), z.literal(90)]).default(30),
          game_minutes: z.union([z.literal(5), z.literal(10), z.literal(15)]).default(5),
          term_id: z.string().uuid().optional(),
        })
        .parse(req.body);
      if ((b.kind === "deposit" || b.kind === "renew") && !cfg.termEnabled)
        fail("定期存款玩法已关闭", 403);
      const s = await savingsState(q, false);
      if (s.pending.length > 0) fail("请先处理孩子的待确认申请，再进行代操作");
      const id = randomUUID();
      if (b.kind === "redeem") {
        const focusSeconds = b.game_minutes * cfg.exchangeRatio * 60;
        if (s.weeklyRemaining < b.game_minutes)
          fail(`本周剩余${cfg.rewardLabel}额度不足（仅剩 ${s.weeklyRemaining} 分钟）`);
        if (s.seconds < focusSeconds)
          fail(`可用专注时间不足，兑换 ${b.game_minutes} 分钟${cfg.rewardLabel}需要 ${b.game_minutes * cfg.exchangeRatio} 分钟专注时间`);
        await q.query(
          "UPDATE savings_wallet SET seconds=seconds-$1 WHERE family_id=$family",
          [focusSeconds],
        );
        await q.query(
          "INSERT INTO savings_requests(family_id,id,kind,principal,reward_minutes,status,decided_at,decided_by) VALUES($family,$1,'redeem',$2,$3,'approved',now(),$4)",
          [id, focusSeconds, b.game_minutes, a.actor_name],
        );
        await record(q, "redeem", -focusSeconds, `家长代兑换${b.game_minutes}分钟${cfg.rewardLabel}`, a.actor_name);
        await audit(q, a, "家长代兑换时间", id, { game_minutes: b.game_minutes, focusSeconds, rewardLabel: cfg.rewardLabel });
        return { ok: true };
      }
      if (b.kind === "deposit") {
        const principal = b.minutes * 60;
        if (s.terms.length >= 3) fail("同时最多只能存入 3 笔定期");
        if (s.seconds < principal)
          fail(`可用专注时间不足，需要 ${b.minutes} 分钟才能存入`);
        await q.query(
          "UPDATE savings_wallet SET seconds=seconds-$1 WHERE family_id=$family",
          [principal],
        );
        await q.query(
          "INSERT INTO savings_terms(family_id,id,principal,status,started_at,matures_at) VALUES($family,$1,$2,'active',now(),now()+($3::int * interval '1 day'))",
          [id, principal, cfg.termDays],
        );
        await record(q, "deposit", -principal, `家长代存${b.minutes}分钟，冻结${cfg.termDays}天`, a.actor_name);
        await audit(q, a, "家长代存定期", id, { minutes: b.minutes, termDays: cfg.termDays });
        return { ok: true };
      }
      const term = b.term_id
        ? s.terms.find((t: any) => t.id === b.term_id)
        : s.terms.length === 1
          ? s.terms[0]
          : null;
      if (!term) fail("目标定期不存在或已结束");
      if (b.kind === "renew") {
        if (term.status !== "matured") fail("定期尚未到期");
        if (term.principal > Number.MAX_SAFE_INTEGER / 2)
          fail("余额过大，请取回后处理");
        await q.query(
          "UPDATE savings_terms SET principal=principal*2,status='active',started_at=now(),matures_at=now()+($2::int * interval '1 day'),rounds=rounds+1,version=version+1 WHERE family_id=$family AND id=$1",
          [term.id, cfg.termDays],
        );
        await record(q, "renew", term.principal * 2, `家长代办本息全部续存${cfg.termDays}天`, a.actor_name);
        await audit(q, a, "家长代办续存", term.id, { principal: term.principal * 2, termDays: cfg.termDays });
        return { ok: true };
      }
      const returned = term.principal * (term.status === "matured" ? 2 : 1);
      await q.query(
        "UPDATE savings_wallet SET seconds=seconds+$1 WHERE family_id=$family",
        [returned],
      );
      await q.query(
        "UPDATE savings_terms SET status='closed',version=version+1 WHERE family_id=$family AND id=$1",
        [term.id],
      );
      await record(
        q,
        "withdraw",
        returned,
        term.status === "matured"
          ? "家长代办取回到期本息"
          : "家长提前取回本期本金，不发本期奖励",
        a.actor_name,
      );
      await audit(q, a, "家长代办取回定期", term.id, { returned, matured: term.status === "matured" });
      return { ok: true };
    }),
  );
  app.post("/api/savings/requests/:id/:decision", (req: any) =>
    mutate(req, true, async (q: Queryable, a: any) => {
      const cfg = await savingsConfig(q);
      if (!cfg.enabled) fail("时间储蓄罐已关闭，请在设置中开启后再操作", 403);
      const id = z.string().uuid().parse(req.params.id),
        decision = z.enum(["approve", "reject"]).parse(req.params.decision);
      const r = await one(q, "SELECT * FROM savings_requests WHERE family_id=$family AND id=$1", [
        id,
      ]);
      if (!r || r.status !== "pending") fail("申请已处理或不存在");
      if (decision === "approve") {
        const s = await savingsState(q, false);
        const term = r.term_id ? s.terms.find((t: any) => t.id === r.term_id) : s.term;
        if (
          ["renew", "withdraw"].includes(r.kind) &&
          (!term || term.id !== r.term_id || term.version !== r.term_version)
        )
          fail("定期状态已变化，请拒绝旧申请后重新申请");
        if (r.kind === "redeem") {
          const focusSeconds = Number(r.principal || 1800);
          const gameMinutes = Number(
            r.reward_minutes || Math.max(1, Math.round(focusSeconds / 360)),
          );
          if (s.seconds < focusSeconds || s.weeklyRemaining < gameMinutes)
            fail(`可用余额或本周${cfg.rewardLabel}额度不足`);
          await q.query(
            "UPDATE savings_wallet SET seconds=seconds-$1 WHERE family_id=$family",
            [focusSeconds],
          );
          await record(q, "redeem", -focusSeconds, `兑换${gameMinutes}分钟${cfg.rewardLabel}`, a.actor_name);
        } else if (r.kind === "deposit") {
          if (!cfg.termEnabled) fail("定期存款玩法已关闭", 403);
          const principal = Number(r.principal || 1800);
          if (s.terms.length >= 3) fail("同时最多只能存入 3 笔定期");
          if (s.seconds < principal) fail("可用余额不足，无法存入");
          await q.query(
            "UPDATE savings_wallet SET seconds=seconds-$1 WHERE family_id=$family",
            [principal],
          );
          await q.query(
            "INSERT INTO savings_terms(family_id,id,principal,status,started_at,matures_at) VALUES($family,$1,$2,'active',now(),now()+($3::int * interval '1 day'))",
            [randomUUID(), principal, cfg.termDays],
          );
          await record(
            q,
            "deposit",
            -principal,
            `存入${Math.floor(principal / 60)}分钟，冻结${cfg.termDays}天`,
            a.actor_name,
          );
        } else if (r.kind === "renew") {
          if (!cfg.termEnabled) fail("定期存款玩法已关闭", 403);
          if (term.status !== "matured") fail("定期尚未到期");
          if (term.principal > Number.MAX_SAFE_INTEGER / 2)
            fail("余额过大，请取回后处理");
          await q.query(
            "UPDATE savings_terms SET principal=principal*2,status='active',started_at=now(),matures_at=now()+($2::int * interval '1 day'),rounds=rounds+1,version=version+1 WHERE family_id=$family AND id=$1",
            [term.id, cfg.termDays],
          );
          await record(
            q,
            "renew",
            term.principal * 2,
            `本息全部续存${cfg.termDays}天`,
            a.actor_name,
          );
        } else {
          const returned = term.principal * (term.status === "matured" ? 2 : 1);
          await q.query(
            "UPDATE savings_wallet SET seconds=seconds+$1 WHERE family_id=$family",
            [returned],
          );
          await q.query(
            "UPDATE savings_terms SET status='closed',version=version+1 WHERE family_id=$family AND id=$1",
            [term.id],
          );
          await record(
            q,
            "withdraw",
            returned,
            term.status === "matured"
              ? "取回到期本息"
              : "提前取回本期本金，不发本期奖励",
            a.actor_name,
          );
        }
      }
      await q.query(
        "UPDATE savings_requests SET status=$2,decided_at=now(),decided_by=$3 WHERE family_id=$family AND id=$1",
        [id, decision === "approve" ? "approved" : "rejected", a.actor_name],
      );
      await audit(
        q,
        a,
        decision === "approve" ? "确认储蓄操作" : "拒绝储蓄操作",
        id,
        { kind: r.kind },
      );
      return { ok: true };
    }),
  );
}
