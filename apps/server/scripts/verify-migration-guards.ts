/** 迁移时间线与生产库保护专项：只使用临时库，不写生产库。 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
const requireDb = createRequire(path.resolve(process.cwd(), "../../packages/db/package.json"));
const Database = requireDb("better-sqlite3") as any;
import { backupDbReadonly, runMigrations, resolveProductionDbPath, validateMigrationTimeline, type MigrationJournal } from "@ws/db";

const repo = path.resolve(process.cwd(), "../..");
const prodPath = path.join(repo, "data/app.db");
const prodHash = crypto.createHash("sha256").update(fs.readFileSync(prodPath)).digest("hex");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-migration-guards-"));
const checks: Array<{ name: string; ok: boolean; detail?: unknown }> = [];
let queue = Promise.resolve();
function check(name: string, fn: () => unknown) {
  queue = queue.then(async () => {
    try { checks.push({ name, ok: true, detail: await fn() }); }
    catch (error) { checks.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) }); }
  });
}
const journal = JSON.parse(fs.readFileSync(path.join(repo, "packages/db/drizzle/meta/_journal.json"), "utf8")) as MigrationJournal;
const record = (when: number, hash = "fixture") => ({ created_at: when, hash });

check("M01 journal 时间严格递增", () => {
  validateMigrationTimeline(journal, []);
  assert.equal(journal.entries.length, 37);
});

check("M02 拒绝 journal 倒挂", () => {
  const broken = structuredClone(journal);
  broken.entries[1].when = broken.entries[0].when;
  assert.throws(() => validateMigrationTimeline(broken, []), /迁移时间线无效/);
});

check("M03 拒绝超前数据库记录", () => {
  assert.throws(() => validateMigrationTimeline(journal, [record(9999999999999)]), /不在 journal 中/);
});

check("M04 拒绝会被静默跳过的待执行迁移", () => {
  const broken = structuredClone(journal);
  broken.entries.pop();
  broken.entries[0].when = 9999999999999;
  assert.throws(() => validateMigrationTimeline(broken, journal.entries.slice(0, -1).map((e) => record(e.when))), /迁移时间线/);
});

check("M05 生产显式路径、环境变量与符号链接均被拒绝", () => {
  const previousPath = process.env.DATABASE_PATH;
  const previousAllow = process.env.WS_ALLOW_DEFAULT_DB_MIGRATION;
  delete process.env.WS_ALLOW_DEFAULT_DB_MIGRATION;
  try {
    for (const envPath of [undefined, prodPath]) {
      if (envPath) process.env.DATABASE_PATH = envPath; else delete process.env.DATABASE_PATH;
      assert.throws(() => runMigrations(prodPath), /不能通过显式路径|生产库迁移已禁用/);
      if (envPath) assert.throws(() => runMigrations(), /不能通过显式路径|生产库迁移已禁用/);
    }
    delete process.env.DATABASE_PATH;
    const link = path.join(root, "prod-link.db");
    fs.symlinkSync(prodPath, link);
    assert.throws(() => runMigrations(link), /不能通过显式路径|生产库迁移已禁用/);
    const isolated = runMigrations(path.join(root, "isolated.db"));
    isolated.sqlite.close();
  } finally {
    if (previousPath === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previousPath;
    if (previousAllow === undefined) delete process.env.WS_ALLOW_DEFAULT_DB_MIGRATION; else process.env.WS_ALLOW_DEFAULT_DB_MIGRATION = previousAllow;
  }
});

check("M06 空库迁移可重复且新空间默认进入项目页", async () => {
  const file = path.join(root, "empty.db");
  for (let i = 0; i < 2; i++) {
    const migrated = runMigrations(file);
    assert.equal(migrated.sqlite.prepare("SELECT COUNT(*) AS n FROM __drizzle_migrations").get().n, 37);
    assert.equal(migrated.sqlite.prepare("SELECT last_path FROM workspaces WHERE id='ws_default'").get()?.last_path, "/projects");
    assert.equal(migrated.sqlite.pragma("integrity_check", { simple: true }), "ok");
    migrated.sqlite.close();
  }
});

check("M07 生产副本缺失迁移与相同重复记录分别处理", async () => {
  const copy = path.join(root, "production-copy.db");
  await backupDbReadonly(prodPath, copy);
  const before = new Database(copy, { readonly: true });
  const count = before.prepare("SELECT COUNT(*) AS n FROM __drizzle_migrations").get().n;
  before.close();
  // 生产副本已到最新 schema，但历史缺少 0025/0026 记录；拒绝猜测或重排。
  assert.throws(() => runMigrations(copy), /待执行迁移/);
  const after = new Database(copy, { readonly: true });
  assert.equal(after.prepare("SELECT COUNT(*) AS n FROM __drizzle_migrations").get().n, count);
  after.close();

  const broken = structuredClone(journal);
  broken.entries[25].when = broken.entries[24].when;
  assert.throws(() => validateMigrationTimeline(broken, []), /迁移时间线无效/);
  const duplicates = journal.entries.map((entry) => record(entry.when));
  duplicates.splice(27, 0, { ...duplicates[26]! });
  assert.doesNotThrow(() => validateMigrationTimeline(journal, duplicates));
  const differentHash = structuredClone(duplicates);
  differentHash[27]!.hash = "different";
  assert.throws(() => validateMigrationTimeline(journal, differentHash), /迁移时间线不一致/);
});

check("M08 生产库哈希未变化", () => {
  assert.equal(resolveProductionDbPath(), fs.realpathSync.native(prodPath));
  assert.equal(crypto.createHash("sha256").update(fs.readFileSync(prodPath)).digest("hex"), prodHash);
  return { sha256: prodHash };
});

await queue;
const failed = checks.filter((item) => !item.ok);
console.log(JSON.stringify({ total: checks.length, failed: failed.length, checks }, null, 2));
fs.rmSync(root, { recursive: true, force: true });
if (failed.length) process.exit(1);
