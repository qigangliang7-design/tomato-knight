import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { database } from "../server/db.js";

test("旧版家庭迁移保留账号、余额和已配对设备，可重复启动", async () => {
  const dir = await mkdtemp(join(tmpdir(), "growth-migration-"));
  const path = join(dir, "db");
  const legacy = new PGlite(path);
  await legacy.exec(
    await readFile(new URL("../server/schema.sql", import.meta.url), "utf8"),
  );
  await legacy.exec(
    "INSERT INTO parents VALUES(1,'original','existing-hash'); UPDATE families SET balance=12; INSERT INTO sessions(id,token_hash,role,name,expires_at) VALUES('11111111-1111-4111-8111-111111111111','parent-token','parent','家长',now()+interval '30 days'),('22222222-2222-4222-8222-222222222222','child-token','child','iPad',now()+interval '30 days');",
  );
  await legacy.close();
  process.env.DATA_DIR = path;
  for (let i = 0; i < 2; i++) {
    const db = await database();
    try {
      assert.equal(
        (await db.query("SELECT balance FROM families")).rows[0].balance,
        12,
      );
      const p = (await db.query("SELECT * FROM parents")).rows[0];
      assert.equal(p.username, "original");
      assert.equal(p.password_hash, "existing-hash");
      const s = (await db.query("SELECT * FROM sessions ORDER BY role")).rows;
      assert.equal(s[0].parent_id, null);
      assert.equal(s[0].revoked, false);
      assert.equal(s[1].parent_id, 1);
      assert.equal(s[1].revoked, false);
      assert.equal(
        (await db.query("SELECT * FROM schema_migrations")).rows.length,
        3,
      );
    } finally {
      await db.close();
    }
  }
  await rm(dir, { recursive: true, force: true });
});
