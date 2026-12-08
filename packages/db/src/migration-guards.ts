import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type MigrationJournalEntry = {
  idx: number;
  when: number;
  tag: string;
};

export type MigrationJournal = {
  entries: MigrationJournalEntry[];
};

/** 路径规范化并解析符号链接；文件不存在时仍可比较其绝对路径。 */
export function canonicalPath(file: string) {
  const absolute = path.resolve(file);
  try {
    return fs.realpathSync.native(absolute);
  } catch {
    return absolute;
  }
}

export function sameFile(left: string, right: string) {
  if (canonicalPath(left) !== canonicalPath(right)) return false;
  try {
    return fs.statSync(left).dev === fs.statSync(right).dev && fs.statSync(left).ino === fs.statSync(right).ino;
  } catch {
    return true;
  }
}

/** 写操作前调用：journal 时间必须递增，且与目标库已应用记录一致。 */
export function validateMigrationTimeline(
  journal: MigrationJournal,
  applied: Array<{ hash: string; created_at: number }>,
) {
  let previous = -Infinity;
  for (const entry of journal.entries) {
    if (!Number.isSafeInteger(entry.when) || entry.when <= previous) {
      throw new Error(`迁移时间线无效：${entry.tag} 的 when=${entry.when} 必须大于前一项 ${previous}。`);
    }
    previous = entry.when;
  }

  const remaining = journal.entries.map((entry) => ({ ...entry }));
  let previousApplied: { hash: string; created_at: number } | undefined;
  for (const record of applied) {
    // 生产史曾留下完全相同的时间戳与哈希重复记录；它不代表新迁移，可安全忽略。
    if (previousApplied?.hash === record.hash && previousApplied.created_at === record.created_at) continue;
    const matched = remaining.findIndex((entry) => entry.when === record.created_at);
    if (matched < 0) {
      throw new Error(`迁移时间线不一致：数据库记录 ${record.created_at} 不在 journal 中；请先核对并修复记录，不能重排已应用的迁移。`);
    }
    remaining.splice(matched, 1);
    previousApplied = record;
  }

  const oldestPending = remaining[0];
  const newestApplied = applied.reduce((max, record) => Math.max(max, record.created_at), -Infinity);
  if (oldestPending && oldestPending.when <= newestApplied) {
    throw new Error(`迁移时间线不一致：待执行迁移 ${oldestPending.tag}（${oldestPending.when}）早于或等于已应用最大时间 ${newestApplied}，会被 drizzle 静默跳过。`);
  }
}
