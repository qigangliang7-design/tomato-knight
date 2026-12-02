// API-only integration entry. Do not serve the legacy UI against this server.
import { readFile } from "node:fs/promises";
import { extname, resolve } from "node:path";
import Fastify from "fastify";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import { z } from "zod";
import type { Database } from "./db.js";
import { familyFail as fail } from "./family-context.js";
import { registerFamilyAuth } from "./family-auth.js";
import { registerFamilyBusiness } from "./family-business.js";
import { registerFamilyFocus } from "./family-focus.js";
import { registerFamilySavings } from "./family-savings.js";
import { registerFamilyState } from "./family-state.js";
import { registerFamilyEvents } from "./family-events.js";
import { registerFamilyExports } from "./family-export.js";
import { registerFamilyMembers } from "./family-members.js";
import { registerTrialRegistration } from "./trial-invites.js";
import { registerPlatformAuth } from "./platform-auth.js";
import { registerPlatformInvites } from "./platform-invites.js";
import { registerPlatformFamilies } from "./platform-families.js";
import { registerPlatformAudit } from "./platform-audit.js";
import { registerPlatformBackup } from "./platform-backup.js";
import { registerPasswordResets } from "./password-resets.js";

export function parseTrustProxy(value?: string | string[] | false): false | string[] {
  if (!value) return false;
  const items = (Array.isArray(value) ? value : value.split(","))
    .map((x) => x.trim())
    .filter(Boolean);
  if (!items.length) return false;
  if (items.length === 1 && ["false", "0", "off", "no"].includes(items[0].toLowerCase())) return false;
  for (const item of items) {
    if (["true", "1", "*", "all"].includes(item.toLowerCase()))
      throw new Error("TRUST_PROXY 不能设为无条件信任，请指定代理 IP、CIDR 或 loopback,uniquelocal");
  }
  return items;
}

export async function buildFamilyApp(
  db: Database,
  options: {
    setupToken: string;
    origin?: string;
    production?: boolean;
    trialRegistration?: boolean;
    staticDir?: string;
    trustProxy?: false | string | string[];
    backupStatusPath?: string;
  } = { setupToken: "" },
) {
  if (!(await db.query("SELECT id FROM schema_migrations WHERE id='004_multi_family'")).rows.length)
    throw new Error("多家庭服务需要先完成数据库迁移");
  const trustProxy = parseTrustProxy(options.trustProxy);
  const app = Fastify({ logger: false, bodyLimit: 128 * 1024, trustProxy });
  await app.register(cookie);
  await app.register(rateLimit, {
    max: 600,
    timeWindow: "1 minute",
    keyGenerator: (req) => req.ip,
  });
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
  registerFamilyAuth(app, db, options.production);
  registerFamilyBusiness(app, db);
  registerFamilyFocus(app, db);
  registerFamilySavings(app, db);
  registerFamilyState(app, db);
  registerFamilyEvents(app, db);
  registerFamilyExports(app, db);
  registerFamilyMembers(app, db, options);
  registerPlatformAuth(app, db, options.production);
  registerPlatformInvites(app, db);
  registerPlatformFamilies(app, db);
  registerPlatformAudit(app, db);
  registerPlatformBackup(app, db, { backupStatusPath: options.backupStatusPath });
  registerPasswordResets(app, db);
  if (options.trialRegistration) registerTrialRegistration(app, db, options.production);
  app.get("/api/health",{config:{rateLimit:false}},async()=>{await db.query("SELECT 1");return {ok:true,mode:options.staticDir?"multi-family":"multi-family-api",version:"1.2.0"};});
  if (options.staticDir) {
    const root = resolve(options.staticDir);
    const mime: Record<string, string> = {
      ".html": "text/html; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".webmanifest": "application/manifest+json; charset=utf-8",
      ".png": "image/png",
      ".svg": "image/svg+xml",
      ".ico": "image/x-icon",
    };
    app.get("/*", async (req, reply) => {
      if (req.url.startsWith("/api")) return reply.code(404).send({ error: "页面或接口不存在" });
      const pathname = req.url.split("?")[0];
      const spa = pathname === "/" || pathname === "/admin";
      const file = resolve(root, spa ? "index.html" : "." + pathname);
      if (!file.startsWith(root + "/")) return reply.code(404).send({ error: "页面或接口不存在" });
      try {
        const body = await readFile(file);
        if (spa || pathname === "/sw.js") reply.header("Cache-Control", "no-cache");
        else if (pathname.startsWith("/assets/")) reply.header("Cache-Control", "public, max-age=31536000, immutable");
        return reply.type(mime[extname(file)] || "application/octet-stream").send(body);
      } catch {
        return reply.code(404).send({ error: "页面或接口不存在" });
      }
    });
  }
  app.setNotFoundHandler((_req,reply)=>reply.code(404).send({error:"页面或接口不存在"}));
  return app;
}
