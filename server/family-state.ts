// Staged complete state endpoint; registered only with the multi-family routes.
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import type { Database, Queryable } from "./db.js";
import { familyContext } from "./family-context.js";
import { settleSavings, savingsState } from "./family-savings.js";
import { summarizeTaskFocus } from "../shared/focus.js";
const one = async (q: Queryable, s: string, v: any[] = []) => (await q.query(s,v)).rows[0];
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
export function registerFamilyState(app: FastifyInstance, db: Database) {
  const { read } = familyContext(db);
  app.get("/api/state", async (req: any) => {
    const requested = date.parse(req.query.date || day());
    return read(req, false, async (q, a) => {
      await settleSavings(q);
      const family = await one(
        q,
        "SELECT * FROM families WHERE id=$family FOR UPDATE",
      );
      const tasks = (
        await q.query(
          "SELECT *,scheduled_date::text FROM tasks WHERE family_id=$family AND scheduled_date=$1 AND status<>'cancelled' ORDER BY sort_order,created_at",
          [a.role === "child" ? day() : requested],
        )
      ).rows;
      const measuredAt = Date.now();
      if (a.role === "parent" && tasks.length) {
        const records = (
          await q.query(
            "SELECT * FROM focus_sessions WHERE family_id=$family AND task_id = ANY($1::uuid[]) AND kind='focus'",
            [tasks.map((t) => t.id)],
          )
        ).rows;
        for (const task of tasks)
          Object.assign(
            task,
            summarizeTaskFocus(
              records.filter((f) => f.task_id === task.id),
              measuredAt,
            ),
          );
      }
      const today = await one(
        q,
        "SELECT COALESCE(sum(amount),0)::int AS points FROM ledger WHERE family_id=$family AND business_date=$1 AND kind IN ('task','correction','restore')",
        [day()],
      );
      return {
        preview: false,
        familyId: a.family_id,
        familyRole: a.family_role,
        savings: await savingsState(q, a.role === "parent"),
        role: a.role,
        sessionId: a.id,
        parentId: a.parent_id,
        family,
        todayPoints:
          today.points +
          (
            await one(
              q,
              "SELECT COALESCE(sum(amount),0)::int AS points FROM ledger WHERE family_id=$family AND business_date=$1 AND kind IN ('bonus','bonus_reversal')",
              [day()],
            )
          ).points,
        date: a.role === "child" ? day() : requested,
        serverTime: new Date().toISOString(),
        tasks,
        rewards: (
          await q.query(
            `SELECT * FROM rewards WHERE family_id=$family ${a.role === "child" ? "AND active=true" : ""} ORDER BY cost,title`,
          )
        ).rows,
        redemptions: (
          await q.query(
            "SELECT * FROM redemptions WHERE family_id=$family ORDER BY created_at DESC LIMIT 100",
          )
        ).rows,
        focus:
          (await one(
            q,
            "SELECT * FROM focus_sessions WHERE family_id=$family AND status IN ('running','paused') ORDER BY started_at DESC LIMIT 1",
          )) || null,
        ledger: (
          await q.query(
            "SELECT l.*,l.business_date::text, EXISTS(SELECT 1 FROM ledger r WHERE r.family_id=$family AND r.source_id=l.source_id AND r.kind='bonus_reversal') AS reversed FROM ledger l WHERE l.family_id=$family ORDER BY created_at DESC LIMIT 100",
          )
        ).rows,
        ...(a.role === "parent"
          ? {
              parents: (
                await q.query(
                  "SELECT id,username,display_name FROM parents WHERE family_id=$family AND family_role='owner' ORDER BY id",
                )
              ).rows,
              audit: (
                await q.query(
                  "SELECT * FROM audit_logs WHERE family_id=$family ORDER BY created_at DESC LIMIT 100",
                )
              ).rows,
              focusHistory: (
                await q.query(
                  "SELECT f.*,t.title AS task_title FROM focus_sessions f LEFT JOIN tasks t ON t.id=f.task_id AND t.family_id=f.family_id WHERE f.family_id=$family ORDER BY f.started_at DESC LIMIT 100",
                )
              ).rows,
              devices: (
                await q.query(
                  "SELECT id,name,created_at,expires_at,revoked FROM sessions WHERE family_id=$family AND role='child' ORDER BY created_at DESC",
                )
              ).rows,
            }
          : {}),
      };
    });
  });
}
