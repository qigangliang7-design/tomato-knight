import { database } from "../server/db.js";
import { buildApp } from "../server/app.js";
import { randomBytes, randomUUID } from "node:crypto";
if (process.env.NODE_ENV === "production" || process.env.DATABASE_URL)
  throw new Error("预览只能使用独立本地测试数据库");
const emptyBalance = process.env.PREVIEW_EMPTY_BALANCE === "1";
process.env.DATA_DIR = emptyBalance ? ".data/preview-redemption-v1" : ".data/preview-savings-v1";
const db = await database();
const token = randomBytes(24).toString("hex");
const app = await buildApp(db, {
  setupToken: token,
  origin: "http://127.0.0.1:3001",
  preview: true,
});
if (!(await db.query("SELECT id FROM parents")).rows.length) {
  const setup = await app.inject({
    method: "POST",
    url: "/api/setup",
    headers: { "x-growth-client": "1" },
    payload: {
      token,
      username: "preview-dad",
      password: randomBytes(24).toString("hex"),
      nickname: "小朋友",
    },
  });
  if (setup.statusCode !== 200) throw new Error(setup.body);
  const cookie = setup.cookies[0].name + "=" + setup.cookies[0].value;
  const post = async (url: string, data: any) => {
    const r = await app.inject({
      method: "POST",
      url: "/api" + url,
      headers: { cookie, "x-growth-client": "1" },
      payload: { request_id: randomUUID(), ...data },
    });
    if (r.statusCode !== 200) throw new Error(r.body);
    return r.json();
  };
  await post("/parents", {
    username: "preview-mom",
    password: randomBytes(24).toString("hex"),
    display_name: "妈妈",
  });
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const tasks = [];
  for (const [title, icon, description] of [
    ["语文：读一篇小故事", "📖", "读完后，和爸妈说说你最喜欢的部分。"],
    ["数学：完成今天的练习", "✏️", "按自己的节奏，先做一小部分。"],
    ["英语：听读课文", "🎧", "认真听一遍，再跟着读一遍。"],
  ])
    tasks.push(
      (
        await post("/tasks", {
          title,
          icon,
          description,
          category: "学习",
          scheduled_date: day,
          estimated_seconds: 900,
          points: 2,
        })
      ).id,
    );
  if (!emptyBalance) {
  for (const [i, secs, factor] of [
    [0, 1800, 2],
    [1, 3600, 2],
    [2, 1800, 1],
    [0, 900, -1],
    [1, 1800, -1],
  ]) {
    const id = randomUUID();
    await db.query(
      "INSERT INTO focus_sessions(id,task_id,kind,status,duration_seconds,remaining_seconds,started_at,ended_at) VALUES($1,$2,'focus','finished',$3,0,now()-interval '2 hours',now()-interval '1 hour')",
      [id, tasks[i], secs],
    );
    if (factor >= 0)
      await post("/savings/review/" + id, { factor, version: 0 });
  }
  await post("/savings/request", { kind: "deposit" });
  const r = (
    await db.query("SELECT id FROM savings_requests WHERE status='pending'")
  ).rows[0];
  await post("/savings/requests/" + r.id + "/approve", {});
  await db.query(
    "UPDATE savings_terms SET started_at=now()-interval '12 days',matures_at=now()+interval '18 days' WHERE status='active'",
  );
  await post("/bonus", {
    amount: 6,
    reason: "一起完成今天的小计划（预览示例）",
  });
  }
  await post("/rewards", {
    title: "选择一次亲子游戏",
    description: "一起享受陪伴的时间。",
    cost: 30,
  });
}
await app.listen({ host: "127.0.0.1", port: 3001 });
console.log("本地储蓄罐预览：http://127.0.0.1:3001（测试数据，可切换身份）");
for (const sig of ["SIGINT", "SIGTERM"])
  process.on(sig, async () => {
    await app.close();
    await db.close();
    process.exit(0);
  });
