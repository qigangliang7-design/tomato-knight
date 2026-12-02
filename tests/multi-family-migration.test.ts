import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

// Test the staged migration directly, without touching preview/production data.
test("多家庭迁移保留旧数据，限制跨家庭关联及每家庭唯一记录", async () => {
  const db = new PGlite();
  const sql = (path: string) => readFile(new URL(path, import.meta.url), "utf8");
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  try {
    await db.exec(await sql("../server/schema.sql"));
    await db.exec(`INSERT INTO parents VALUES(1,'dad','hash-dad');
      UPDATE families SET nickname='原来的孩子',balance=18,revision=9;
      INSERT INTO sessions(id,token_hash,role,name,expires_at) VALUES
      ('${id(1)}','parent-token','parent','爸爸',now()+interval '30 days'),
      ('${id(2)}','child-token','child','iPad',now()+interval '30 days');`);
    for (const name of ["001_pairing_no_expiry", "002_parents_bonus", "003_savings"])
      await db.exec(await sql(`../server/migrations/${name}.sql`));
    await db.exec(`
      INSERT INTO parents(id,username,password_hash,display_name) VALUES(2,'mom','hash-mom','妈妈');
      INSERT INTO pairing_codes(code_hash) VALUES('unused-code');
      INSERT INTO tasks(id,title,category,icon,scheduled_date,estimated_seconds,points)
        VALUES('${id(3)}','语文','study','book','2026-11-19',900,2);
      INSERT INTO completions(id,task_id,awarded_points,award_date)
        VALUES('${id(4)}','${id(3)}',2,'2026-11-19');
      INSERT INTO rewards(id,title,cost) VALUES('${id(5)}','亲子游戏',30);
      INSERT INTO redemptions(id,reward_id,title,cost,reward_version,status)
        VALUES('${id(6)}','${id(5)}','亲子游戏',30,1,'pending');
      INSERT INTO ledger(id,amount,kind,source_id,business_date,description)
        VALUES('${id(7)}',2,'task','${id(4)}','2026-11-19','任务完成');
      INSERT INTO focus_sessions(id,task_id,kind,status,duration_seconds,remaining_seconds)
        VALUES('${id(8)}','${id(3)}','focus','paused',900,300);
      INSERT INTO focus_reviews(focus_id,factor,seconds,reviewer)
        VALUES('${id(8)}',2,600,'爸爸');
      UPDATE savings_wallet SET seconds=4500;
      INSERT INTO savings_terms(id,principal,status,started_at,matures_at)
        VALUES('${id(9)}',1800,'active',now(),now()+interval '30 days');
      INSERT INTO savings_requests(id,kind,term_id,term_version)
        VALUES('${id(10)}','withdraw','${id(9)}',1);
      INSERT INTO savings_history(id,kind,seconds,description,actor)
        VALUES('${id(11)}','review',600,'专注存入','爸爸');
      INSERT INTO audit_logs(id,actor_id,action,entity_id,details,actor_name)
        VALUES('${id(12)}','${id(1)}','测试','${id(3)}','{}','爸爸');
      INSERT INTO operations(request_id,actor_id,request_hash,result)
        VALUES('${id(13)}','${id(1)}','request-hash','{"ok":true}');
    `);
    const tables = ["families", "parents", "sessions", "pairing_codes", "tasks",
      "completions", "rewards", "redemptions", "ledger", "focus_sessions",
      "audit_logs", "operations", "savings_wallet", "focus_reviews", "savings_terms",
      "savings_requests", "savings_history"];
    const snapshots = new Map<string, Record<string, unknown>[]>();
    for (const table of tables)
      snapshots.set(table, (await db.query<Record<string, unknown>>(`SELECT * FROM ${table} ORDER BY 1`)).rows);
    const migration = await sql("../server/migrations/004_multi_family.sql");
    await db.transaction(async (q) => {
      // Same statement splitting as the application's migration loader.
      for (const statement of migration.split(";").filter((s) => s.trim()))
        await q.query(statement);
    });
    for (const table of tables) {
      const rows = (await db.query<Record<string, unknown>>(`SELECT * FROM ${table} ORDER BY 1`)).rows;
      const old = snapshots.get(table)!;
      assert.equal(rows.length, old.length, table);
      rows.forEach((row, i) => {
        if (table !== "families") assert.equal(row.family_id, 1, table);
        for (const [key, value] of Object.entries(old[i]))
          assert.deepEqual(row[table === "savings_wallet" && key === "id" ? "family_id" : key], value, `${table}.${key}`);
      });
    }
    assert.deepEqual((await db.query("SELECT family_role FROM parents ORDER BY id")).rows,
      [{ family_role: "owner" }, { family_role: "member" }]);
    assert.equal((await db.query<{ id: number }>("INSERT INTO families(nickname) VALUES('朋友的孩子') RETURNING id")).rows[0].id, 2);
    assert.equal((await db.query<{ id: number }>("INSERT INTO parents(family_id,family_role,username,password_hash) VALUES(2,'owner','friend','hash') RETURNING id")).rows[0].id, 3);
    await db.exec(`
      INSERT INTO parents(family_id,family_role,username,password_hash) VALUES(2,'member','friend-mom','hash');
      INSERT INTO savings_wallet(family_id) VALUES(2);
      INSERT INTO sessions(id,family_id,parent_id,token_hash,role,name,expires_at)
        VALUES('${id(20)}',2,3,'friend-token','parent','朋友',now()+interval '30 days');
      INSERT INTO focus_sessions(id,family_id,kind,status,duration_seconds,remaining_seconds)
        VALUES('${id(21)}',2,'focus','paused',900,900);
      INSERT INTO savings_terms(id,family_id,principal,status,started_at,matures_at)
        VALUES('${id(22)}',2,1800,'active',now(),now()+interval '30 days');
      INSERT INTO savings_requests(id,family_id,kind,term_id,term_version)
        VALUES('${id(23)}',2,'withdraw','${id(22)}',1);
      INSERT INTO operations(request_id,family_id,actor_id,request_hash,result)
        VALUES('${id(13)}',2,'${id(20)}','another-hash','{}');
    `);
    const rejected = async (statement: string, code: string) => {
      await assert.rejects(db.query(statement), (e: any) => e.code === code);
    };
    // New records must explicitly identify a real family.
    await rejected("INSERT INTO rewards(id,title,cost) VALUES(gen_random_uuid(),'漏填家庭',10)", "23502");
    await rejected("INSERT INTO savings_wallet(family_id) VALUES(999)", "23503");
    await rejected("INSERT INTO parents(family_id,family_role,username,password_hash) VALUES(2,'member','third','hash')", "23505");
    for (const statement of [
      `INSERT INTO focus_sessions(id,family_id,kind,status,duration_seconds,remaining_seconds) VALUES(gen_random_uuid(),2,'focus','running',900,900)`,
      `INSERT INTO savings_terms(id,family_id,principal,status,started_at,matures_at) VALUES(gen_random_uuid(),2,1800,'active',now(),now())`,
      `INSERT INTO savings_requests(id,family_id,kind) VALUES(gen_random_uuid(),2,'redeem')`,
    ]) await rejected(statement, "23505");
    // Existing row IDs cannot be linked to another family's records.
    for (const [table, assignment, where] of [
      ["sessions", "parent_id=1", `id='${id(20)}'`],
      ["focus_sessions", `task_id='${id(3)}'`, `id='${id(21)}'`],
      ["savings_requests", `term_id='${id(9)}'`, `id='${id(23)}'`],
      ["completions", "family_id=2", `id='${id(4)}'`],
      ["redemptions", "family_id=2", `id='${id(6)}'`],
      ["focus_reviews", "family_id=2", `focus_id='${id(8)}'`],
      ["audit_logs", "family_id=2", `id='${id(12)}'`],
      ["operations", `actor_id='${id(1)}'`, "family_id=2"],
    ]) await rejected(`UPDATE ${table} SET ${assignment} WHERE ${where}`, "23503");
    assert.equal((await db.query<{ balance: number }>("SELECT balance FROM families WHERE id=1")).rows[0].balance, 18);
    assert.equal(Number((await db.query<{ seconds: number | string }>("SELECT seconds FROM savings_wallet WHERE family_id=1")).rows[0].seconds), 4500);
    assert.equal(Number((await db.query<{ seconds: number | string }>("SELECT seconds FROM savings_wallet WHERE family_id=2")).rows[0].seconds), 0);
    // Restart bootstrap must not bring back global singleton indexes.
    await db.exec(await sql("../server/schema.sql"));
    assert.equal((await db.query("SELECT id FROM focus_sessions WHERE status='paused'")).rows.length, 2);
  } finally {
    await db.close();
  }
});
