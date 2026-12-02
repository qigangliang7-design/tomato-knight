import { test, expect } from "@playwright/test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { database } from "../../server/db.js";
import { buildFamilyApp } from "../../server/family-app.js";
import { createInitialPlatformAdmin } from "../../server/platform-auth.js";

test.describe("独立代码审查修复：浏览器端回归验证 (P2-3, P2-4, P2-5)", () => {
  let dir = "";
  let backupStatusPath = "";
  let baseUrl = "";
  let app: Awaited<ReturnType<typeof buildFamilyApp>>;
  let db: Awaited<ReturnType<typeof database>>;
  let oldDataDir: string | undefined;

  test.beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "browser-audit-fixes-"));
    backupStatusPath = join(dir, "backup-status.json");
    oldDataDir = process.env.DATA_DIR;
    process.env.DATA_DIR = join(dir, "db");
    db = await database(undefined, { multiFamily: true });
    app = await buildFamilyApp(db, {
      setupToken: "browser-audit-token",
      production: false,
      staticDir: resolve("dist"),
      backupStatusPath,
    });
    const addr = await app.listen({ host: "127.0.0.1", port: 0 });
    baseUrl = addr;

    const host = new URL(baseUrl).host;
    const post = (path: string, payload: any, cookie = "") =>
      app.inject({
        method: "POST",
        url: "/api" + path,
        headers: { host, "x-growth-client": "1", origin: baseUrl, cookie },
        payload,
      });

    await post("/setup", {
      token: "browser-audit-token",
      username: "dad1",
      password: "dad1-password-123",
      nickname: "小豆",
    });
    await createInitialPlatformAdmin(db, "sysadmin", "sysadmin-pass-123");
    const adminLogin = await post("/admin/login", {
      username: "sysadmin",
      password: "sysadmin-pass-123",
    });
    const adminCookie = `${adminLogin.cookies[0].name}=${adminLogin.cookies[0].value}`;
    await post("/admin/families", { username: "onboardA", password: "initA-1234" }, adminCookie);
    await post("/admin/families", { username: "onboardB", password: "initB-1234" }, adminCookie);
  });

  test.afterAll(async () => {
    await app?.close();
    await db?.close();
    if (oldDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = oldDataDir;
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  test("P2-3 & P2-4: 首次登录与刷新保持改密页、同浏览器切号拦截错写、完成设置后进入家长管理", async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const pageA = await context.newPage();

    // 1. Login as onboardA (must_change_password=true) -> must land on onboarding page.
    await pageA.goto(baseUrl + "/");
    await pageA.getByLabel("家长账号").fill("onboardA");
    await pageA.getByLabel("密码").fill("initA-1234");
    await pageA.getByRole("button", { name: "进入家长管理" }).click();
    await expect(pageA.getByRole("heading", { name: "欢迎加入番茄小骑士！" })).toBeVisible();

    // 2. Reload -> still on onboarding page (verifyIdentity does not wipe mustChangePassword).
    await pageA.reload();
    await expect(pageA.getByRole("heading", { name: "欢迎加入番茄小骑士！" })).toBeVisible();

    // 3. Same browser switches cookie to onboardB in Tab B (without pageA reacting to BroadcastChannel).
    await pageA.evaluate(() => {
      // Simulate missed/raced BroadcastChannel by overriding it isn't needed if we pause/block session refresh on pageA.
    });
    await pageA.route("**/api/session", (route) => route.abort());
    const pageB = await context.newPage();
    await pageB.goto(baseUrl + "/");
    // Switch browser cookie directly to onboardB via login API on pageB.
    const switchRes = await pageB.request.post(baseUrl + "/api/login", {
      headers: { "x-growth-client": "1", origin: baseUrl },
      data: { username: "onboardB", password: "initB-1234" },
    });
    expect(switchRes.ok()).toBeTruthy();

    // Now pageA (still holding onboardA's identityHeaders, while browser cookie is onboardB) submits onboarding!
    await pageA.getByLabel("孩子的昵称").fill("误改B的昵称");
    await pageA.getByLabel(/设置新密码/).fill("wrong-target-88");
    await pageA.getByLabel("确认新密码").fill("wrong-target-88");
    await pageA.getByRole("button", { name: "完成设置，进入家长管理" }).click();
    await expect(pageA.getByRole("alert")).toContainText("登录身份已变化");

    // Verify onboardB's initial password is still intact and can complete onboarding cleanly.
    await pageB.reload();
    await expect(pageB.getByRole("heading", { name: "欢迎加入番茄小骑士！" })).toBeVisible();
    await pageB.getByLabel("孩子的昵称").fill("乐乐B");
    await pageB.getByLabel(/设置新密码/).fill("real-pass-B88");
    await pageB.getByLabel("确认新密码").fill("real-pass-B88");
    await pageB.getByRole("button", { name: "完成设置，进入家长管理" }).click();
    await expect(pageB.getByText("家长管理", { exact: true })).toBeVisible();
    await context.close();
  });

  test("P2-5: 家长设置页不再请求 /api/backup-status，管理后台正确展示备份状态", async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const legacyBackupCalls: string[] = [];
    page.on("request", (req) => {
      if (req.url().includes("/api/backup-status")) legacyBackupCalls.push(req.url());
    });

    // Parent logs in and opens Settings tab -> zero calls to /api/backup-status.
    await page.goto(baseUrl + "/");
    await page.getByLabel("家长账号").fill("dad1");
    await page.getByLabel("密码").fill("dad1-password-123");
    await page.getByRole("button", { name: "进入家长管理" }).click();
    await page.getByRole("button", { name: "设置", exact: true }).click();
    await expect(page.getByRole("heading", { name: "数据保存与导出" })).toBeVisible();
    expect(legacyBackupCalls).toEqual([]);

    // Admin logs in at /admin -> sees unconfigured, then healthy backup status.
    await page.goto(baseUrl + "/admin");
    await page.getByLabel("管理员账号").fill("sysadmin");
    await page.getByLabel("管理员密码").fill("sysadmin-pass-123");
    await page.getByRole("button", { name: "登录管理后台" }).click();
    await expect(page.getByText("服务器备份状态")).toBeVisible();
    await expect(page.getByText("未启用", { exact: true })).toBeVisible();

    // Write valid backup status file and reload -> shows normal.
    await writeFile(
      backupStatusPath,
      JSON.stringify({ configured: true, success: true, checkedAt: new Date().toISOString() }),
    );
    await page.reload();
    await expect(page.getByText(/正常 ·/)).toBeVisible();

    // Write corrupted file and reload -> shows error, never normal.
    await writeFile(backupStatusPath, "{corrupt");
    await page.reload();
    await expect(page.getByText("状态异常", { exact: true })).toBeVisible();
    await context.close();
  });
});
