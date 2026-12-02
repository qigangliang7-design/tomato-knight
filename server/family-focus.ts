// Staged routes; integrate with the isolated state and sync endpoints in step 6.
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import type { Database, Queryable } from "./db.js";
import { familyContext, familyFail as fail } from "./family-context.js";
import { settleSavings } from "./family-savings.js";
import { summarizeTaskFocus } from "../shared/focus.js";
const uuid = z.string().uuid();
const one = async (q: Queryable, sql: string, args: any[] = []) => (await q.query(sql, args)).rows[0];
const day = () => new Intl.DateTimeFormat("en-CA", {timeZone:"Asia/Shanghai",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
export function registerFamilyFocus(app: FastifyInstance, db: Database) {
  const { read, mutate, audit } = familyContext(db);
  app.post("/api/focus", (req) =>
    mutate(req, false, async (q, a) => {
      const b = z
        .object({
          id: uuid,
          task_id: uuid.nullable(),
          kind: z.enum(["focus", "break"]),
          duration_seconds: z.number().int().min(60).max(7200),
          started_at: z.string().datetime(),
        })
        .parse(req.body);
      if (
        await one(
          q,
          "SELECT id FROM focus_sessions WHERE family_id=$family AND status IN ('running','paused')",
        )
      )
        fail("已有专注或休息阶段，请先结束当前阶段", 409);
      if (b.kind === "focus") {
        if (!b.task_id) fail("请先选择任务");
        const t = await one(
          q,
          "SELECT *,scheduled_date::text FROM tasks WHERE family_id=$family AND id=$1 AND status='todo' AND scheduled_date<=$2",
          [b.task_id, day()],
        );
        if (!t) fail("这个任务不能开始计时", 409);
      }
      if (b.kind === "break" && b.task_id && !(await one(q, "SELECT id FROM tasks WHERE family_id=$family AND id=$1", [b.task_id])))
        fail("这个任务不能开始计时", 409);
      const start = Math.min(Date.now(), new Date(b.started_at).getTime());
      if (start < Date.now() - 7 * 86400000)
        fail("离线计时过久，请家长确认", 409);
      const fam = await one(q, "SELECT savings_enabled FROM families WHERE id=$family");
      const savingsEligible = b.kind === "focus" && fam?.savings_enabled !== false;
      await q.query(
        "INSERT INTO focus_sessions(family_id,id,task_id,kind,status,duration_seconds,remaining_seconds,deadline_at,started_at,savings_eligible) VALUES($family,$1,$2,$3,'running',$4,$4,$5,$6,$7)",
        [
          b.id,
          b.task_id,
          b.kind,
          b.duration_seconds,
          new Date(start + b.duration_seconds * 1000).toISOString(),
          new Date(start).toISOString(),
          savingsEligible,
        ],
      );
      await audit(q, a, "开始计时", b.id, b);
      return { ok: true };
    }),
  );
  app.post("/api/focus/:id", (req) =>
    mutate(req, false, async (q, a) => {
      const id = uuid.parse((req.params as any).id),
        b = z
          .object({
            action: z.enum(["pause", "resume", "finish", "abandon"]),
            version: z.number().int(),
            occurred_at: z.string().datetime(),
          })
          .parse(req.body),
        f = await one(q, "SELECT * FROM focus_sessions WHERE family_id=$family AND id=$1", [id]);
      if (
        !f ||
        f.version !== b.version ||
        !["running", "paused"].includes(f.status)
      )
        fail("计时状态已变化，请同步后重试", 409);
      const at = Math.min(Date.now(), new Date(b.occurred_at).getTime());
      if (at < new Date(f.started_at).getTime())
        fail("设备时间异常，请校正后重试", 409);
      let remaining =
        f.status === "running"
          ? Math.max(
              0,
              Math.ceil((new Date(f.deadline_at).getTime() - at) / 1000),
            )
          : f.remaining_seconds;
      let status =
        b.action === "pause"
          ? "paused"
          : b.action === "resume"
            ? "running"
            : b.action === "finish"
              ? "finished"
              : "abandoned";
      if (b.action === "resume" && f.status !== "paused")
        fail("当前计时未暂停", 409);
      if (b.action === "pause" && f.status !== "running")
        fail("当前计时未运行", 409);
      if (b.action === "resume" && f.task_id) {
        const t = await one(q, "SELECT status FROM tasks WHERE family_id=$family AND id=$1", [
          f.task_id,
        ]);
        if (t.status !== "todo") fail("任务已取消或完成，请结束这个阶段", 409);
      }
      await q.query(
        "UPDATE focus_sessions SET status=$2,remaining_seconds=$3,deadline_at=$4,ended_at=$5,version=version+1 WHERE family_id=$family AND id=$1",
        [
          id,
          status,
          remaining,
          status === "running"
            ? new Date(at + remaining * 1000).toISOString()
            : null,
          ["finished", "abandoned"].includes(status)
            ? new Date(at).toISOString()
            : null,
        ],
      );
      if (["finished", "abandoned"].includes(status)) {
        await settleSavings(q);
      }
      await audit(q, a, "计时" + b.action, id, { remaining });
      return { ok: true };
    }),
  );

  app.get("/api/focus-state", req => read(req, false, async (q,a) => {
    const focus = await one(q, "SELECT * FROM focus_sessions WHERE family_id=$family AND status IN ('running','paused') ORDER BY started_at DESC LIMIT 1");
    if (a.role !== "parent") return { focus: focus || null };
    const history = (await q.query("SELECT f.*,t.title AS task_title FROM focus_sessions f LEFT JOIN tasks t ON t.id=f.task_id AND t.family_id=f.family_id WHERE f.family_id=$family ORDER BY f.started_at DESC LIMIT 100")).rows;
    const tasks = (await q.query("SELECT id FROM tasks WHERE family_id=$family AND scheduled_date=$1", [day()])).rows;
    const records = (await q.query("SELECT * FROM focus_sessions WHERE family_id=$family AND task_id=ANY($1::uuid[]) AND kind='focus'", [tasks.map(t => t.id)])).rows;
    const now = Date.now();
    return { focus: focus || null, history, tasks: tasks.map(t => ({id:t.id,...summarizeTaskFocus(records.filter(f => f.task_id===t.id),now)})) };
  }));
}
