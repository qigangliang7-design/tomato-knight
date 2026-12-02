import { readFile } from "node:fs/promises";
import type { FastifyInstance } from "fastify";
import type { Database } from "./db.js";
import { platformAuth } from "./platform-auth.js";

const STALE_MS = 36 * 3600 * 1000;

export type BackupStatusResponse = {
  status: "ok" | "stale" | "failed" | "unconfigured" | "error";
  configured: boolean;
  success: boolean;
  checkedAt: string | null;
  stale: boolean;
  message: string;
};

export async function readBackupStatus(
  filePath = process.env.BACKUP_STATUS_PATH || ".data/backup-status.json",
  nowMs = Date.now(),
): Promise<BackupStatusResponse> {
  let rawText: string;
  try {
    rawText = await readFile(filePath, "utf8");
  } catch (err: any) {
    if (err?.code === "ENOENT") {
      return {
        status: "unconfigured",
        configured: false,
        success: false,
        checkedAt: null,
        stale: false,
        message: "尚未检测到备份结果，请确认服务器已启用每日异地备份",
      };
    }
    return {
      status: "error",
      configured: false,
      success: false,
      checkedAt: null,
      stale: false,
      message: "备份状态文件无法读取，请检查服务器备份服务与权限",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return {
      status: "error",
      configured: false,
      success: false,
      checkedAt: null,
      stale: false,
      message: "备份状态文件格式异常，无法确认最近备份结果",
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      status: "error",
      configured: false,
      success: false,
      checkedAt: null,
      stale: false,
      message: "备份状态文件内容异常，无法确认最近备份结果",
    };
  }

  const data = parsed as Record<string, unknown>;
  if (typeof data.configured !== "boolean") {
    return {
      status: "error",
      configured: false,
      success: false,
      checkedAt: null,
      stale: false,
      message: "备份状态文件缺少必要字段，无法确认最近备份结果",
    };
  }

  if (!data.configured) {
    return {
      status: "unconfigured",
      configured: false,
      success: false,
      checkedAt: null,
      stale: false,
      message: "尚未启用服务器自动备份",
    };
  }

  if (typeof data.success !== "boolean") {
    return {
      status: "error",
      configured: false,
      success: false,
      checkedAt: null,
      stale: false,
      message: "备份状态文件缺少执行结果，无法确认最近备份是否成功",
    };
  }

  let checkedAt: string | null = null;
  let checkedMs = NaN;
  if (typeof data.checkedAt === "string" && data.checkedAt.trim()) {
    checkedMs = Date.parse(data.checkedAt);
    if (!Number.isNaN(checkedMs)) checkedAt = new Date(checkedMs).toISOString();
  }

  if (!data.success) {
    return {
      status: "failed",
      configured: true,
      success: false,
      checkedAt,
      stale: checkedAt !== null && nowMs - checkedMs > STALE_MS,
      message: "最近一次备份失败，请检查服务器备份日志",
    };
  }

  if (!checkedAt) {
    return {
      status: "error",
      configured: false,
      success: false,
      checkedAt: null,
      stale: false,
      message: "备份状态文件缺少有效的检查时间，无法确认最近备份是否成功",
    };
  }

  const stale = nowMs - checkedMs > STALE_MS;
  if (stale) {
    return {
      status: "stale",
      configured: true,
      success: true,
      checkedAt,
      stale: true,
      message: "最近备份已超过 36 小时，请检查服务器定时备份是否正常运行",
    };
  }

  return {
    status: "ok",
    configured: true,
    success: true,
    checkedAt,
    stale: false,
    message: "最近备份正常",
  };
}

export function registerPlatformBackup(
  app: FastifyInstance,
  db: Database,
  options: { backupStatusPath?: string } = {},
) {
  const auth = platformAuth(db);
  app.get("/api/admin/backup-status", async (req) => {
    await auth.authenticate(req);
    return readBackupStatus(options.backupStatusPath);
  });
}
