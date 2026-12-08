import fs from "node:fs";
import path from "node:path";
import type { Db } from "@ws/db";
import { settings } from "@ws/db";
import { eq, sql } from "drizzle-orm";

/**
 * P8：清空工作台业务数据（保留模型配置与数据源配置）。
 * 数据库清空必须原子完成；目录与配置清理失败会显式上报，不能伪装成功。
 */
const BUSINESS_TABLES = [
  "content_project_materials",
  "content_projects",
  "content_work_packages",
  "content_work_revisions",
  "content_works",
  "platform_adaptations",
  "platform_rules",
  "plugin_candidates",
  "plugin_runs",
  "plugin_units",
  "work_campaigns",
  "work_comments",
  "work_folders",
  "work_media",
  "work_metric_daily",
  "work_metric_samples",
  "work_publication_events",
  "work_publications",
  "legacy_content_links",
  "account_followers",
  "account_relations",
  "account_wechat_configs",
  "accounts",
  "agent_runs",
  "assets",
  "chat_sessions",
  "conversion_daily",
  "dashboard_snapshots",
  "import_ledger",
  "inspirations",
  "ip_characters",
  "jobs",
  "materials",
  "radar_items",
  "radar_runs",
  "reference_items",
  "reference_bloggers",
  "runtime_events",
  "series",
  "skill_assets",
  "specs",
  "task_leases",
  "topic_targets",
  "topics",
  "workspace_tabs",
  "works",
] as const;

export interface ResetResult {
  /** 每张表删除的行数；不再用 -1 掩盖失败。 */
  counts: Record<string, number>;
  /** 已清理的业务数据总行数。 */
  totalRows: number;
  /** 已清理的数据目录。 */
  clearedDirs: string[];
  /** 未成功的步骤；空数组表示全部成功。 */
  errors: string[];
}

export class ResetFailure extends Error {
  constructor(public readonly result: ResetResult) {
    super(`重置未完成：${result.errors.join("；")}`);
    this.name = "ResetFailure";
  }
}

export function resetWorkspaceData(db: Db, dataDir: string): ResetResult {
  const counts: Record<string, number> = {};
  const errors: string[] = [];
  const clearedDirs: string[] = [];
  db.run(sql.raw("PRAGMA foreign_keys = OFF"));
  try {
    // 单事务：任一 DELETE 失败都会回滚所有已删除业务数据。
    db.transaction((tx) => {
      const conn = tx as unknown as Db;
      for (const table of BUSINESS_TABLES) {
        counts[table] = Number(conn.run(sql.raw(`DELETE FROM ${table}`)).changes ?? 0);
      }
      counts["fts_docs"] = Number(conn.run(sql.raw("DELETE FROM fts_docs_v2")).changes ?? 0);
      for (const key of ["lastAccount", "widget.config"]) {
        conn.delete(settings).where(eq(settings.key, key)).run();
      }
    });
  } finally {
    db.run(sql.raw("PRAGMA foreign_keys = ON"));
  }

  for (const dir of ["assets", "exports", "imports", "project-assets", "project-exports", "adaptation-exports", "plugin-runs"]) {
    try {
      const target = path.join(dataDir, dir);
      fs.rmSync(target, { recursive: true, force: true });
      fs.mkdirSync(target, { recursive: true });
      clearedDirs.push(dir);
    } catch (error) {
      errors.push(`目录 ${dir} 清理失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const totalRows = Object.values(counts)
    .filter((count) => count > 0)
    .reduce((sum, count) => sum + count, 0);
  const result: ResetResult = { counts, totalRows, clearedDirs, errors };
  if (errors.length) throw new ResetFailure(result);
  return result;
}
