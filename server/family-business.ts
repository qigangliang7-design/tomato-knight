// Staged routes: integrate only after timer, savings, sync and exports are scoped.
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import type { Database, Queryable } from "./db.js";
import { familyContext, familyFail as fail } from "./family-context.js";
import { settleSavings } from "./family-savings.js";
import { rewardRequestError } from "../shared/redemption.js";
const uuid = z.string().uuid();
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (s) =>
      !isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s,
    "日期无效",
  );
const day = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
const one = async (q: Queryable, sql: string, args: any[] = []) =>
  (await q.query(sql, args)).rows[0];
const taskInput = z.object({
  title: z.string().trim().min(1).max(80),
  category: z.enum(["学习", "生活", "自理", "其他"]),
  icon: z.string().max(12).default("📝"),
  description: z.string().max(500).default(""),
  scheduled_date: date,
  suggested_start_time: z
    .string()
    .regex(/^(|([01]\d|2[0-3]):[0-5]\d)$/)
    .default(""),
  estimated_seconds: z.number().int().min(60).max(7200),
  points: z.number().int().min(0).max(200),
  sort_order: z.number().int().min(0).max(999).default(0),
});
const rewardInput = z.object({
  title: z.string().trim().min(1).max(80),
  description: z.string().max(500).default(""),
  cost: z.number().int().min(1).max(100000),
  active: z.boolean().default(true),
  icon: z.string().trim().max(32).default(""),
});
export function registerFamilyBusiness(app: FastifyInstance, db: Database) {
  const { read, mutate, audit } = familyContext(db);
  async function points(
    q: Queryable,
    amount: number,
    kind: string,
    source: string,
    description: string,
    businessDate = day(),
  ) {
    await q.query(
      "INSERT INTO ledger(family_id,id,amount,kind,source_id,business_date,description) VALUES($family,$1,$2,$3,$4,$5,$6)",
      [randomUUID(), amount, kind, source, businessDate, description],
    );
    await q.query("UPDATE families SET balance=balance+$1 WHERE id=$family", [
      amount,
    ]);
  }
  app.post("/api/bonus", async (req) =>
    mutate(req, true, async (q, a) => {
      const b = z
        .object({
          amount: z.number().int().min(1).max(200),
          reason: z.string().trim().min(1).max(200),
        })
        .parse(req.body);
      const id = randomUUID();
      await points(
        q,
        b.amount,
        "bonus",
        id,
        `${a.actor_name}额外奖励：${b.reason}`,
      );
      await audit(q, a, "额外奖励积分", id, b);
      return { ok: true };
    }),
  );
  app.post("/api/bonus/:id/revoke", async (req: any) =>
    mutate(req, true, async (q, a) => {
      const id = uuid.parse(req.params.id);
      const b = z
        .object({ reason: z.string().trim().min(1).max(200) })
        .parse(req.body);
      const original = await one(
        q,
        "SELECT * FROM ledger WHERE family_id=$family AND source_id=$1 AND kind='bonus'",
        [id],
      );
      if (!original) fail("奖励不存在", 404);
      if (
        await one(
          q,
          "SELECT id FROM ledger WHERE family_id=$family AND source_id=$1 AND kind='bonus_reversal'",
          [id],
        )
      )
        fail("这笔奖励已经撤销", 409);
      const family = await one(q, "SELECT balance FROM families WHERE id=$family");
      if (family.balance < original.amount)
        fail("积分已使用，余额不足以撤销；请先处理相关兑换", 409);
      await points(
        q,
        -original.amount,
        "bonus_reversal",
        id,
        `${a.actor_name}撤销额外奖励：${b.reason}`,
        original.business_date,
      );
      await audit(q, a, "撤销额外奖励", id, {
        ...b,
        amount: original.amount,
        original: original.description,
      });
      return { ok: true };
    }),
  );
  app.post("/api/tasks", (req) =>
    mutate(req, true, async (q, a) => {
      const t = taskInput.parse(req.body),
        id = randomUUID();
      await q.query(
        "INSERT INTO tasks(family_id,id,title,category,icon,description,scheduled_date,suggested_start_time,estimated_seconds,points,sort_order) VALUES($family,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
        [
          id,
          t.title,
          t.category,
          t.icon,
          t.description,
          t.scheduled_date,
          t.suggested_start_time,
          t.estimated_seconds,
          t.points,
          t.sort_order,
        ],
      );
      await audit(q, a, "创建任务", id, t);
      return { id };
    }),
  );
  app.post("/api/tasks/copy", (req) =>
    mutate(req, true, async (q, a) => {
      const b = z.object({ from: date, to: date }).parse(req.body);
      if (b.from === b.to) fail("请选择不同日期");
      const ts = (
        await q.query(
          "SELECT *,scheduled_date::text FROM tasks WHERE family_id=$family AND scheduled_date=$1 AND status<>'cancelled'",
          [b.from],
        )
      ).rows;
      for (const t of ts)
        await q.query(
          "INSERT INTO tasks(family_id,id,title,category,icon,description,scheduled_date,suggested_start_time,estimated_seconds,points,sort_order) VALUES($family,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
          [
            randomUUID(),
            t.title,
            t.category,
            t.icon,
            t.description,
            b.to,
            t.suggested_start_time,
            t.estimated_seconds,
            t.points,
            t.sort_order,
          ],
        );
      await audit(q, a, "复制任务", b.to, b);
      return { count: ts.length };
    }),
  );
  app.post("/api/tasks/:id/edit", (req) =>
    mutate(req, true, async (q, a) => {
      const b = z
          .object({ version: z.number().int() })
          .and(taskInput)
          .parse(req.body),
        id = uuid.parse((req.params as any).id);
      const old = await one(
        q,
        "SELECT *,scheduled_date::text FROM tasks WHERE family_id=$family AND id=$1",
        [id],
      );
      if (!old) fail("任务不存在", 404);
      if (old.version !== b.version) fail("任务已被修改，请刷新后重试", 409);
      if (old.status !== "todo") fail("只能修改尚未完成的任务");
      await q.query(
        "UPDATE tasks SET title=$2,category=$3,icon=$4,description=$5,scheduled_date=$6,suggested_start_time=$7,estimated_seconds=$8,points=$9,sort_order=$10,version=version+1 WHERE family_id=$family AND id=$1",
        [
          id,
          b.title,
          b.category,
          b.icon,
          b.description,
          b.scheduled_date,
          b.suggested_start_time,
          b.estimated_seconds,
          b.points,
          b.sort_order,
        ],
      );
      await audit(q, a, "修改任务", id, { before: old, after: b });
      return { ok: true };
    }),
  );
  app.post("/api/tasks/:id/cancel", (req) =>
    mutate(req, true, async (q, a) => {
      const id = uuid.parse((req.params as any).id),
        b = z.object({ version: z.number().int() }).parse(req.body);
      const old = await one(
        q,
        "SELECT *,scheduled_date::text FROM tasks WHERE family_id=$family AND id=$1",
        [id],
      );
      if (!old || old.version !== b.version)
        fail("任务已变化，请刷新后重试", 409);
      if (old.status === "completed") fail("请先纠正完成记录，再取消任务");
      await q.query(
        "UPDATE tasks SET status='cancelled',version=version+1 WHERE family_id=$family AND id=$1",
        [id],
      );
      await q.query(
        "UPDATE focus_sessions SET remaining_seconds=CASE WHEN status='running' THEN greatest(0,ceil(extract(epoch FROM (deadline_at-now()))))::int ELSE remaining_seconds END,status='paused',deadline_at=NULL,version=version+1 WHERE family_id=$family AND task_id=$1 AND status IN ('running','paused')",
        [id],
      );
      await audit(q, a, "取消任务", id, old);
      return { ok: true };
    }),
  );
  app.post("/api/tasks/:id/complete", (req) =>
    mutate(req, false, async (q, a) => {
      const id = uuid.parse((req.params as any).id),
        b = z
          .object({
            version: z.number().int(),
            client_occurred_at: z.string().datetime().optional(),
          })
          .parse(req.body),
        t = await one(
          q,
          "SELECT *,scheduled_date::text FROM tasks WHERE family_id=$family AND id=$1",
          [id],
        );
      if (!t) fail("任务不存在", 404);
      if (t.status === "completed") return { ok: true, alreadyCompleted: true };
      if (t.version !== b.version || t.status === "cancelled")
        fail("任务计划有变化，请家长确认后重新操作", 409);
      if (String(t.scheduled_date).slice(0, 10) > day())
        fail("还没到这个任务的日期");
      const c = await one(
        q,
        "SELECT *,award_date::text FROM completions WHERE family_id=$family AND task_id=$1",
        [id],
      );
      let awarded = 0;
      if (c) {
        awarded = c.awarded_points;
        await q.query(
          "UPDATE completions SET reversed=false,completed_at=now() WHERE family_id=$family AND id=$1",
          [c.id],
        );
        await points(
          q,
          awarded,
          "restore",
          c.id,
          "恢复完成：" + t.title,
          c.award_date,
        );
      } else {
        const f = await one(q, "SELECT * FROM families WHERE id=$family"),
          earned = await one(
            q,
            "SELECT COALESCE(sum(awarded_points),0)::int AS n FROM completions WHERE family_id=$family AND award_date=$1",
            [day()],
          );
        awarded = Math.max(0, Math.min(t.points, f.daily_cap - earned.n));
        const cid = randomUUID();
        await q.query(
          "INSERT INTO completions(family_id,id,task_id,awarded_points,award_date,client_occurred_at) VALUES($family,$1,$2,$3,$4,$5)",
          [cid, id, awarded, day(), b.client_occurred_at || null],
        );
        await points(q, awarded, "task", cid, "完成：" + t.title);
      }
      await q.query(
        "UPDATE tasks SET status='completed',version=version+1 WHERE family_id=$family AND id=$1",
        [id],
      );
      await q.query(
        "UPDATE focus_sessions SET status='finished',ended_at=now(),remaining_seconds=CASE WHEN status='running' THEN greatest(0,ceil(extract(epoch FROM (deadline_at-now()))))::int ELSE remaining_seconds END,version=version+1 WHERE family_id=$family AND task_id=$1 AND status IN ('running','paused')",
        [id],
      );
      await settleSavings(q);
      await audit(q, a, "完成任务", id, { awarded });
      return { ok: true, awarded };
    }),
  );
  app.post("/api/tasks/:id/undo", (req) =>
    mutate(req, true, async (q, a) => {
      const id = uuid.parse((req.params as any).id),
        b = z
          .object({ reason: z.string().trim().min(1).max(300) })
          .parse(req.body),
        c = await one(
          q,
          "SELECT *,award_date::text FROM completions WHERE family_id=$family AND task_id=$1",
          [id],
        );
      if (!c || c.reversed) fail("没有可以纠正的完成记录", 409);
      await q.query("UPDATE completions SET reversed=true WHERE family_id=$family AND id=$1", [c.id]);
      await q.query(
        "UPDATE tasks SET status='todo',version=version+1 WHERE family_id=$family AND id=$1",
        [id],
      );
      await points(
        q,
        -c.awarded_points,
        "correction",
        c.id,
        "纠正误完成：" + b.reason,
        c.award_date,
      );
      await audit(q, a, "纠正误完成", id, b);
      return { ok: true };
    }),
  );
  app.post("/api/rewards", (req) =>
    mutate(req, true, async (q, a) => {
      const b = rewardInput.parse(req.body),
        id = randomUUID();
      await q.query(
        "INSERT INTO rewards(family_id,id,title,description,cost,active,icon) VALUES($family,$1,$2,$3,$4,$5,$6)",
        [id, b.title, b.description, b.cost, b.active, b.icon],
      );
      await audit(q, a, "创建奖励", id, b);
      return { id };
    }),
  );
  app.post("/api/rewards/:id/edit", (req) =>
    mutate(req, true, async (q, a) => {
      const b = rewardInput
          .and(z.object({ version: z.number().int() }))
          .parse(req.body),
        id = uuid.parse((req.params as any).id),
        r = await one(q, "SELECT * FROM rewards WHERE family_id=$family AND id=$1", [id]);
      if (!r || r.version !== b.version) fail("奖励已变化，请刷新", 409);
      await q.query(
        "UPDATE rewards SET title=$2,description=$3,cost=$4,active=$5,icon=$6,version=version+1 WHERE family_id=$family AND id=$1",
        [id, b.title, b.description, b.cost, b.active, b.icon],
      );
      await audit(q, a, "修改奖励", id, { before: r, after: b });
      return { ok: true };
    }),
  );
  app.post("/api/rewards/:id/request", (req) =>
    mutate(req, false, async (q, a) => {
      const id = uuid.parse((req.params as any).id),
        r = await one(q, "SELECT * FROM rewards WHERE family_id=$family AND id=$1 AND active=true", [
          id,
        ]);
      if (!r) fail("奖励已下架", 409);
      const pending = await one(
        q,
        "SELECT id FROM redemptions WHERE family_id=$family AND reward_id=$1 AND status='pending'",
        [id],
      );
      if (pending) return pending;
      const family = await one(q, "SELECT balance FROM families WHERE id=$family");
      const error = rewardRequestError(Number(family.balance), Number(r.cost));
      if (error) fail(error, 409);
      const rid = randomUUID();
      await q.query(
        "INSERT INTO redemptions(family_id,id,reward_id,title,cost,reward_version,status) VALUES($family,$1,$2,$3,$4,$5,'pending')",
        [rid, id, r.title, r.cost, r.version],
      );
      await audit(q, a, "申请兑换", rid, { title: r.title });
      return { id: rid };
    }),
  );
  app.post("/api/redemptions/:id/:action", (req) =>
    mutate(req, true, async (q, a) => {
      const id = uuid.parse((req.params as any).id),
        action = z
          .enum(["confirm", "reject", "refund"])
          .parse((req.params as any).action),
        r = await one(q, "SELECT * FROM redemptions WHERE family_id=$family AND id=$1", [id]);
      if (!r) fail("申请不存在", 404);
      if (action === "confirm") {
        if (r.status !== "pending") fail("此申请已处理", 409);
        const reward = await one(q, "SELECT * FROM rewards WHERE family_id=$family AND id=$1", [
          r.reward_id,
        ]);
        if (!reward.active || reward.version !== r.reward_version)
          fail("奖励内容或价格已变，请拒绝旧申请后重新申请", 409);
        const f = await one(q, "SELECT balance FROM families WHERE id=$family");
        if (f.balance < r.cost) fail("积分不足，暂时不能兑换", 409);
        await points(q, -r.cost, "redeem", id, "兑换：" + r.title);
        await q.query(
          "UPDATE redemptions SET status='confirmed',confirmed_at=now() WHERE family_id=$family AND id=$1",
          [id],
        );
      } else if (action === "refund") {
        if (r.status !== "confirmed") fail("此兑换不能退款", 409);
        const reason = z
          .string()
          .trim()
          .min(1)
          .max(300)
          .parse((req.body as any).reason);
        await points(
          q,
          r.cost,
          "refund",
          id,
          "兑换退回：" + r.title + "；" + reason,
        );
        await q.query("UPDATE redemptions SET status='refunded' WHERE family_id=$family AND id=$1", [
          id,
        ]);
      } else {
        if (r.status !== "pending") fail("此申请已处理", 409);
        await q.query("UPDATE redemptions SET status='rejected' WHERE family_id=$family AND id=$1", [
          id,
        ]);
      }
      await audit(q, a, "兑换" + action, id, {
        ...(req.body as any),
        title: r.title,
      });
      return { ok: true };
    }),
  );
  app.post("/api/settings", (req) =>
    mutate(req, true, async (q, a) => {
      const b = z
        .object({
          nickname: z.string().trim().min(1).max(30),
          daily_cap: z.number().int().min(0).max(200),
          weekly_game_limit: z.number().int().min(0).max(300).optional(),
          savings_enabled: z.boolean().optional(),
          savings_reward_label: z.string().trim().min(1).max(12).optional(),
          savings_exchange_ratio: z.number().int().min(2).max(12).optional(),
          savings_term_enabled: z.boolean().optional(),
          savings_term_days: z.number().int().min(1).max(90).optional(),
          savings_auto_credit: z.boolean().optional(),
        })
        .parse(req.body);
      const sets = ["nickname=$1", "daily_cap=$2"];
      const vals: any[] = [b.nickname, b.daily_cap];
      const optionalFields: Array<[keyof typeof b, string]> = [
        ["weekly_game_limit", "weekly_game_limit"],
        ["savings_enabled", "savings_enabled"],
        ["savings_reward_label", "savings_reward_label"],
        ["savings_exchange_ratio", "savings_exchange_ratio"],
        ["savings_term_enabled", "savings_term_enabled"],
        ["savings_term_days", "savings_term_days"],
        ["savings_auto_credit", "savings_auto_credit"],
      ];
      for (const [key, col] of optionalFields) {
        if (b[key] !== undefined) {
          vals.push(b[key]);
          sets.push(`${col}=$${vals.length}`);
        }
      }
      await q.query(
        `UPDATE families SET ${sets.join(",")} WHERE id=$family`,
        vals,
      );
      await settleSavings(q);
      await audit(q, a, "修改设置", String(a.family_id), b);
      return { ok: true };
    }),
  );

  // Partial state for this stage. Merge into /api/state during integration;
  // it intentionally does not expose the unscoped legacy state endpoint.
  app.get("/api/business-state", (req: any) => read(req, false, async (q, a) => {
    const requested = date.parse(req.query.date || day());
    const selected = a.role === "child" ? day() : requested;
    const family = await one(q, "SELECT * FROM families WHERE id=$family");
    return {
      family, date: selected,
      todayPoints: (await one(q, "SELECT COALESCE(sum(amount),0)::int AS points FROM ledger WHERE family_id=$family AND business_date=$1 AND kind IN ('task','correction','restore','bonus','bonus_reversal')", [day()])).points,
      tasks: (await q.query("SELECT *,scheduled_date::text FROM tasks WHERE family_id=$family AND scheduled_date=$1 AND status<>'cancelled' ORDER BY sort_order,created_at", [selected])).rows,
      rewards: (await q.query("SELECT * FROM rewards WHERE family_id=$family AND ($1 OR active=true) ORDER BY cost,title", [a.role === "parent"])).rows,
      redemptions: (await q.query("SELECT * FROM redemptions WHERE family_id=$family ORDER BY created_at DESC LIMIT 100")).rows,
      ledger: (await q.query("SELECT l.*,l.business_date::text, EXISTS(SELECT 1 FROM ledger r WHERE r.family_id=$family AND r.source_id=l.source_id AND r.kind='bonus_reversal') AS reversed FROM ledger l WHERE l.family_id=$family ORDER BY created_at DESC LIMIT 100")).rows,
      ...(a.role === "parent" ? { audit: (await q.query("SELECT * FROM audit_logs WHERE family_id=$family ORDER BY created_at DESC LIMIT 100")).rows } : {}),
    };
  }));
}
