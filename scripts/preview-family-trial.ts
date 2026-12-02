import { access, mkdir, readFile, rm } from "node:fs/promises";
import { randomBytes, randomUUID } from "node:crypto";
import { extname, resolve } from "node:path";
import { database } from "../server/db.js";
import { buildFamilyApp } from "../server/family-app.js";
import { createInitialPlatformAdmin } from "../server/platform-auth.js";
import { trialInvites } from "../server/trial-invites.js";

if (process.env.DATABASE_URL || process.env.NODE_ENV === "production")
  throw new Error("本地验收环境禁止连接云端或生产数据库");

const reset = process.argv.includes("--reset");
const dataDir = resolve(".data/preview-family-trial");
const webRoot = resolve(".data/family-web-build");
const port = 3005;
const origin = `http://127.0.0.1:${port}`;

try { await access(resolve(webRoot, "index.html")); }
catch { throw new Error("未找到多家庭前端构建产物，请通过 npm run preview:family 启动"); }

if (reset) await rm(dataDir, { recursive: true, force: true });
await mkdir(dataDir, { recursive: true });
process.env.DATA_DIR = dataDir;

const db = await database(undefined, { multiFamily: true });
const setupToken = randomBytes(24).toString("hex");
const app = await buildFamilyApp(db, { setupToken, origin, trialRegistration: true });

const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};
app.get("/*", async (req, reply) => {
  if (req.url.startsWith("/api") || req.method !== "GET")
    return reply.code(404).send({ error: "页面或接口不存在" });
  const path = req.url.split("?")[0];
  const file = resolve(webRoot, path === "/" || path === "/admin" ? "index.html" : "." + path);
  if (!file.startsWith(webRoot + "/")) return reply.code(404).send();
  try { return reply.type(mime[extname(file)] || "application/octet-stream").send(await readFile(file)); }
  catch { return reply.code(404).send(); }
});

let freshInviteCode: string | null = null;
if (!(await db.query("SELECT id FROM parents LIMIT 1")).rows.length) {
  const admin = await createInitialPlatformAdmin(db, "demo-admin", "demo-admin-pass-123");
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
  const post = async (url: string, data: Record<string, unknown>, cookie = "") => {
    const r = await app.inject({
      method: "POST", url: "/api" + url,
      headers: { "x-growth-client": "1", origin, ...(cookie ? { cookie } : {}) },
      payload: data,
    });
    if (r.statusCode !== 200) throw new Error(`预置数据失败 ${url}: ${r.body}`);
    return r;
  };
  const cookieOf = (r: { cookies: Array<{ name: string; value: string }> }) =>
    `${r.cookies[0].name}=${r.cookies[0].value}`;

  // Family 1: 原家庭（小豆）
  const f1 = await post("/setup", {
    token: setupToken, username: "family1-parent", password: "family1-pass-123", nickname: "小豆",
  });
  const c1 = cookieOf(f1);
  for (const [title, icon, description, points] of [
    ["语文：朗读 15 分钟", "📖", "大声朗读课文并和爸妈分享喜欢的一句话。", 2],
    ["数学：完成口算练习", "✏️", "按自己的节奏认真检查一遍。", 2],
  ] as const) {
    await post("/tasks", {
      request_id: randomUUID(), title, icon, description,
      category: "学习", scheduled_date: day, estimated_seconds: 900, points,
    }, c1);
  }
  await post("/rewards", {
    request_id: randomUUID(), title: "周末去公园骑车", description: "和爸妈一起户外放松。", cost: 10,
  }, c1);

  // Family 2: 试用家庭（小树），走真实邀请注册链路
  const invites = trialInvites(db);
  const usedInvite = await invites.issue(admin.id, "本地预置家庭2");
  const f2 = await post("/register", {
    code: usedInvite.code, username: "family2-parent", password: "family2-pass-123",
    nickname: "小树", acceptedTrial: true,
  });
  const c2 = cookieOf(f2);
  for (const [title, icon, description, points] of [
    ["英语：绘本跟读", "🎧", "听一遍音频再跟读一遍。", 3],
    ["运动：跳绳 5 分钟", "🏃", "注意热身和补水。", 2],
  ] as const) {
    await post("/tasks", {
      request_id: randomUUID(), title, icon, description,
      category: "生活", scheduled_date: day, estimated_seconds: 600, points,
    }, c2);
  }
  await post("/bonus", { request_id: randomUUID(), amount: 6, reason: "主动整理书桌（示例积分）" }, c2);

  // Pre-issue one ready-to-use invite code for testing registration of Family 3
  freshInviteCode = (await invites.issue(admin.id, "本地验收试用邀请")).code;
}

await app.listen({ host: "127.0.0.1", port });
console.log("\n=== 本地多家庭试用验收环境已启动 ===");
console.log(`家庭入口：${origin}/`);
console.log(`管理后台：${origin}/admin`);
console.log("数据目录：.data/preview-family-trial（与真实数据完全隔离；加 --reset 可重置）\n");
console.log("预置账号（仅本地演示）：");
console.log("  平台管理员：demo-admin      / demo-admin-pass-123");
console.log("  家庭1(小豆)：family1-parent / family1-pass-123");
console.log("  家庭2(小树)：family2-parent / family2-pass-123");
if (freshInviteCode) {
  console.log(`\n可用试用邀请码（用于体验注册第 3 个家庭）：${freshInviteCode}`);
} else {
  console.log("\n提示：当前使用已有本地体验数据，可在管理后台生成新的试用邀请码，或运行 npm run preview:family:reset 重置。");
}
console.log("按 Ctrl+C 停止服务。\n");

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.once(sig, async () => {
    await app.close();
    await db.close();
    process.exit(0);
  });
}
