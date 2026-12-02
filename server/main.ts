import { database } from "./db.js";
import { buildFamilyApp, parseTrustProxy } from "./family-app.js";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
const production = process.env.NODE_ENV === "production";
if (production && (!process.env.DATABASE_URL || !process.env.APP_ORIGIN))
  throw new Error("生产部署必须配置 DATABASE_URL 和 APP_ORIGIN");
let token = process.env.SETUP_TOKEN;
if (!token) {
  await mkdir(".data", { recursive: true });
  try {
    token = await readFile(".data/setup-token", "utf8");
  } catch {
    token = randomBytes(24).toString("hex");
    await writeFile(".data/setup-token", token, { mode: 0o600 });
  }
}
const trialRegistration = process.env.TRIAL_REGISTRATION === "1";
const db = await database(process.env.DATABASE_URL, { multiFamily: true });
const app = await buildFamilyApp(db, {
  setupToken: token,
  origin: process.env.APP_ORIGIN,
  production,
  trialRegistration,
  staticDir: production ? "dist" : undefined,
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  backupStatusPath: process.env.BACKUP_STATUS_PATH,
});
await app.listen({
  port: Number(process.env.PORT || 3000),
  host: process.env.HOST || "127.0.0.1",
});
console.log(
  "番茄小骑士（多家庭版）运行于 http://" +
    (process.env.HOST || "127.0.0.1") +
    ":" +
    (process.env.PORT || 3000),
);
console.log(
  "首次初始化口令保存在 .data/setup-token（如已设置 SETUP_TOKEN，则使用该环境变量）。",
);
console.log(
  "试用邀请注册开关：" + (trialRegistration ? "已开启（TRIAL_REGISTRATION=1）" : "已关闭（默认）"),
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, async () => {
    await app.close();
    await db.close();
    process.exit(0);
  });
