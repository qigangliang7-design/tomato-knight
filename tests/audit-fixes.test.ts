import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { database, type Database } from "../server/db.js";
import { buildFamilyApp, parseTrustProxy } from "../server/family-app.js";
import { createInitialPlatformAdmin } from "../server/platform-auth.js";

const execFileAsync = promisify(execFile);

async function setupEnv(
  prefix: string,
  opts: { trustProxy?: false | string | string[]; backupStatusPath?: string } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  const oldDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = join(dir, "db");
  const db = await database(undefined, { multiFamily: true });
  const app = await buildFamilyApp(db, {
    setupToken: "test-setup",
    origin: "http://localhost",
    trustProxy: opts.trustProxy,
    backupStatusPath: opts.backupStatusPath,
  });
  const post = (
    path: string,
    data: any = {},
    cookie = "",
    extraHeaders: Record<string, string> = {},
    remoteAddress?: string,
  ) =>
    app.inject({
      method: "POST",
      url: "/api" + path,
      remoteAddress,
      headers: {
        "x-growth-client": "1",
        origin: "http://localhost",
        cookie,
        ...extraHeaders,
      },
      payload: data,
    });
  const get = (
    path: string,
    cookie = "",
    extraHeaders: Record<string, string> = {},
    remoteAddress?: string,
  ) =>
    app.inject({
      url: "/api" + path,
      remoteAddress,
      headers: { cookie, ...extraHeaders },
    });
  const cookieOf = (r: any) => `${r.cookies[0].name}=${r.cookies[0].value}`;
  const cleanup = async () => {
    await app.close();
    await db.close();
    if (oldDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = oldDataDir;
    await rm(dir, { recursive: true, force: true });
  };
  return { dir, db, app, post, get, cookieOf, cleanup };
}

test("P1-1: completeOnboarding 在鉴权后、事务前会话被撤销或家庭被暂停时必须失败，且已完成首次设置的账号不可复用", async () => {
  const dir = await mkdtemp(join(tmpdir(), "audit-p1-1-"));
  const oldDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = join(dir, "db");
  const rawDb = await database(undefined, { multiFamily: true });

  let beforeTxHook: (() => Promise<void>) | null = null;
  const wrappedDb: Database = {
    query: (s, v) => rawDb.query(s, v),
    transaction: async (fn) => {
      if (beforeTxHook) {
        const hook = beforeTxHook;
        beforeTxHook = null;
        await hook();
      }
      return rawDb.transaction(fn);
    },
    close: () => rawDb.close(),
  };

  const app = await buildFamilyApp(wrappedDb, {
    setupToken: "test-setup",
    origin: "http://localhost",
  });
  const post = (path: string, data: any = {}, cookie = "") =>
    app.inject({
      method: "POST",
      url: "/api" + path,
      headers: { "x-growth-client": "1", origin: "http://localhost", cookie },
      payload: data,
    });
  const cookieOf = (r: any) => `${r.cookies[0].name}=${r.cookies[0].value}`;

  try {
    await post("/setup", {
      token: "test-setup",
      username: "owner1",
      password: "owner1-pass-123",
      nickname: "大宝",
    });
    await createInitialPlatformAdmin(rawDb, "admin1", "admin1-pass-123");
    const adminCookie = cookieOf(
      await post("/admin/login", { username: "admin1", password: "admin1-pass-123" }),
    );
    const created = await post(
      "/admin/families",
      { username: "dad2", password: "init-pass-2" },
      adminCookie,
    );
    assert.equal(created.statusCode, 200);
    const f2Id = created.json().id;

    // 1. Revoke session in the window between authenticate() and db.transaction().
    const login1 = await post("/login", { username: "dad2", password: "init-pass-2" });
    assert.equal(login1.statusCode, 200);
    const cookie1 = cookieOf(login1);
    const origNickname = (await rawDb.query("SELECT nickname FROM families WHERE id=$1", [f2Id])).rows[0].nickname;

    beforeTxHook = async () => {
      await rawDb.query("UPDATE sessions SET revoked=true WHERE family_id=$1", [f2Id]);
    };
    const raced = await post(
      "/parent/complete-onboarding",
      { nickname: "被篡改昵称", password: "hijacked-pass-88" },
      cookie1,
    );
    assert.equal(raced.statusCode, 401);
    // Neither password nor nickname changed.
    assert.equal(
      (await rawDb.query("SELECT nickname FROM families WHERE id=$1", [f2Id])).rows[0].nickname,
      origNickname,
    );
    assert.equal((await post("/login", { username: "dad2", password: "hijacked-pass-88" })).statusCode, 401);
    assert.equal((await post("/login", { username: "dad2", password: "init-pass-2" })).statusCode, 200);

    // 2. Suspend family in the window between authenticate() and db.transaction().
    const login2 = await post("/login", { username: "dad2", password: "init-pass-2" });
    const cookie2 = cookieOf(login2);
    beforeTxHook = async () => {
      await rawDb.query("UPDATE families SET status='suspended' WHERE id=$1", [f2Id]);
    };
    const suspended = await post(
      "/parent/complete-onboarding",
      { nickname: "暂停期间昵称", password: "suspended-pass-88" },
      cookie2,
    );
    assert.equal(suspended.statusCode, 403);
    await rawDb.query("UPDATE families SET status='active' WHERE id=$1", [f2Id]);
    assert.equal(
      (await rawDb.query("SELECT nickname FROM families WHERE id=$1", [f2Id])).rows[0].nickname,
      origNickname,
    );

    // 3. Normal onboarding succeeds.
    const ok = await post(
      "/parent/complete-onboarding",
      { nickname: "乐乐", password: "real-new-pass-88" },
      cookie2,
    );
    assert.equal(ok.statusCode, 200);
    assert.equal(
      (await rawDb.query("SELECT nickname FROM families WHERE id=$1", [f2Id])).rows[0].nickname,
      "乐乐",
    );

    // 4. Already-onboarded account cannot reuse complete-onboarding to change password.
    const repeat = await post(
      "/parent/complete-onboarding",
      { nickname: "再次改名", password: "another-pass-99" },
      cookie2,
    );
    assert.equal(repeat.statusCode, 409);
    assert.equal(
      (await rawDb.query("SELECT nickname FROM families WHERE id=$1", [f2Id])).rows[0].nickname,
      "乐乐",
    );
    assert.equal((await post("/login", { username: "dad2", password: "another-pass-99" })).statusCode, 401);
    assert.equal((await post("/login", { username: "dad2", password: "real-new-pass-88" })).statusCode, 200);
  } finally {
    await app.close();
    await rawDb.close();
    if (oldDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = oldDataDir;
    await rm(dir, { recursive: true, force: true });
  }
});

test("P1-2: 可信代理与限流隔离（不同真实来源不共享登录额度、伪造 XFF 不可绕过、多设备同步不频繁 429）", async () => {
  assert.throws(() => parseTrustProxy("true"), /无条件信任/);
  assert.throws(() => parseTrustProxy("*"), /无条件信任/);
  assert.deepEqual(parseTrustProxy("loopback,uniquelocal"), ["loopback", "uniquelocal"]);
  assert.equal(parseTrustProxy("false"), false);
  assert.equal(parseTrustProxy(undefined), false);

  const env = await setupEnv("audit-p1-2-", { trustProxy: "loopback,uniquelocal" });
  try {
    const setup = await env.post("/setup", {
      token: "test-setup",
      username: "dad1",
      password: "dad1-pass-123",
      nickname: "小豆",
    });
    assert.equal(setup.statusCode, 200);
    const parentCookie = env.cookieOf(setup);

    // Family A behind Caddy (172.18.0.3) fails login 8 times -> 9th is 429.
    for (let i = 0; i < 8; i++) {
      const r = await env.post(
        "/login",
        { username: "dad1", password: "wrong-password" },
        "",
        { "x-forwarded-for": "198.51.100.10" },
        "172.18.0.3",
      );
      assert.equal(r.statusCode, 401);
    }
    const blockedA = await env.post(
      "/login",
      { username: "dad1", password: "wrong-password" },
      "",
      { "x-forwarded-for": "198.51.100.10" },
      "172.18.0.3",
    );
    assert.equal(blockedA.statusCode, 429);

    // Family B behind the same Caddy (172.18.0.3) has its own IP quota and logs in normally!
    const okB = await env.post(
      "/login",
      { username: "dad1", password: "dad1-pass-123" },
      "",
      { "x-forwarded-for": "203.0.113.20" },
      "172.18.0.3",
    );
    assert.equal(okB.statusCode, 200);

    // Direct untrusted client spoofing X-Forwarded-For cannot bypass rate limit.
    for (let i = 0; i < 8; i++) {
      const r = await env.post(
        "/login",
        { username: "dad1", password: "wrong" },
        "",
        { "x-forwarded-for": `198.51.100.${100 + i}` },
        "198.51.100.99",
      );
      assert.equal(r.statusCode, 401);
    }
    const spoofBlocked = await env.post(
      "/login",
      { username: "dad1", password: "wrong" },
      "",
      { "x-forwarded-for": "198.51.100.250" },
      "198.51.100.99",
    );
    assert.equal(spoofBlocked.statusCode, 429);

    // Spoofed leftmost XFF behind Caddy cannot bypass rate limit either.
    for (let i = 0; i < 8; i++) {
      const r = await env.post(
        "/login",
        { username: "dad1", password: "wrong" },
        "",
        { "x-forwarded-for": `9.9.9.${i}, 198.51.100.55` },
        "172.18.0.3",
      );
      assert.equal(r.statusCode, 401);
    }
    const spoofBehindProxyBlocked = await env.post(
      "/login",
      { username: "dad1", password: "wrong" },
      "",
      { "x-forwarded-for": "9.9.9.99, 198.51.100.55" },
      "172.18.0.3",
    );
    assert.equal(spoofBehindProxyBlocked.statusCode, 429);

    // Multi-device normal sync from one home IP (50+ polling requests) succeeds without 429
    // and does not exhaust /api/login quota.
    for (let i = 0; i < 50; i++) {
      const st = await env.get(
        "/state",
        parentCookie,
        { "x-forwarded-for": "203.0.113.30" },
        "172.18.0.3",
      );
      assert.equal(st.statusCode, 200);
    }
    const loginStillWorks = await env.post(
      "/login",
      { username: "dad1", password: "dad1-pass-123" },
      "",
      { "x-forwarded-for": "203.0.113.30" },
      "172.18.0.3",
    );
    assert.equal(loginStillWorks.statusCode, 200);
  } finally {
    await env.cleanup();
  }
});

test("P2-3 & P2-4: 首次改密未完成时服务端拦截业务接口，且 completeOnboarding 校验身份头一致性", async () => {
  const env = await setupEnv("audit-p2-34-");
  try {
    await env.post("/setup", {
      token: "test-setup",
      username: "dad1",
      password: "dad1-pass-123",
      nickname: "小豆",
    });
    await createInitialPlatformAdmin(env.db, "sysadmin", "sysadmin-pass-123");
    const adminCookie = env.cookieOf(
      await env.post("/admin/login", { username: "sysadmin", password: "sysadmin-pass-123" }),
    );

    const famA = (
      await env.post("/admin/families", { username: "famA", password: "initA-1234" }, adminCookie)
    ).json();
    const famB = (
      await env.post("/admin/families", { username: "famB", password: "initB-1234" }, adminCookie)
    ).json();

    const loginA = await env.post("/login", { username: "famA", password: "initA-1234" });
    const cookieA = env.cookieOf(loginA);
    const sessionA = (await env.get("/session", cookieA)).json();
    assert.equal(sessionA.mustChangePassword, true);

    const loginB = await env.post("/login", { username: "famB", password: "initB-1234" });
    const cookieB = env.cookieOf(loginB);
    const sessionB = (await env.get("/session", cookieB)).json();
    assert.equal(sessionB.mustChangePassword, true);

    // P2-3: Business endpoints blocked while must_change_password=true.
    assert.equal((await env.get("/state", cookieA)).statusCode, 403);
    assert.equal((await env.get("/events", cookieA)).statusCode, 403);
    assert.equal((await env.get("/export", cookieA)).statusCode, 403);
    assert.equal(
      (
        await env.post(
          "/bonus",
          { request_id: randomUUID(), amount: 5, reason: "绕过测试" },
          cookieA,
        )
      ).statusCode,
      403,
    );
    assert.equal(
      (await env.post("/pairing-code", { request_id: randomUUID() }, cookieA)).statusCode,
      403,
    );

    // P2-4: Identity header mismatch returns 409 and changes neither family.
    const wrongFamily = await env.post(
      "/parent/complete-onboarding",
      { nickname: "错写B", password: "new-pass-888" },
      cookieB,
      {
        "x-growth-family": String(sessionA.familyId),
        "x-growth-session": sessionA.sessionId,
      },
    );
    assert.equal(wrongFamily.statusCode, 409);

    const wrongSession = await env.post(
      "/parent/complete-onboarding",
      { nickname: "错写B2", password: "new-pass-888" },
      cookieB,
      {
        "x-growth-family": String(sessionB.familyId),
        "x-growth-session": sessionA.sessionId,
      },
    );
    assert.equal(wrongSession.statusCode, 409);

    // Verify neither family A nor B was altered.
    assert.equal(
      (await env.post("/login", { username: "famA", password: "initA-1234" })).statusCode,
      200,
    );
    assert.equal(
      (await env.post("/login", { username: "famB", password: "initB-1234" })).statusCode,
      200,
    );

    // Matching headers succeed.
    const okB = await env.post(
      "/parent/complete-onboarding",
      { nickname: "小宝B", password: "real-pass-B8" },
      cookieB,
      {
        "x-growth-family": String(sessionB.familyId),
        "x-growth-session": sessionB.sessionId,
      },
    );
    assert.equal(okB.statusCode, 200);

    // After onboarding, business APIs work normally.
    const stateB = await env.get("/state", cookieB);
    assert.equal(stateB.statusCode, 200);
    assert.equal(stateB.json().family.nickname, "小宝B");
    const bonusB = await env.post(
      "/bonus",
      { request_id: randomUUID(), amount: 5, reason: "正常奖励" },
      cookieB,
      {
        "x-growth-family": String(sessionB.familyId),
        "x-growth-session": sessionB.sessionId,
      },
    );
    assert.equal(bonusB.statusCode, 200);

    // Logout remains allowed while must_change_password=true.
    assert.equal((await env.post("/logout", {}, cookieA)).statusCode, 200);
  } finally {
    await env.cleanup();
  }
});

test("P2-5: 平台管理员备份状态接口权限、状态分类与异常兜底（不泄露路径/凭据，读取失败不显示成功）", async () => {
  const statusDir = await mkdtemp(join(tmpdir(), "audit-p2-5-"));
  const statusPath = join(statusDir, "status.json");
  const env = await setupEnv("audit-p2-5-db-", { backupStatusPath: statusPath });
  try {
    const setup = await env.post("/setup", {
      token: "test-setup",
      username: "dad1",
      password: "dad1-pass-123",
      nickname: "小豆",
    });
    const parentCookie = env.cookieOf(setup);
    await createInitialPlatformAdmin(env.db, "sysadmin", "sysadmin-pass-123");
    const adminCookie = env.cookieOf(
      await env.post("/admin/login", { username: "sysadmin", password: "sysadmin-pass-123" }),
    );

    // Unauthenticated and parent cannot access /api/admin/backup-status.
    assert.equal((await env.get("/admin/backup-status")).statusCode, 401);
    assert.equal((await env.get("/admin/backup-status", parentCookie)).statusCode, 401);

    // 1. Missing file -> unconfigured.
    const rMissing = await env.get("/admin/backup-status", adminCookie);
    assert.equal(rMissing.statusCode, 200);
    assert.equal(rMissing.json().status, "unconfigured");
    assert.equal(rMissing.json().success, false);
    assert.ok(!rMissing.body.includes(statusPath));

    // 2. Fresh success -> ok.
    const nowIso = new Date().toISOString();
    await writeFile(
      statusPath,
      JSON.stringify({
        configured: true,
        success: true,
        checkedAt: nowIso,
        repository: "s3:https://secret-bucket/repo",
        secret: "super-secret-password",
      }),
    );
    const rOk = await env.get("/admin/backup-status", adminCookie);
    assert.equal(rOk.statusCode, 200);
    assert.equal(rOk.json().status, "ok");
    assert.equal(rOk.json().success, true);
    assert.equal(rOk.json().stale, false);
    assert.ok(!rOk.body.includes("secret-bucket"));
    assert.ok(!rOk.body.includes("super-secret-password"));

    // 3. Stale (>36h) -> stale.
    const oldIso = new Date(Date.now() - 40 * 3600 * 1000).toISOString();
    await writeFile(
      statusPath,
      JSON.stringify({ configured: true, success: true, checkedAt: oldIso }),
    );
    const rStale = await env.get("/admin/backup-status", adminCookie);
    assert.equal(rStale.json().status, "stale");
    assert.equal(rStale.json().stale, true);

    // 4. Failed backup -> failed, never leaks raw message/path.
    await writeFile(
      statusPath,
      JSON.stringify({
        configured: true,
        success: false,
        checkedAt: nowIso,
        message: "restic failed at /var/secret/repo with key AKIA123",
      }),
    );
    const rFailed = await env.get("/admin/backup-status", adminCookie);
    assert.equal(rFailed.json().status, "failed");
    assert.equal(rFailed.json().success, false);
    assert.ok(!rFailed.body.includes("/var/secret"));
    assert.ok(!rFailed.body.includes("AKIA123"));

    // 5. Corrupted JSON -> error, success=false.
    await writeFile(statusPath, "{not-valid-json");
    const rCorrupt = await env.get("/admin/backup-status", adminCookie);
    assert.equal(rCorrupt.json().status, "error");
    assert.equal(rCorrupt.json().success, false);

    // 6. Success without valid checkedAt -> error, success=false.
    await writeFile(statusPath, JSON.stringify({ configured: true, success: true }));
    const rNoTime = await env.get("/admin/backup-status", adminCookie);
    assert.equal(rNoTime.json().status, "error");
    assert.equal(rNoTime.json().success, false);
  } finally {
    await env.cleanup();
    await rm(statusDir, { recursive: true, force: true });
  }
});

test("P2-6: 升级脚本隔离演练（容器创建失败、进程退出、健康检查超时、迁移已执行不盲目回退、正常升级）", async () => {
  const scriptPath = resolve("deploy/upgrade-multi-family.sh");

  async function runScenario(scenario: string) {
    const base = await mkdtemp(join(tmpdir(), `upgrade-drill-${scenario}-`));
    const live = join(base, "live");
    const release = join(base, "release");
    const backups = join(base, "backups");
    const logFile = join(base, "docker.log");
    const stateDir = join(base, "mock-state");
    await mkdir(join(live, "deploy"), { recursive: true });
    await mkdir(join(release, "deploy"), { recursive: true });
    await mkdir(backups, { recursive: true });
    await mkdir(stateDir, { recursive: true });

    await writeFile(join(live, ".env"), "DB_PASSWORD=keep-me\nAPP_DOMAIN=example.test\n");
    await writeFile(join(live, "compose.yaml"), "services:\n  app:\n    image: little-growth-app:old\n");
    await writeFile(join(live, "version.txt"), "old-version\n");
    await writeFile(join(release, "compose.yaml"), "services:\n  app:\n    image: little-growth-app:new\n");
    await writeFile(join(release, "version.txt"), "new-version\n");
    await writeFile(join(release, "deploy", "upgrade-multi-family.sh"), await readFile(scriptPath, "utf8"));
    await chmod(join(release, "deploy", "upgrade-multi-family.sh"), 0o755);

    const mockDocker = join(base, "mock-docker.sh");
    await writeFile(
      mockDocker,
      `#!/usr/bin/env bash
set -euo pipefail
echo "$*" >> "${logFile}"
SCENARIO="${scenario}"
STATE_DIR="${stateDir}"

if [[ "$1" == "inspect" ]]; then
  fmt="$3"
  if [[ "$fmt" == "{{.Image}}" ]]; then echo "sha256:oldimage123"; exit 0; fi
  if [[ "$fmt" == "{{.Config.Image}}" ]]; then echo "little-growth-app:latest"; exit 0; fi
  if [[ "$SCENARIO" == "exit-no-mig" || "$SCENARIO" == "exit-with-mig" ]]; then
    echo "exited|1|none"
  elif [[ "$SCENARIO" == "health-timeout" ]]; then
    echo "running|0|starting"
  else
    echo "running|0|healthy"
  fi
  exit 0
fi

if [[ "$1" == "tag" ]]; then
  exit 0
fi

if [[ "$1" == "compose" ]]; then
  shift
  while [[ $# -gt 0 ]]; do
    case "$1" in
      -p|--project-directory|-f|--env-file) shift 2 ;;
      *) break ;;
    esac
  done
  sub="\${1:-}"
  shift || true
  case "$sub" in
    ps)
      svc="\${@: -1}"
      if [[ "$svc" == "app" ]]; then
        if [[ "$SCENARIO" == "no-container" && -f "$STATE_DIR/up_called" ]]; then
          echo ""
        else
          echo "app-container-1"
        fi
      elif [[ "$svc" == "db" ]]; then echo "db-container-1"
      elif [[ "$svc" == "caddy" ]]; then echo "caddy-container-1"
      else echo "NAME STATUS"; fi
      ;;
    build|stop|start|logs)
      exit 0
      ;;
    run)
      if [[ "$SCENARIO" == "pre-switch-fail" ]]; then
        echo "dry-run migration failed" >&2
        exit 1
      fi
      exit 0
      ;;
    up)
      touch "$STATE_DIR/up_called"
      if [[ "$SCENARIO" == "create-fail" && ! -f "$STATE_DIR/rollback_up" ]]; then
        touch "$STATE_DIR/rollback_up"
        echo "container creation failed" >&2
        exit 1
      fi
      if [[ "$SCENARIO" == "exit-with-mig" ]]; then
        touch "$STATE_DIR/migrated"
      fi
      exit 0
      ;;
    exec)
      # skip -T
      if [[ "\${1:-}" == "-T" ]]; then shift; fi
      svc="$1"; shift
      if [[ "$svc" == "db" ]]; then
        cmd="$1"; shift
        case "$cmd" in
          pg_dump) echo "PGDMP-mock-backup-bytes" ;;
          createdb|pg_restore|dropdb) exit 0 ;;
          psql)
            if [[ "$*" == *"schema_migrations"* ]]; then
              echo "001_pairing_no_expiry"
              echo "002_parents_bonus"
              echo "003_savings"
              if [[ -f "$STATE_DIR/migrated" ]]; then
                echo "004_multi_family"
                echo "012_parent_onboarding"
              fi
            else
              echo "1|5|10|50|2|3|4|1"
            fi
            ;;
        esac
      elif [[ "$svc" == "caddy" ]]; then
        if [[ "$SCENARIO" == "health-timeout" ]]; then
          exit 1
        fi
        echo '{"ok":true,"mode":"multi-family","version":"1.2.0"}'
      fi
      ;;
  esac
  exit 0
fi
`,
    );
    await chmod(mockDocker, 0o755);

    try {
      const res = await execFileAsync(join(release, "deploy", "upgrade-multi-family.sh"), [], {
        env: {
          ...process.env,
          LIVE_DIR: live,
          BACKUP_BASE: backups,
          DOCKER_BIN: mockDocker,
          USE_SUDO: "0",
          HEALTH_TIMEOUT: "2",
          HEALTH_INTERVAL: "0",
        },
      });
      return {
        code: 0,
        stdout: res.stdout,
        stderr: res.stderr,
        dockerLog: await readFile(logFile, "utf8"),
        liveEnv: await readFile(join(live, ".env"), "utf8"),
        liveCompose: await readFile(join(live, "compose.yaml"), "utf8"),
        cleanup: () => rm(base, { recursive: true, force: true }),
      };
    } catch (err: any) {
      return {
        code: err.code ?? 1,
        stdout: err.stdout || "",
        stderr: err.stderr || "",
        dockerLog: await readFile(logFile, "utf8"),
        liveEnv: await readFile(join(live, ".env"), "utf8"),
        liveCompose: await readFile(join(live, "compose.yaml"), "utf8"),
        cleanup: () => rm(base, { recursive: true, force: true }),
      };
    }
  }

  // Scenario 1: Failure before switch -> restarts old app via compose start app.
  const s1 = await runScenario("pre-switch-fail");
  try {
    assert.notEqual(s1.code, 0);
    assert.match(s1.stdout, /升级在切换前中止/);
    assert.match(s1.dockerLog, /compose .* start app/);
    assert.match(s1.liveEnv, /DB_PASSWORD=keep-me/);
  } finally {
    await s1.cleanup();
  }

  // Scenario 2: Container creation fails, DB unchanged -> rolls back code + old image tag + recreates old app.
  const s2 = await runScenario("create-fail");
  try {
    assert.notEqual(s2.code, 0);
    assert.match(s2.stdout, /未执行新迁移.*自动回退/);
    assert.match(s2.dockerLog, /tag little-growth-before:.* little-growth-app:latest/);
    assert.match(s2.liveCompose, /little-growth-app:old/);
    assert.match(s2.liveEnv, /DB_PASSWORD=keep-me/);
  } finally {
    await s2.cleanup();
  }

  // Scenario 3: New container exits immediately, DB unchanged -> detected from outside & rolls back safely.
  const s3 = await runScenario("exit-no-mig");
  try {
    assert.notEqual(s3.code, 0);
    assert.match(s3.stderr, /新应用容器进程已退出/);
    assert.match(s3.stdout, /未执行新迁移.*自动回退/);
    assert.match(s3.liveCompose, /little-growth-app:old/);
  } finally {
    await s3.cleanup();
  }

  // Scenario 4: New container exits AFTER DB migrations applied -> does NOT blindly roll back old image!
  const s4 = await runScenario("exit-with-mig");
  try {
    assert.notEqual(s4.code, 0);
    assert.match(s4.stderr, /新应用容器进程已退出/);
    assert.match(s4.stdout, /已执行新迁移.*不会盲目回退/);
    assert.match(s4.stdout, /004_multi_family/);
    assert.match(s4.stdout, /方案 A/);
    assert.match(s4.stdout, /方案 B/);
    assert.doesNotMatch(s4.dockerLog, /tag little-growth-before:.* little-growth-app:latest/);
  } finally {
    await s4.cleanup();
  }

  // Scenario 5: Health check timeout -> detected from outside, rolls back if DB unchanged.
  const s5 = await runScenario("health-timeout");
  try {
    assert.notEqual(s5.code, 0);
    assert.match(s5.stderr, /外部健康检查超时/);
    assert.match(s5.stdout, /未执行新迁移.*自动回退/);
  } finally {
    await s5.cleanup();
  }

  // Scenario 6: Happy path -> succeeds cleanly.
  const s6 = await runScenario("happy");
  try {
    assert.equal(s6.code, 0, s6.stderr);
    assert.match(s6.stdout, /多家庭版 1\.2\.0 升级成功/);
    assert.match(s6.liveCompose, /little-growth-app:new/);
    assert.match(s6.liveEnv, /DB_PASSWORD=keep-me/);
  } finally {
    await s6.cleanup();
  }
});
