import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { createDb } from "./client.js";
import { ensureFts } from "./fts.js";
import { canonicalPath, sameFile, validateMigrationTimeline, type MigrationJournal } from "./migration-guards.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const RETIRED_TABLES = ["contents", "artifacts", "qc_reports", "content_variants", "publish_records", "reviews", "content_metrics", "content_metric_samples", "content_publications", "content_campaigns", "metric_snapshots"];

function tableExists(sqlite: ReturnType<typeof createDb>["sqlite"], name: string) {
  return Boolean(sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

/** 在迁移事务前保护旧数据；任一项不满足即抛错，旧表与业务数据保持原样。 */
function guardP3b5(sqlite: ReturnType<typeof createDb>["sqlite"]) {
  const existing = RETIRED_TABLES.filter((table) => tableExists(sqlite, table));
  if (!existing.length) return;
  const nonempty = existing.filter((table) => Number((sqlite.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get() as { n: number }).n) > 0);
  if (nonempty.length) throw new Error(`P3b-5 拒绝删除非空旧表：${nonempty.join(",")}`);
  if (tableExists(sqlite, "fts_docs")) {
    const nonSpec = Number((sqlite.prepare("SELECT COUNT(*) AS n FROM fts_docs WHERE entity_type <> 'spec'").get() as { n: number }).n);
    if (nonSpec > 0) throw new Error("P3b-5 拒绝删除含创作数据的旧 FTS；请先迁移到 v2");
  }
}

export function resolveProductionDbPath() {
  return canonicalPath(path.resolve(here, "../../../data/app.db"));
}

export function assertMigrationAllowed(file: string, dbPath?: string) {
  // 不能用「是否传参」判断生产库：显式路径、DATABASE_PATH 与符号链接都需识别。
  if (process.env.WS_ALLOW_DEFAULT_DB_MIGRATION === "1") return;
  if (!dbPath && !process.env.DATABASE_PATH) {
    throw new Error(
      "默认生产库迁移已禁用：请显式传入隔离数据库路径；确需迁移生产库时设置 WS_ALLOW_DEFAULT_DB_MIGRATION=1，并先完成备份与恢复演练。",
    );
  }
  if (sameFile(file, resolveProductionDbPath())) {
    throw new Error(
      "生产库迁移已禁用：不能通过显式路径、DATABASE_PATH 或符号链接绕过保护；确需迁移时设置 WS_ALLOW_DEFAULT_DB_MIGRATION=1，并先完成备份与恢复演练。",
    );
  }
}

function validateTimeline(sqlite: ReturnType<typeof createDb>["sqlite"], migrationsFolder: string) {
  const journal = JSON.parse(fs.readFileSync(path.join(migrationsFolder, "meta/_journal.json"), "utf8")) as MigrationJournal;
  const applied = tableExists(sqlite, "__drizzle_migrations")
    ? sqlite.prepare("SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at, id").all() as Array<{ hash: string; created_at: number }>
    : [];
  validateMigrationTimeline(journal, applied);
}

export function runMigrations(dbPath?: string) {
  const { db, sqlite, file } = createDb(dbPath);
  const migrationsFolder = path.resolve(here, "../drizzle");
  assertMigrationAllowed(file, dbPath);
  validateTimeline(sqlite, migrationsFolder);
  guardP3b5(sqlite);
  // FTS v2 不由 drizzle 管理；先创建，保证空库全量迁移和 0036 回填可用。
  ensureFts(sqlite);
  // SQLite 的 PRAGMA foreign_keys 在事务内无效；drizzle 会在事务内执行迁移，
  // 因此必须在进入迁移事务前关闭，结束后恢复并主动检查。
  sqlite.pragma("foreign_keys = OFF");
  try {
    migrate(db, { migrationsFolder });
  } finally {
    sqlite.pragma("foreign_keys = ON");
  }
  const foreignKeyErrors = sqlite.pragma("foreign_key_check") as unknown[];
  if (foreignKeyErrors.length > 0) throw new Error(`迁移后外键检查失败：${JSON.stringify(foreignKeyErrors)}`);
  ensureFts(sqlite);
  /* 空库（测试夹具 / 首次导入）需要一个默认空间承接 L1 级配置与期号 */
  const workspaceCount = sqlite
    .prepare("SELECT COUNT(*) AS c FROM workspaces")
    .get() as { c: number } | undefined;
  if (!workspaceCount || workspaceCount.c === 0) {
    sqlite
      .prepare(
        "INSERT OR IGNORE INTO workspaces (id, slug, name, sort_order, last_path, style_ref_asset_ids) VALUES ('ws_default','default','默认空间',0,'/projects','[]')",
      )
      .run();
  }
  return { db, sqlite, file };
}

const isDirect =
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);

if (isDirect) {
  const { file } = runMigrations();
  console.log(`Migrated ${file}`);
}
