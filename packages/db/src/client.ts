import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as schema from "./schema.js";

export type Db = ReturnType<typeof createDb>["db"];
export type Sqlite = ReturnType<typeof createDb>["sqlite"];

/**
 * 仓库根：packages/db/src/client.ts → 往上三级（src → db → packages → 根）。
 * 构建后落在 packages/db/dist/client.js，往上三级同样是仓库根。
 *
 * 为什么需要它：以前默认路径按 process.cwd() 解析，
 * 跑 `pnpm --filter @ws/db migrate` 时 cwd 是 packages/db，
 * 于是库被建到 packages/db/data/app.db，而服务端读的是根目录那份，
 * 出现「迁移成功了但表不存在」的怪现象。
 */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

export function resolveDbPath(dbPath?: string) {
  let resolved: string;
  if (dbPath) {
    // 显式传入：尊重调用方的相对路径语义（测试里传的都是绝对临时路径）
    resolved = path.resolve(process.cwd(), dbPath);
  } else {
    const env = process.env.DATABASE_PATH;
    // 环境变量是项目级配置，相对路径按仓库根理解；绝对路径直接用
    resolved = env ? path.resolve(REPO_ROOT, env) : path.join(REPO_ROOT, "data/app.db");
  }
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  return resolved;
}

export function createDb(dbPath?: string) {
  const file = resolveDbPath(dbPath);
  const sqlite = new Database(file);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite, { schema });
  return { db, sqlite, file };
}

/** 以只读方式打开源库并生成一致性 SQLite 备份副本（不写入源库）。 */
export async function backupDbReadonly(srcPath: string, destPath: string) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const src = new Database(srcPath, { readonly: true });
  try {
    await src.backup(destPath);
  } finally {
    src.close();
  }
}

export function checkDbIntegrity(dbPath: string) {
  const conn = new Database(dbPath, { readonly: true });
  try {
    const integrity = conn.pragma("integrity_check", { simple: true });
    const fk = conn.pragma("foreign_key_check");
    return {
      integrity: String(integrity),
      foreignKeyErrors: Array.isArray(fk) ? fk.length : 0,
    };
  } finally {
    conn.close();
  }
}
