/** P3b-5 隔离验收：空库、生产只读副本、保留表数据、退役保护、FTS 与幂等。 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
const requireDb = createRequire(path.resolve(process.cwd(), "../../packages/db/package.json"));
const Database = requireDb("better-sqlite3") as any;
import { runMigrations } from "@ws/db";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-p3b5-"));
const repo = path.resolve(process.cwd(), "../..");
const prodPath = path.join(repo, "data/app.db");
const prodHash = crypto.createHash("sha256").update(fs.readFileSync(prodPath)).digest("hex");
const oldTables = ["metric_snapshots", "publish_records", "artifacts", "qc_reports", "content_variants", "reviews", "content_metrics", "content_metric_samples", "content_publications", "content_campaigns", "contents"];
const checks: Array<{ name: string; ok: boolean; detail: unknown }> = [];
function check(name: string, fn: () => unknown) {
  try { checks.push({ name, ok: true, detail: fn() }); }
  catch (error) { checks.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) }); }
}
function migrationCount(db: any) { return db.prepare("SELECT COUNT(*) AS n FROM __drizzle_migrations").get().n; }
function migrateTo35(file: string) {
  const dir = path.join(repo, "packages/db/drizzle");
  const journal = JSON.parse(fs.readFileSync(path.join(dir, "meta/_journal.json"), "utf8"));
  const db = new Database(file);
  for (const entry of journal.entries.filter((item: any) => item.idx <= 35)) {
    db.exec(fs.readFileSync(path.join(dir, `${entry.tag}.sql`), "utf8").replace(/--> statement-breakpoint/g, ""));
  }
  db.exec("INSERT OR IGNORE INTO workspaces (id,slug,name,sort_order,last_path,style_ref_asset_ids) VALUES ('ws_default','default','默认空间',0,'/today','[]')");
  db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS fts_docs_v2 USING fts5(entity_type UNINDEXED,entity_id UNINDEXED,account_id UNINDEXED,workspace_id UNINDEXED,title,body,tokenize='trigram')");
  db.exec("CREATE TABLE IF NOT EXISTS __drizzle_migrations (id SERIAL PRIMARY KEY,hash text NOT NULL,created_at numeric)");
  for (const entry of journal.entries.filter((item: any) => item.idx <= 35)) {
    db.prepare("INSERT INTO __drizzle_migrations(hash,created_at) VALUES (?,?)").run(`fixture-${entry.idx}`, entry.when);
  }
  db.close();
}

check("空库全量迁移移除旧表且重复迁移幂等", () => {
  const file = path.join(root, "empty.db");
  const first = runMigrations(file);
  assert.equal(migrationCount(first.sqlite), 37);
  for (const table of oldTables) assert.equal(first.sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table), undefined, table);
  assert.equal(first.sqlite.pragma("integrity_check", { simple: true }), "ok");
  first.sqlite.close();
  const second = runMigrations(file);
  assert.equal(migrationCount(second.sqlite), 37);
  second.sqlite.close();
  return { migrations: 37 };
});

check("0035 自包含夹具升级后逐表对账且保留数据完整", () => {
  // 不依赖未入库的生产备份；真实生产副本对账见 reports 内的 JSON 证据。
  const file = path.join(root, "production-copy.db");
  migrateTo35(file);
  const fixture = new Database(file);
  fixture.exec(`
    INSERT INTO accounts (id,slug,name,platform,workspace_id) VALUES ('fixture_account','fixture','夹具账号','xhs','ws_default');
    INSERT INTO specs (id,account_id,workspace_id,kind,version,title,body) VALUES ('fixture_spec','fixture_account','ws_default','profile',1,'夹具人设','人设正文');
    INSERT INTO works (id,account_id,platform,platform_work_id,first_seen_at,last_synced_at) VALUES ('fixture_work','fixture_account','xhs','external_1','2026-12-07','2026-12-07');
  `);
  fixture.close();
  const before = new Database(file, { readonly: true });
  const counts = Object.fromEntries(["works", "work_media", "accounts", "settings", "series", "materials", "radar_items", "reference_items", "topic_targets", "specs"].map((t) => [t, before.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n]));
  const specs = before.prepare("SELECT * FROM specs ORDER BY id").all();
  before.close();
  const migrated = runMigrations(file);
  assert.equal(migrationCount(migrated.sqlite), 37);
  for (const [table, count] of Object.entries(counts)) assert.equal(migrated.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, count, table);
  for (const spec of specs) {
    const row = migrated.sqlite.prepare("SELECT * FROM fts_docs_v2 WHERE entity_type='spec' AND entity_id=?").get(spec.id);
    assert.equal(row?.body, spec.body); assert.equal(row?.workspace_id, spec.workspace_id);
  }
  assert.equal(migrated.sqlite.pragma("integrity_check", { simple: true }), "ok");
  assert.deepEqual(migrated.sqlite.pragma("foreign_key_check"), []);
  for (const table of ["materials", "radar_items", "reference_items", "topic_targets"]) {
    const columns = migrated.sqlite.prepare(`PRAGMA table_info(${table})`).all().map((r: any) => r.name);
    assert.ok(!columns.includes("content_id") && !columns.includes("launched_content_id"), table);
  }
  migrated.sqlite.close();
  return { counts, ftsSpecs: specs.length };
});

check("保留表非空数据逐列一致且索引约束保留", () => {
  const file = path.join(root, "preserved.db"); migrateTo35(file);
  const db = new Database(file);
  db.prepare("INSERT INTO accounts (id,slug,name,platform,workspace_id) VALUES ('a','a','账号','xhs','ws_default')").run();
  db.prepare("INSERT INTO topics (id,account_id,title) VALUES ('t','a','选题')").run();
  db.prepare("INSERT INTO materials (id,topic_id,title,facts) VALUES ('m','t','素材','{\"x\":1}')").run();
  db.prepare("INSERT INTO radar_items (id,account_id,source_kind,source_name,title,fetched_at,tags) VALUES ('r','a','weibo','微博','热点','2026-12-07','[\"tag\"]')").run();
  db.prepare("INSERT INTO reference_items (id,account_id,kind,platform,source_url,dedup_key,title,captured_at,media_json) VALUES ('ref','a','web_article','web','https://example.com','web:ref','参考','2026-12-07','[]')").run();
  db.prepare("INSERT INTO topic_targets (id,topic_id,account_id) VALUES ('tt','t','a')").run();
  const tables = ["materials", "radar_items", "reference_items", "topic_targets"];
  const before = Object.fromEntries(tables.map((t) => [t, db.prepare(`SELECT * FROM ${t}`).all()]));
  db.close();
  const migrated = runMigrations(file);
  for (const table of tables) {
    const rows = migrated.sqlite.prepare(`SELECT * FROM ${table}`).all();
    const expected = before[table].map((row: any) => { const copy = { ...row }; delete copy.content_id; delete copy.launched_content_id; return copy; });
    assert.deepEqual(rows, expected, table);
  }
  assert.equal(migrated.sqlite.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='index' AND tbl_name='radar_items' AND name IN ('radar_items_account_url_idx','radar_items_account_title_idx')").get().n, 2);
  migrated.sqlite.close();
});

check("非空旧表触发保护且数据保留，旧 FTS 创作数据禁止删除", () => {
  const file = path.join(root, "guard.db"); migrateTo35(file);
  const db = new Database(file);
  db.prepare("INSERT INTO accounts (id,slug,name,platform,workspace_id) VALUES ('a','a','账号','xhs','ws_default')").run();
  db.prepare("INSERT INTO contents (id,account_id,code,title,platform) VALUES ('c','a','EP01','旧内容','xhs')").run();
  db.close();
  let oldGuardError: unknown;
  try { const opened = runMigrations(file); opened.sqlite.close(); } catch (error) { oldGuardError = error; }
  assert.ok(oldGuardError, "old-table guard should reject"); assert.match(String(oldGuardError), /P3b-5 拒绝删除非空旧表/);
  const after = new Database(file, { readonly: true });
  assert.equal(migrationCount(after), 36);
  assert.equal(after.prepare("SELECT COUNT(*) AS n FROM contents").get().n, 1);
  after.close();
  const ftsFile = path.join(root, "fts-guard.db"); migrateTo35(ftsFile);
  const fts = new Database(ftsFile);
  fts.exec("CREATE VIRTUAL TABLE fts_docs USING fts5(entity_type UNINDEXED,entity_id UNINDEXED,account_id UNINDEXED,title,body)");
  fts.prepare("INSERT INTO fts_docs(entity_type,entity_id,title,body) VALUES ('content','c','旧内容','正文')").run(); fts.close();
  let ftsError: unknown;
  try { const opened = runMigrations(ftsFile); opened.sqlite.close(); } catch (error) { ftsError = error; }
  assert.ok(ftsError, "fts guard should reject"); assert.match(String((ftsError as any)?.cause ?? ftsError), /拒绝删除含创作数据的旧 FTS/);
});

check("生产库保持退役状态且哈希未变化", () => {
  assert.equal(crypto.createHash("sha256").update(fs.readFileSync(prodPath)).digest("hex"), prodHash);
  const prod = new Database(prodPath, { readonly: true });
  for (const table of oldTables) assert.equal(prod.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table), undefined, table);
  prod.close();
  return { sha256: prodHash };
});

const failed = checks.filter((item) => !item.ok);
console.log(JSON.stringify({ total: checks.length, failed: failed.length, checks }, null, 2));
fs.rmSync(root, { recursive: true, force: true });
if (failed.length) process.exit(1);
