// Local API integration only. The existing UI/production entry stays unchanged.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { database } from "./db.js";
import { buildFamilyApp } from "./family-app.js";
if (process.env.NODE_ENV === "production" || process.env.DATABASE_URL)
  throw new Error("此入口仅用于独立本地多家庭联调");
process.env.DATA_DIR = ".data/family-api-integration";
await mkdir(process.env.DATA_DIR, { recursive: true });
const tokenFile = process.env.DATA_DIR + "/setup-token";
let token: string;
try { token = await readFile(tokenFile, "utf8"); }
catch (e: any) {
  if (e.code !== "ENOENT") throw e;
  token = randomBytes(24).toString("hex");
  await writeFile(tokenFile, token, { mode: 0o600, flag: "wx" });
}
const db = await database(undefined, { multiFamily: true });
const app = await buildFamilyApp(db, { setupToken: token, origin: "http://127.0.0.1:3003", trialRegistration: true });
try { await app.listen({ host: "127.0.0.1", port: 3002 }); }
catch (error) { await app.close(); await db.close(); throw error; }
console.log("多家庭 API 联调：http://127.0.0.1:3002（页面尚未接入）");
console.log("初始化口令保存在 " + tokenFile);
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, async () => { await app.close(); await db.close(); process.exit(0); });
