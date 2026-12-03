import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
pg.types.setTypeParser(1082, (value) => value);
import { readFile, mkdir } from "node:fs/promises";
export interface Queryable {
  query(sql: string, values?: any[]): Promise<{ rows: any[] }>;
}
export interface Database extends Queryable {
  transaction<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
export async function database(url?: string, options: { multiFamily?: boolean } = {}): Promise<Database> {
  let db: Database;
  if (url) {
    const pool = new pg.Pool({ connectionString: url });
    db = {
      query: (s, v) => pool.query(s, v),
      transaction: async (fn) => {
        const c = await pool.connect();
        try {
          await c.query("BEGIN");
          const r = await fn(c);
          await c.query("COMMIT");
          return r;
        } catch (e) {
          await c.query("ROLLBACK");
          throw e;
        } finally {
          c.release();
        }
      },
      close: () => pool.end(),
    };
  } else {
    const path = process.env.DATA_DIR || ".data/postgres";
    await mkdir(path, { recursive: true });
    const p = new PGlite(path);
    db = {
      query: (s, v) => p.query(s, v),
      transaction: (fn) => p.transaction(fn),
      close: () => p.close(),
    };
  }
  const sql = await readFile(new URL("./schema.sql", import.meta.url), "utf8");
  // Same migration is used for the embedded development database and production PostgreSQL.
  if (url) await db.query(sql);
  else
    await db.transaction(async (q) => {
      for (const statement of sql.split(";").filter((s) => s.trim()))
        await q.query(statement);
    });
  await db.transaction(async (q) => {
    await q.query("SELECT id FROM families WHERE id=1 FOR UPDATE");
    await q.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations(id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
    );
    // Explicit opt-in for the new server. Existing startup/preview stays legacy.
    for (const id of [
      "001_pairing_no_expiry",
      "002_parents_bonus",
      "003_savings",
      ...(options.multiFamily ? ["004_multi_family", "005_trial_invites", "006_single_parent", "007_platform_sessions", "008_password_resets", "009_multi_savings_terms", "010_reward_icon", "011_weekly_game_limit", "012_parent_onboarding", "013_savings_settings", "014_unlimited_families"] : []),
    ]) {
      if (
        !(await q.query("SELECT id FROM schema_migrations WHERE id=$1", [id]))
          .rows.length
      ) {
        const migration = await readFile(
          new URL("./migrations/" + id + ".sql", import.meta.url),
          "utf8",
        );
        for (const statement of migration.split(";").filter((s) => s.trim()))
          await q.query(statement);
        await q.query("INSERT INTO schema_migrations(id) VALUES($1)", [id]);
      }
    }
  });
  return db;
}
