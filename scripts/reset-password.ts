import { database, type Database } from "../server/db.js";
import { randomBytes, randomUUID, scrypt as scryptCb } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const derive = promisify(scryptCb);

export async function resetParentPasswordByUsername(
  db: Database,
  rawUsername: string,
  rawPassword: string,
) {
  const username = rawUsername.trim();
  const password = rawPassword.trim();
  if (username.length < 3 || username.length > 40)
    throw new Error("目标家长账号格式无效（须为 3～40 字符）");
  if (password.length < 10 || password.length > 128)
    throw new Error("新密码须为 10～128 字符");
  const salt = randomBytes(16).toString("hex");
  const key = (await derive(password, salt, 64)) as Buffer;
  return db.transaction(async (q) => {
    const candidate = (
      await q.query(
        "SELECT id, family_id FROM parents WHERE username=$1 AND family_role='owner' AND disabled_at IS NULL",
        [username],
      )
    ).rows[0];
    if (!candidate) throw new Error("目标家长账号不存在或已停用");
    await q.query("SELECT id FROM families WHERE id=$1 FOR UPDATE", [candidate.family_id]);
    const parent = (
      await q.query(
        "SELECT id, family_id FROM parents WHERE id=$1 AND family_id=$2 AND family_role='owner' AND disabled_at IS NULL FOR UPDATE",
        [candidate.id, candidate.family_id],
      )
    ).rows[0];
    if (!parent) throw new Error("目标家长账号不存在或已停用");
    await q.query("UPDATE parents SET password_hash=$2 WHERE id=$1", [
      parent.id,
      salt + ":" + key.toString("hex"),
    ]);
    await q.query(
      "UPDATE sessions SET revoked=true WHERE family_id=$1 AND parent_id=$2",
      [parent.family_id, parent.id],
    );
    await q.query(
      "UPDATE password_resets SET revoked_at=clock_timestamp() WHERE parent_id=$1 AND used_at IS NULL AND revoked_at IS NULL",
      [parent.id],
    );
    await q.query(
      "INSERT INTO platform_audit(id,admin_id,action,entity_id,details) VALUES($1,NULL,'完成密码重置',$2,$3)",
      [randomUUID(), String(parent.id), JSON.stringify({ familyId: parent.family_id, source: "ops-cli" })],
    );
    return { familyId: parent.family_id as number, parentId: parent.id as number, username };
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.env.NODE_ENV === "production" && !process.env.DATABASE_URL)
    throw new Error("生产环境执行密码恢复必须配置 DATABASE_URL");
  const username = (process.env.PARENT_USERNAME || "").trim();
  if (!username)
    throw new Error("请通过环境变量 PARENT_USERNAME 指定目标家长账号（多家庭模式不再默认重置编号 1）");
  // Read from stdin rather than command arguments or shell history.
  let password = "";
  for await (const chunk of process.stdin) password += chunk;
  const db = await database(process.env.DATABASE_URL, { multiFamily: true });
  try {
    const result = await resetParentPasswordByUsername(db, username, password);
    console.log(
      `家长账号 ${result.username}（家庭 ${result.familyId}）密码已重置，旧家长登录与未使用的重置链接已失效。`,
    );
  } finally {
    await db.close();
  }
}
