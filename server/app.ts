import { rewardRequestError } from "../shared/redemption.js";
import { registerSavings, settleSavings, savingsState } from "./savings.js";
import { summarizeTaskFocus } from "../shared/focus.js";
import Fastify from "fastify";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import {
  randomBytes,
  randomUUID,
  createHash,
  scrypt as scryptCb,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
import { resolve } from "node:path";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { z } from "zod";
import type { Database, Queryable } from "./db.js";
const scrypt = promisify(scryptCb);
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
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
const fail = (message: string, statusCode = 400) => {
  throw Object.assign(new Error(message), { statusCode });
};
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
});
export async function buildApp(
  db: Database,
  options: {
    setupToken: string;
    origin?: string;
    production?: boolean;
    staticDir?: string;
    preview?: boolean;
  } = { setupToken: "" },
) {
  if (options.preview && options.production)
    throw new Error("预览模式不能用于生产环境");
  if ((await db.query("SELECT id FROM schema_migrations WHERE id='004_multi_family'")).rows.length)
    throw new Error("多家庭数据库不能使用旧版服务入口");
  const { version } = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  );
  const app = Fastify({ logger: false, bodyLimit: 128 * 1024 });
  await app.register(cookie);
  await app.register(rateLimit, { max: 300, timeWindow: "1 minute" });
  app.setErrorHandler((e: any, _req, reply) => {
    if (e instanceof z.ZodError)
      return reply.code(400).send({
        error: "填写内容不符合要求",
        details: e.issues.map((x) => x.path.join(".") + ": " + x.message),
      });
    const code = e.statusCode || 500;
    if (code >= 500) console.error("Server error", e.code, e.message);
    reply.code(code).send({
      error: code >= 500 ? "服务暂时无法处理，请稍后重试" : e.message,
    });
  });
  app.addHook("onRequest", async (req, reply) => {
    reply
      .header("X-Content-Type-Options", "nosniff")
      .header("Referrer-Policy", "same-origin")
      .header("X-Frame-Options", "DENY");
    if (req.url.startsWith("/api")) reply.header("Cache-Control", "no-store");
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      if (req.headers["x-growth-client"] !== "1") fail("请求来源验证失败", 403);
      if (
        req.headers.origin &&
        req.headers.origin !== (options.origin || `http://${req.headers.host}`)
      )
        fail("请求来源验证失败", 403);
    }
  });
  async function auth(req: any, parent = false) {
    const token = req.cookies.growth_session;
    if (!token) fail("请先登录或配对设备", 401);
    const s = await one(
      db,
      "SELECT s.*, COALESCE(p.display_name,s.name) AS actor_name FROM sessions s LEFT JOIN parents p ON p.id=s.parent_id WHERE token_hash=$1 AND revoked=false AND expires_at>now()",
      [hash(token)],
    );
    if (!s) fail("登录已过期，请重新登录或配对", 401);
    if (parent && s.role !== "parent") fail("此操作需要家长权限", 403);
    return s;
  }
  async function session(
    reply: any,
    role: string,
    name: string,
    parentId: number | null = null,
  ) {
    const token = randomBytes(32).toString("hex");
    await db.query(
      "INSERT INTO sessions(id,token_hash,role,name,parent_id,expires_at) VALUES($1,$2,$3,$4,$5,now()+interval '30 days')",
      [randomUUID(), hash(token), role, name, parentId],
    );
    reply.setCookie("growth_session", token, {
      httpOnly: true,
      secure: !!options.production,
      sameSite: "strict",
      path: "/",
      maxAge: 30 * 86400,
    });
    return { role };
  }
  async function audit(
    q: Queryable,
    actor: any,
    action: string,
    id: string,
    details: any,
  ) {
    await q.query(
      "INSERT INTO audit_logs(id,actor_id,action,entity_id,details,actor_name) VALUES($1,$2,$3,$4,$5,$6)",
      [
        randomUUID(),
        actor.id,
        action,
        id,
        JSON.stringify(details),
        actor.actor_name,
      ],
    );
  }
  async function points(
    q: Queryable,
    amount: number,
    kind: string,
    source: string,
    description: string,
    businessDate = day(),
  ) {
    await q.query(
      "INSERT INTO ledger(id,amount,kind,source_id,business_date,description) VALUES($1,$2,$3,$4,$5,$6)",
      [randomUUID(), amount, kind, source, businessDate, description],
    );
    await q.query("UPDATE families SET balance=balance+$1 WHERE id=1", [
      amount,
    ]);
  }
  async function mutate(
    req: any,
    parent: boolean,
    fn: (q: Queryable, a: any) => Promise<any>,
  ) {
    const a = await auth(req, parent),
      requestId = uuid.parse(req.body?.request_id),
      fingerprint = hash(
        JSON.stringify({ method: req.method, url: req.url, body: req.body }),
      );
    return db.transaction(async (q) => {
      await q.query("SELECT id FROM families WHERE id=1 FOR UPDATE");
      const prev = await one(
        q,
        "SELECT * FROM operations WHERE request_id=$1",
        [requestId],
      );
      if (prev) {
        if (prev.actor_id !== a.id || prev.request_hash !== fingerprint)
          fail("重复请求内容不一致", 409);
        return prev.result;
      }
      await settleSavings(q);
      const result = await fn(q, a);
      await q.query("UPDATE families SET revision=revision+1 WHERE id=1");
      await q.query(
        "INSERT INTO operations(request_id,actor_id,request_hash,result) VALUES($1,$2,$3,$4)",
        [requestId, a.id, fingerprint, JSON.stringify(result ?? { ok: true })],
      );
      return result ?? { ok: true };
    });
  }
  registerSavings(app, mutate, audit);
  const limited = { config: { rateLimit: { max: 8, timeWindow: "1 minute" } } };
  app.get("/api/status", async () => ({
    preview: !!options.preview,
    initialized: !!(await one(db, "SELECT id FROM parents")),
    serverTime: new Date().toISOString(),
  }));
  app.post("/api/setup", limited, async (req, reply) => {
    const b = z
      .object({
        token: z.string(),
        username: z.string().trim().min(3).max(40),
        password: z.string().min(10).max(128),
        nickname: z.string().trim().min(1).max(30),
      })
      .parse(req.body);
    if (!options.setupToken || hash(b.token) !== hash(options.setupToken))
      fail("初始化口令不正确", 403);
    const salt = randomBytes(16).toString("hex"),
      key = (await scrypt(b.password, salt, 64)) as Buffer;
    await db.transaction(async (q) => {
      await q.query("SELECT id FROM families WHERE id=1 FOR UPDATE");
      if (await one(q, "SELECT id FROM parents")) fail("已初始化，请登录", 409);
      await q.query(
        "INSERT INTO parents(id,username,password_hash) VALUES(1,$1,$2)",
        [b.username, salt + ":" + key.toString("hex")],
      );
      await q.query("UPDATE families SET nickname=$1 WHERE id=1", [b.nickname]);
    });
    return session(reply, "parent", "爸爸", 1);
  });
  app.post("/api/login", limited, async (req, reply) => {
    const b = z
      .object({ username: z.string().max(40), password: z.string().max(128) })
      .parse(req.body);
    const p = await one(db, "SELECT * FROM parents WHERE username=$1", [
      b.username,
    ]);
    const [salt, h] = p?.password_hash.split(":") || [
      "invalid",
      "00".repeat(64),
    ];
    const key = (await scrypt(b.password, salt, 64)) as Buffer;
    if (!timingSafeEqual(key, Buffer.from(h, "hex")) || !p)
      fail("账号或密码不正确", 401);
    return session(reply, "parent", p.display_name, p.id);
  });
  app.post("/api/parents", limited, async (req) => {
    return mutate(req, true, async (q, a) => {
      if (a.parent_id !== 1) fail("请由创建家庭的家长添加账号", 403);
      const b = z
        .object({
          username: z.string().trim().min(3).max(40),
          display_name: z.string().trim().min(1).max(20),
          password: z.string().min(10).max(128),
        })
        .parse(req.body);
      if (await one(q, "SELECT id FROM parents WHERE id=2"))
        fail("家庭已有两个家长账号", 409);
      if (
        await one(q, "SELECT id FROM parents WHERE username=$1", [b.username])
      )
        fail("这个账号名已被使用", 409);
      const salt = randomBytes(16).toString("hex");
      const key = (await scrypt(b.password, salt, 64)) as Buffer;
      await q.query(
        "INSERT INTO parents(id,username,password_hash,display_name) VALUES(2,$1,$2,$3)",
        [b.username, salt + ":" + key.toString("hex"), b.display_name],
      );
      await audit(q, a, "添加家长", "2", {
        username: b.username,
        display_name: b.display_name,
      });
      return { ok: true };
    });
  });
  app.post("/api/parents/me", async (req) =>
    mutate(req, true, async (q, a) => {
      const b = z
        .object({ display_name: z.string().trim().min(1).max(20) })
        .parse(req.body);
      await q.query("UPDATE parents SET display_name=$1 WHERE id=$2", [
        b.display_name,
        a.parent_id,
      ]);
      await audit(q, a, "修改家长称呼", String(a.parent_id), b);
      return { ok: true };
    }),
  );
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
        "SELECT * FROM ledger WHERE source_id=$1 AND kind='bonus'",
        [id],
      );
      if (!original) fail("奖励不存在", 404);
      if (
        await one(
          q,
          "SELECT id FROM ledger WHERE source_id=$1 AND kind='bonus_reversal'",
          [id],
        )
      )
        fail("这笔奖励已经撤销", 409);
      const family = await one(q, "SELECT balance FROM families WHERE id=1");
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
  if (options.preview) {
    app.post("/api/preview/session", async (req, reply) => {
      const role = z
        .enum(["father", "mother", "child"])
        .parse((req.body as any).role);
      return session(
        reply,
        role === "child" ? "child" : "parent",
        role === "father" ? "爸爸" : role === "mother" ? "妈妈" : "预览 iPad",
        role === "child" ? null : role === "father" ? 1 : 2,
      );
    });
    app.post("/api/preview/mature", (req) =>
      mutate(req, false, async (q, a) => {
        await q.query(
          "UPDATE savings_terms SET matures_at=now()-interval '1 second' WHERE status='active'",
        );
        await settleSavings(q);
        return { ok: true };
      }),
    );
    app.post("/api/preview/timer-end", (req) =>
      mutate(req, false, async (q, a) => {
        await q.query(
          "UPDATE focus_sessions SET status='finished',remaining_seconds=0,ended_at=now() WHERE status IN ('running','paused')",
        );
        const t = await one(
          q,
          "SELECT id FROM tasks WHERE status='todo' ORDER BY created_at LIMIT 1",
        );
        if (!t) fail("请先添加一个未完成的任务");
        await q.query(
          "INSERT INTO focus_sessions(id,task_id,kind,status,duration_seconds,remaining_seconds,deadline_at,started_at) VALUES($1,$2,'focus','running',900,900,now()-interval '1 second',now()-interval '901 seconds')",
          [randomUUID(), t.id],
        );
        return { ok: true };
      }),
    );
  }
  app.post("/api/logout", async (req, reply) => {
    const a = await auth(req);
    await db.query("UPDATE sessions SET revoked=true WHERE id=$1", [a.id]);
    reply.clearCookie("growth_session", { path: "/" });
    return { ok: true };
  });
  app.post("/api/pairing-code", async (req) => {
    await auth(req, true);
    const code = randomBytes(5).toString("hex").toUpperCase();
    await db.transaction(async (q) => {
      await q.query("SELECT id FROM families WHERE id=1 FOR UPDATE");
      await q.query("UPDATE pairing_codes SET used=true WHERE used=false");
      await q.query(
        "INSERT INTO pairing_codes(code_hash,expires_at) VALUES($1,NULL)",
        [hash(code)],
      );
    });
    return { code, expiresAt: null };
  });
  app.post("/api/pair", limited, async (req, reply) => {
    const b = z
      .object({
        code: z.string().trim().max(40),
        name: z.string().trim().min(1).max(40).default("儿童 iPad"),
      })
      .parse(req.body);
    await db.transaction(async (q) => {
      await q.query("SELECT id FROM families WHERE id=1 FOR UPDATE");
      const p = await one(
        q,
        "SELECT * FROM pairing_codes WHERE code_hash=$1 FOR UPDATE",
        [hash(b.code.toUpperCase())],
      );
      if (!p || p.used) fail("配对码无效、已使用或已被新码替换", 403);
      await q.query("UPDATE pairing_codes SET used=true WHERE code_hash=$1", [
        hash(b.code.toUpperCase()),
      ]);
    });
    return session(reply, "child", b.name);
  });
  app.get("/api/state", async (req: any) => {
    const a = await auth(req);
    const requested = date.parse(req.query.date || day());
    return db.transaction(async (q) => {
      const family = await one(
        q,
        "SELECT * FROM families WHERE id=1 FOR UPDATE",
      );
      await settleSavings(q);
      const tasks = (
        await q.query(
          "SELECT *,scheduled_date::text FROM tasks WHERE scheduled_date=$1 AND status<>'cancelled' ORDER BY sort_order,created_at",
          [a.role === "child" ? day() : requested],
        )
      ).rows;
      const measuredAt = Date.now();
      if (a.role === "parent" && tasks.length) {
        const records = (
          await q.query(
            "SELECT * FROM focus_sessions WHERE task_id = ANY($1::uuid[]) AND kind='focus'",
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
        "SELECT COALESCE(sum(amount),0)::int AS points FROM ledger WHERE business_date=$1 AND kind IN ('task','correction','restore')",
        [day()],
      );
      return {
        preview: !!options.preview,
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
              "SELECT COALESCE(sum(amount),0)::int AS points FROM ledger WHERE business_date=$1 AND kind IN ('bonus','bonus_reversal')",
              [day()],
            )
          ).points,
        date: a.role === "child" ? day() : requested,
        serverTime: new Date().toISOString(),
        tasks,
        rewards: (
          await q.query(
            `SELECT * FROM rewards ${a.role === "child" ? "WHERE active=true" : ""} ORDER BY cost,title`,
          )
        ).rows,
        redemptions: (
          await q.query(
            "SELECT * FROM redemptions ORDER BY created_at DESC LIMIT 100",
          )
        ).rows,
        focus:
          (await one(
            q,
            "SELECT * FROM focus_sessions WHERE status IN ('running','paused') ORDER BY started_at DESC LIMIT 1",
          )) || null,
        ledger: (
          await q.query(
            "SELECT l.*,l.business_date::text, EXISTS(SELECT 1 FROM ledger r WHERE r.source_id=l.source_id AND r.kind='bonus_reversal') AS reversed FROM ledger l ORDER BY created_at DESC LIMIT 100",
          )
        ).rows,
        ...(a.role === "parent"
          ? {
              parents: (
                await q.query(
                  "SELECT id,username,display_name FROM parents ORDER BY id",
                )
              ).rows,
              audit: (
                await q.query(
                  "SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 100",
                )
              ).rows,
              focusHistory: (
                await q.query(
                  "SELECT f.*,t.title AS task_title FROM focus_sessions f LEFT JOIN tasks t ON t.id=f.task_id ORDER BY f.started_at DESC LIMIT 100",
                )
              ).rows,
              devices: (
                await q.query(
                  "SELECT id,name,created_at,expires_at,revoked FROM sessions WHERE role='child' ORDER BY created_at DESC",
                )
              ).rows,
            }
          : {}),
      };
    });
  });
  app.post("/api/tasks", (req) =>
    mutate(req, true, async (q, a) => {
      const t = taskInput.parse(req.body),
        id = randomUUID();
      await q.query(
        "INSERT INTO tasks(id,title,category,icon,description,scheduled_date,suggested_start_time,estimated_seconds,points,sort_order) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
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
          "SELECT *,scheduled_date::text FROM tasks WHERE scheduled_date=$1 AND status<>'cancelled'",
          [b.from],
        )
      ).rows;
      for (const t of ts)
        await q.query(
          "INSERT INTO tasks(id,title,category,icon,description,scheduled_date,suggested_start_time,estimated_seconds,points,sort_order) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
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
        "SELECT *,scheduled_date::text FROM tasks WHERE id=$1",
        [id],
      );
      if (!old) fail("任务不存在", 404);
      if (old.version !== b.version) fail("任务已被修改，请刷新后重试", 409);
      if (old.status !== "todo") fail("只能修改尚未完成的任务");
      await q.query(
        "UPDATE tasks SET title=$2,category=$3,icon=$4,description=$5,scheduled_date=$6,suggested_start_time=$7,estimated_seconds=$8,points=$9,sort_order=$10,version=version+1 WHERE id=$1",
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
        "SELECT *,scheduled_date::text FROM tasks WHERE id=$1",
        [id],
      );
      if (!old || old.version !== b.version)
        fail("任务已变化，请刷新后重试", 409);
      if (old.status === "completed") fail("请先纠正完成记录，再取消任务");
      await q.query(
        "UPDATE tasks SET status='cancelled',version=version+1 WHERE id=$1",
        [id],
      );
      await q.query(
        "UPDATE focus_sessions SET remaining_seconds=CASE WHEN status='running' THEN greatest(0,ceil(extract(epoch FROM (deadline_at-now()))))::int ELSE remaining_seconds END,status='paused',deadline_at=NULL,version=version+1 WHERE task_id=$1 AND status IN ('running','paused')",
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
          "SELECT *,scheduled_date::text FROM tasks WHERE id=$1",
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
        "SELECT *,award_date::text FROM completions WHERE task_id=$1",
        [id],
      );
      let awarded = 0;
      if (c) {
        awarded = c.awarded_points;
        await q.query(
          "UPDATE completions SET reversed=false,completed_at=now() WHERE id=$1",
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
        const f = await one(q, "SELECT * FROM families WHERE id=1"),
          earned = await one(
            q,
            "SELECT COALESCE(sum(awarded_points),0)::int AS n FROM completions WHERE award_date=$1",
            [day()],
          );
        awarded = Math.max(0, Math.min(t.points, f.daily_cap - earned.n));
        const cid = randomUUID();
        await q.query(
          "INSERT INTO completions(id,task_id,awarded_points,award_date,client_occurred_at) VALUES($1,$2,$3,$4,$5)",
          [cid, id, awarded, day(), b.client_occurred_at || null],
        );
        await points(q, awarded, "task", cid, "完成：" + t.title);
      }
      await q.query(
        "UPDATE tasks SET status='completed',version=version+1 WHERE id=$1",
        [id],
      );
      await q.query(
        "UPDATE focus_sessions SET status='finished',ended_at=now(),remaining_seconds=CASE WHEN status='running' THEN greatest(0,ceil(extract(epoch FROM (deadline_at-now()))))::int ELSE remaining_seconds END,version=version+1 WHERE task_id=$1 AND status IN ('running','paused')",
        [id],
      );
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
          "SELECT *,award_date::text FROM completions WHERE task_id=$1",
          [id],
        );
      if (!c || c.reversed) fail("没有可以纠正的完成记录", 409);
      await q.query("UPDATE completions SET reversed=true WHERE id=$1", [c.id]);
      await q.query(
        "UPDATE tasks SET status='todo',version=version+1 WHERE id=$1",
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
        "INSERT INTO rewards(id,title,description,cost,active) VALUES($1,$2,$3,$4,$5)",
        [id, b.title, b.description, b.cost, b.active],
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
        r = await one(q, "SELECT * FROM rewards WHERE id=$1", [id]);
      if (!r || r.version !== b.version) fail("奖励已变化，请刷新", 409);
      await q.query(
        "UPDATE rewards SET title=$2,description=$3,cost=$4,active=$5,version=version+1 WHERE id=$1",
        [id, b.title, b.description, b.cost, b.active],
      );
      await audit(q, a, "修改奖励", id, { before: r, after: b });
      return { ok: true };
    }),
  );
  app.post("/api/rewards/:id/request", (req) =>
    mutate(req, false, async (q, a) => {
      const id = uuid.parse((req.params as any).id),
        r = await one(q, "SELECT * FROM rewards WHERE id=$1 AND active=true", [
          id,
        ]);
      if (!r) fail("奖励已下架", 409);
      const pending = await one(
        q,
        "SELECT id FROM redemptions WHERE reward_id=$1 AND status='pending'",
        [id],
      );
      if (pending) return pending;
      const family = await one(q, "SELECT balance FROM families WHERE id=1");
      const error = rewardRequestError(Number(family.balance), Number(r.cost));
      if (error) fail(error, 409);
      const rid = randomUUID();
      await q.query(
        "INSERT INTO redemptions(id,reward_id,title,cost,reward_version,status) VALUES($1,$2,$3,$4,$5,'pending')",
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
        r = await one(q, "SELECT * FROM redemptions WHERE id=$1", [id]);
      if (!r) fail("申请不存在", 404);
      if (action === "confirm") {
        if (r.status !== "pending") fail("此申请已处理", 409);
        const reward = await one(q, "SELECT * FROM rewards WHERE id=$1", [
          r.reward_id,
        ]);
        if (!reward.active || reward.version !== r.reward_version)
          fail("奖励内容或价格已变，请拒绝旧申请后重新申请", 409);
        const f = await one(q, "SELECT balance FROM families WHERE id=1");
        if (f.balance < r.cost) fail("积分不足，暂时不能兑换", 409);
        await points(q, -r.cost, "redeem", id, "兑换：" + r.title);
        await q.query(
          "UPDATE redemptions SET status='confirmed',confirmed_at=now() WHERE id=$1",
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
        await q.query("UPDATE redemptions SET status='refunded' WHERE id=$1", [
          id,
        ]);
      } else {
        if (r.status !== "pending") fail("此申请已处理", 409);
        await q.query("UPDATE redemptions SET status='rejected' WHERE id=$1", [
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
        })
        .parse(req.body);
      await q.query("UPDATE families SET nickname=$1,daily_cap=$2 WHERE id=1", [
        b.nickname,
        b.daily_cap,
      ]);
      await audit(q, a, "修改设置", "1", b);
      return { ok: true };
    }),
  );
  app.post("/api/devices/:id/revoke", (req) =>
    mutate(req, true, async (q, a) => {
      const id = uuid.parse((req.params as any).id);
      await q.query(
        "UPDATE sessions SET revoked=true WHERE id=$1 AND role='child'",
        [id],
      );
      await audit(q, a, "撤销儿童设备", id, {});
      return { ok: true };
    }),
  );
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
          "SELECT id FROM focus_sessions WHERE status IN ('running','paused')",
        )
      )
        fail("已有专注或休息阶段，请先结束当前阶段", 409);
      if (b.kind === "focus") {
        if (!b.task_id) fail("请先选择任务");
        const t = await one(
          q,
          "SELECT *,scheduled_date::text FROM tasks WHERE id=$1 AND status='todo' AND scheduled_date<=$2",
          [b.task_id, day()],
        );
        if (!t) fail("这个任务不能开始计时", 409);
      }
      const start = Math.min(Date.now(), new Date(b.started_at).getTime());
      if (start < Date.now() - 7 * 86400000)
        fail("离线计时过久，请家长确认", 409);
      await q.query(
        "INSERT INTO focus_sessions(id,task_id,kind,status,duration_seconds,remaining_seconds,deadline_at,started_at) VALUES($1,$2,$3,'running',$4,$4,$5,$6)",
        [
          b.id,
          b.task_id,
          b.kind,
          b.duration_seconds,
          new Date(start + b.duration_seconds * 1000).toISOString(),
          new Date(start).toISOString(),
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
        f = await one(q, "SELECT * FROM focus_sessions WHERE id=$1", [id]);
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
        const t = await one(q, "SELECT status FROM tasks WHERE id=$1", [
          f.task_id,
        ]);
        if (t.status !== "todo") fail("任务已取消或完成，请结束这个阶段", 409);
      }
      await q.query(
        "UPDATE focus_sessions SET status=$2,remaining_seconds=$3,deadline_at=$4,ended_at=$5,version=version+1 WHERE id=$1",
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
      await audit(q, a, "计时" + b.action, id, { remaining });
      return { ok: true };
    }),
  );
  app.get("/api/export.csv", async (req, reply) => {
    await auth(req, true);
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
    const rows = (await db.query("SELECT * FROM " + kind)).rows;
    const cell = (value: any) => {
      let s = value instanceof Date ? value.toISOString() : String(value ?? "");
      if (/^[=+\-@\t\r]/.test(s) && typeof value !== "number") s = "'" + s;
      return '"' + s.replaceAll('"', '""') + '"';
    };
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
    await auth(req, true);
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
    const result = await db.transaction(async (q) => {
      await q.query("SELECT id FROM families WHERE id=1 FOR UPDATE");
      const data: any = {
        format: "little-growth-export-v1",
        exportedAt: new Date().toISOString(),
      };
      for (const t of tables)
        data[t] = (await q.query("SELECT * FROM " + t)).rows;
      return data;
    });
    reply.header(
      "Content-Disposition",
      'attachment; filename="growth-data.json"',
    );
    return result;
  });
  app.get("/api/events", async (req, reply) => {
    const a = await auth(req);
    reply.hijack();
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    let closed = false,
      last = "";
    const send = async () => {
      try {
        if (closed) return;
        const s = await one(
          db,
          "SELECT revoked,expires_at FROM sessions WHERE id=$1",
          [a.id],
        );
        if (!s || s.revoked || new Date(s.expires_at).getTime() < Date.now()) {
          reply.raw.end();
          return;
        }
        const f = await one(db, "SELECT revision FROM families WHERE id=1");
        if (String(f.revision) !== last) {
          last = String(f.revision);
          reply.raw.write(`data: ${last}\n\n`);
        } else reply.raw.write(": keepalive\n\n");
      } catch {
        reply.raw.end();
      }
    };
    const timer = setInterval(send, 1500);
    reply.raw.on("close", () => {
      closed = true;
      clearInterval(timer);
    });
    void send();
  });
  app.get("/api/backup-status", async (req) => {
    await auth(req, true);
    try {
      return JSON.parse(
        await readFile(
          process.env.BACKUP_STATUS_PATH || ".data/backup-status.json",
          "utf8",
        ),
      );
    } catch {
      return {
        configured: false,
        message: "尚未检测到备份结果，请在部署时启用每日异地备份",
      };
    }
  });
  app.get("/api/health", async () => {
    await db.query("SELECT 1");
    return { ok: true, version };
  });
  const dir = resolve(options.staticDir || "dist");
  if (existsSync(dir)) {
    // Only files discovered under the built output are served; request paths never touch filesystem resolution.
    const files = new Map<string, string>();
    async function scan(folder: string, prefix: string) {
      for (const entry of await readdir(folder, { withFileTypes: true })) {
        if (entry.isDirectory())
          await scan(resolve(folder, entry.name), prefix + "/" + entry.name);
        else if (entry.isFile())
          files.set(prefix + "/" + entry.name, resolve(folder, entry.name));
      }
    }
    await scan(dir, "");
    const types: Record<string, string> = {
      html: "text/html; charset=utf-8",
      js: "text/javascript; charset=utf-8",
      css: "text/css; charset=utf-8",
      png: "image/png",
      svg: "image/svg+xml",
      webmanifest: "application/manifest+json",
    };
    app.setNotFoundHandler(async (req, reply) => {
      const path = req.url.split("?")[0];
      if (path.startsWith("/api") || !["GET", "HEAD"].includes(req.method))
        return reply.code(404).send({ error: "页面或接口不存在" });
      let file = files.get(path);
      if (!file && !path.split("/").pop()?.includes("."))
        file = files.get("/index.html");
      if (!file) return reply.code(404).send({ error: "文件不存在" });
      const ext = file.split(".").pop()!;
      reply.header(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
      );
      reply.header(
        "Cache-Control",
        path.startsWith("/assets/")
          ? "public, max-age=31536000, immutable"
          : "no-cache",
      );
      return reply
        .type(types[ext] || "application/octet-stream")
        .send(await readFile(file));
    });
  }
  return app;
}
