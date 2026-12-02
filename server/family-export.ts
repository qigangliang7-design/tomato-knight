// Staged export routes. Table names come only from the fixed allowlists below.
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import type { Database } from "./db.js";
import { familyContext } from "./family-context.js";
export function registerFamilyExports(app: FastifyInstance, db: Database) {
  const { read } = familyContext(db);
  app.get("/api/export.csv", async (req, reply) => {
    const kind = z
      .enum(["tasks", "ledger", "redemptions"])
      .parse((req.query as any).type || "ledger");
    const specs = {
      tasks: {
        columns: [
          "title",
          "scheduled_date",
          "estimated_seconds",
          "points",
          "status",
        ],
        labels: ["任务", "执行日期", "预计秒数", "积分", "状态"],
      },
      ledger: {
        columns: ["description", "amount", "business_date", "created_at"],
        labels: ["来源", "积分变化", "计分日期", "记录时间"],
      },
      redemptions: {
        columns: ["title", "cost", "status", "created_at"],
        labels: ["奖励", "所需积分", "状态", "申请时间"],
      },
    };
    const spec = specs[kind];
    const rows = await read(req, true, async (q) => (await q.query("SELECT * FROM " + kind + " WHERE family_id=$family")).rows);
    const cell = (value: any) => {
      let s = value instanceof Date ? value.toISOString() : String(value ?? "");
      if (/^[=+\-@\t\r]/.test(s) && typeof value !== "number") s = "'" + s;
      return '"' + s.replaceAll('"', '""') + '"';
    };
    reply.header("Cache-Control", "no-store");
    reply.header(
      "Content-Disposition",
      `attachment; filename="growth-${kind}.csv"`,
    );
    return reply
      .type("text/csv; charset=utf-8")
      .send(
        "\uFEFF" +
          [
            spec.labels.map(cell).join(","),
            ...rows.map((row) =>
              spec.columns.map((key) => cell(row[key])).join(","),
            ),
          ].join("\r\n"),
      );
  });
  app.get("/api/export", async (req, reply) => {
    const tables = [
      "families",
      "tasks",
      "completions",
      "rewards",
      "redemptions",
      "ledger",
      "focus_sessions",
      "audit_logs",
      "savings_wallet",
      "savings_terms",
      "savings_history",
      "savings_requests",
      "focus_reviews",
    ];
    const result = await read(req, true, async (q) => {
      const data: any = {
        format: "little-growth-export-v1",
        exportedAt: new Date().toISOString(),
      };
      for (const t of tables)
        data[t] = (await q.query("SELECT * FROM " + t + (t === "families" ? " WHERE id=$family" : " WHERE family_id=$family"))).rows;
      return data;
    });
    reply.header("Cache-Control", "no-store");
    reply.header(
      "Content-Disposition",
      'attachment; filename="growth-data.json"',
    );
    return result;
  });
}
