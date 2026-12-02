import { gameRequestError } from "../shared/redemption.js";
import { randomUUID } from "node:crypto";
import type { Queryable } from "./db.js";
import { z } from "zod";
const one = async (q: Queryable, s: string, v: any[] = []) =>
  (await q.query(s, v)).rows[0];
const fail = (message: string, statusCode = 409): never => {
  throw Object.assign(new Error(message), { statusCode });
};
const DAY = 86400000;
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
    "INSERT INTO savings_history(id,kind,seconds,description,actor) VALUES($1,$2,$3,$4,$5)",
    [randomUUID(), kind, seconds, description, actor],
  );
}
export async function settleSavings(q: Queryable) {
  const term = await one(
    q,
    "SELECT * FROM savings_terms WHERE status='active' AND matures_at<=now()",
  );
  if (!term) return;
  await q.query(
    "UPDATE savings_terms SET status='matured',version=version+1 WHERE id=$1",
    [term.id],
  );
  await record(
    q,
    "mature",
    Number(term.principal),
    "定期到期，本期本金翻倍",
    "系统",
  );
  await q.query("UPDATE families SET revision=revision+1 WHERE id=1");
}
export async function savingsState(q: Queryable, parent: boolean) {
  const wallet = await one(q, "SELECT seconds FROM savings_wallet WHERE id=1");
  const term = await one(
    q,
    "SELECT * FROM savings_terms WHERE status<>'closed'",
  );
  const used = await one(
    q,
    "SELECT count(*)::int AS count FROM savings_requests WHERE kind='redeem' AND status='approved' AND decided_at >= $1",
    [weekStart()],
  );
  const reviews = (
    await q.query(
      `SELECT f.id,f.status,f.duration_seconds,f.remaining_seconds,f.started_at,t.title,r.factor,r.seconds,r.reviewer,r.version AS review_version FROM focus_sessions f LEFT JOIN tasks t ON t.id=f.task_id LEFT JOIN focus_reviews r ON r.focus_id=f.id WHERE f.kind='focus' AND (f.status IN ('finished','abandoned') OR (f.status='running' AND f.deadline_at<=now())) AND (f.duration_seconds-f.remaining_seconds>0 OR f.status='running') ORDER BY (r.focus_id IS NULL) DESC,f.started_at DESC LIMIT 100`,
    )
  ).rows.map((r) => ({
    ...r,
    elapsed:
      r.status === "running"
        ? r.duration_seconds
        : r.duration_seconds - r.remaining_seconds,
  }));
  return {
    seconds: Number(wallet.seconds),
    term: term ? { ...term, principal: Number(term.principal) } : null,
    weeklyRemaining: Math.max(0, 30 - used.count * 5),
    pending: (
      await q.query(
        "SELECT * FROM savings_requests WHERE status='pending' ORDER BY created_at",
      )
    ).rows,
    history: (
      await q.query(
        "SELECT * FROM savings_history ORDER BY created_at DESC LIMIT 100",
      )
    ).rows,
    reviews: parent ? reviews : undefined,
    pendingReviews: reviews.filter((r) => r.factor === null).length,
  };
}
export function registerSavings(app: any, mutate: any, audit: any) {
  app.post("/api/savings/review/:id", (req: any) =>
    mutate(req, true, async (q: Queryable, a: any) => {
      const id = z.string().uuid().parse(req.params.id);
      const b = z
        .object({
          factor: z.number().int().min(0).max(2),
          version: z.number().int().min(0),
          reason: z.string().trim().max(200).default(""),
        })
        .parse(req.body);
      const f = await one(q, "SELECT * FROM focus_sessions WHERE id=$1", [id]);
      if (!f || f.kind !== "focus") fail("没有这段专注记录", 404);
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
        "SELECT * FROM focus_reviews WHERE focus_id=$1",
        [id],
      );
      if ((previous?.version || 0) !== b.version)
        fail("这段已被另一位家长处理，请刷新后查看");
      if (previous && !b.reason) fail("纠正复评时请填写原因", 400);
      const seconds = Math.floor((elapsed * b.factor) / 2),
        delta = seconds - Number(previous?.seconds || 0);
      const wallet = await one(
        q,
        "SELECT seconds FROM savings_wallet WHERE id=1",
      );
      if (Number(wallet.seconds) + delta < 0)
        fail(
          "可用专注余额不足以纠正，请先取回定期；已兑换的游戏时间需先与孩子核对",
        );
      await q.query(
        "INSERT INTO focus_reviews(focus_id,factor,seconds,reviewer) VALUES($1,$2,$3,$4) ON CONFLICT(focus_id) DO UPDATE SET factor=$2,seconds=$3,reviewer=$4,version=focus_reviews.version+1,reviewed_at=now()",
        [id, b.factor, seconds, a.actor_name],
      );
      await q.query("UPDATE savings_wallet SET seconds=seconds+$1 WHERE id=1", [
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
      const kind = z
        .enum(["redeem", "deposit", "renew", "withdraw"])
        .parse(req.body.kind);
      if (
        await one(q, "SELECT id FROM savings_requests WHERE status='pending'")
      )
        fail("已有一项申请，等家长处理后再来");
      const s = await savingsState(q, false);
      if (kind === "redeem") {
        const error = gameRequestError(s.seconds, s.weeklyRemaining);
        if (error) fail(error);
      }
      if (kind === "deposit" && (s.seconds < 1800 || s.term))
        fail("需要30分钟可用余额，并且当前没有定期");
      if (["renew", "withdraw"].includes(kind) && !s.term) fail("当前没有定期");
      if (kind === "renew" && s.term.status !== "matured")
        fail("到期后才能全部续存");
      if (
        kind === "withdraw" &&
        s.term.status === "active" &&
        a.role !== "parent"
      )
        fail("提前取出请家长操作", 403);
      const id = randomUUID();
      await q.query(
        "INSERT INTO savings_requests(id,kind,term_id,term_version) VALUES($1,$2,$3,$4)",
        [id, kind, s.term?.id || null, s.term?.version || null],
      );
      await audit(q, a, "申请储蓄操作", id, { kind });
      return { ok: true };
    }),
  );
  app.post("/api/savings/requests/:id/:decision", (req: any) =>
    mutate(req, true, async (q: Queryable, a: any) => {
      const id = z.string().uuid().parse(req.params.id),
        decision = z.enum(["approve", "reject"]).parse(req.params.decision);
      const r = await one(q, "SELECT * FROM savings_requests WHERE id=$1", [
        id,
      ]);
      if (!r || r.status !== "pending") fail("申请已处理或不存在");
      if (decision === "approve") {
        const s = await savingsState(q, false),
          term = s.term;
        if (
          ["renew", "withdraw"].includes(r.kind) &&
          (!term || term.id !== r.term_id || term.version !== r.term_version)
        )
          fail("定期状态已变化，请拒绝旧申请后重新申请");
        if (r.kind === "redeem") {
          if (s.seconds < 1800 || s.weeklyRemaining < 5)
            fail("可用余额或本周游戏额度不足");
          await q.query(
            "UPDATE savings_wallet SET seconds=seconds-1800 WHERE id=1",
          );
          await record(q, "redeem", -1800, "兑换5分钟游戏时间", a.actor_name);
        } else if (r.kind === "deposit") {
          if (s.seconds < 1800 || term) fail("余额不足或已有定期");
          await q.query(
            "UPDATE savings_wallet SET seconds=seconds-1800 WHERE id=1",
          );
          await q.query(
            "INSERT INTO savings_terms(id,principal,status,started_at,matures_at) VALUES($1,1800,'active',now(),now()+interval '30 days')",
            [randomUUID()],
          );
          await record(
            q,
            "deposit",
            -1800,
            "存入30分钟，冻结30天",
            a.actor_name,
          );
        } else if (r.kind === "renew") {
          if (term.status !== "matured") fail("定期尚未到期");
          if (term.principal > Number.MAX_SAFE_INTEGER / 2)
            fail("余额过大，请取回后处理");
          await q.query(
            "UPDATE savings_terms SET principal=principal*2,status='active',started_at=now(),matures_at=now()+interval '30 days',rounds=rounds+1,version=version+1 WHERE id=$1",
            [term.id],
          );
          await record(
            q,
            "renew",
            term.principal * 2,
            "本息全部续存30天",
            a.actor_name,
          );
        } else {
          const returned = term.principal * (term.status === "matured" ? 2 : 1);
          await q.query(
            "UPDATE savings_wallet SET seconds=seconds+$1 WHERE id=1",
            [returned],
          );
          await q.query(
            "UPDATE savings_terms SET status='closed',version=version+1 WHERE id=$1",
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
        "UPDATE savings_requests SET status=$2,decided_at=now(),decided_by=$3 WHERE id=$1",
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
