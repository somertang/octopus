/** P3b-3 隔离验收：归档、显式桥接、保守回填、幂等与对账。只使用临时库。 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
const requireDb = createRequire(path.resolve(process.cwd(), "../../packages/db/package.json"));
const Database = requireDb("better-sqlite3") as any;
import { createDb, runMigrations, accounts, contentProjects, contentWorks, contentWorkRevisions } from "@ws/db";
import crypto from "node:crypto";
import { createProject, createWork, saveWorkDraft, finalizeWork } from "@ws/core";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-p3b3-"));
const dbPath = path.join(root, "legacy.db");
const prodDb = path.resolve(process.cwd(), "../../data/app.db");
const prodHash = fs.existsSync(prodDb) ? crypto.createHash("sha256").update(fs.readFileSync(prodDb)).digest("hex") : null;
// P3b-5 起正式 schema 不含旧表；历史夹具仅在迁移到 0035 的隔离库中创建。
const legacySqlDir = path.resolve(process.cwd(), "../../packages/db/drizzle");
const journal = JSON.parse(fs.readFileSync(path.join(legacySqlDir, "meta/_journal.json"), "utf8"));
const legacySqlite = new Database(dbPath);
for (const entry of journal.entries.filter((item: any) => item.idx <= 35)) {
  const sql = fs.readFileSync(path.join(legacySqlDir, `${entry.tag}.sql`), "utf8").replace(/--> statement-breakpoint/g, "");
  legacySqlite.exec(sql);
}
legacySqlite.exec("INSERT OR IGNORE INTO workspaces (id,slug,name,sort_order,last_path,style_ref_asset_ids) VALUES ('ws_default','default','默认空间',0,'/today','[]')");
legacySqlite.close();
const { db, sqlite } = createDb(dbPath);
db.insert(accounts).values({ id: "acct_xhs", slug: "xhs", name: "测试账号", platform: "xhs", workspaceId: "ws_default" }).run();
const project = createProject(db, { workspaceId: "ws_default", title: "迁移项目" });
const work = createWork(db, { projectId: project.id, workspaceId: "ws_default", form: "image_text", title: "迁移作品" });
saveWorkDraft(db, { workId: work.id, workspaceId: "ws_default", title: work.title, body: { schemaVersion: 1, items: [{ id: "1", caption: "正文", imageRef: "" }], copy: "" }, expectedRevision: 0 });
const final = finalizeWork(db, { workId: work.id, workspaceId: "ws_default", expectedRevision: 1 });

sqlite.exec(`
INSERT INTO contents (id,account_id,code,title,platform,stage,status) VALUES
 ('legacy_ok','acct_xhs','EP01','旧标题','xhs','publish','published'),
 ('legacy_unresolved','acct_xhs','EP02','相同标题也不得自动关联','xhs','draft','draft');
INSERT INTO content_publications (id,content_id,platform,state,published_at,published_title,url) VALUES
 ('pub_ok','legacy_ok','xhs','published','2026-12-01T10:00:00Z','实际标题','https://example.com/p/1');
INSERT INTO content_metrics (id,content_id,account_id,platform,day,views,likes,comments,favorites,shares,collected_at) VALUES
 ('metric_ok','legacy_ok','acct_xhs','xhs','2026-12-01',100,5,1,2,3,'2026-12-01T10:00:00Z');
INSERT INTO content_metric_samples (id,content_id,platform,ts,views) VALUES ('sample_ok','legacy_ok','xhs','2026-12-01T10:00',120);
INSERT INTO publish_records (id,content_id,platform,url,published_at) VALUES ('record_only','legacy_ok','xhs','https://example.com/record','2026-12-02T10:00:00Z');
INSERT INTO content_campaigns (id,content_id,account_id,campaign_key,target_url,tracked_url,clicks,leads,orders,gross_amount_cents,refund_amount_cents,net_amount_cents) VALUES
 ('campaign_ok','legacy_ok','acct_xhs','xhs-EP01','https://example.com','https://example.com?utm_campaign=xhs-EP01',10,2,1,1000,100,900);
`);
sqlite.close();

function run(mode: string, extra: string[] = []) {
  const out = path.join(root, `${mode}-${Math.random().toString(36).slice(2)}.json`);
  const result = spawnSync(process.execPath, ["--import", "tsx", "scripts/p3b-archive.ts", mode, "--db", dbPath, "--out", out, ...extra], { cwd: process.cwd(), encoding: "utf8" });
  assert.equal(result.status, 0, `${mode} failed: ${result.stdout}\n${result.stderr}`);
  return JSON.parse(fs.readFileSync(out, "utf8"));
}
const checks: Array<{ name: string; ok: boolean; detail: unknown }> = [];
function check(name: string, fn: () => unknown) { try { checks.push({ name, ok: true, detail: fn() }); } catch (e) { checks.push({ name, ok: false, detail: e instanceof Error ? e.message : String(e) }); } }

check("归档只读生成稳定摘要且不改源库", () => {
  const first = run("archive"); const second = run("archive");
  assert.equal(first.digest, second.digest); assert.equal(first.counts["source:contents"], 2);
  assert.equal(first.counts["source:content_metrics"], 1);
  return { digest: first.digest };
});
const mapping = path.join(root, "mapping.json");
fs.writeFileSync(mapping, JSON.stringify([{ legacyContentId: "legacy_ok", projectId: project.id, workId: work.id, revisionId: final.revisionId, matchMethod: "manual", evidence: "人工确认" }]));
check("显式桥接只解析可靠记录", () => {
  const report = run("bridge", ["--mapping", mapping]);
  assert.equal(report.ok, true); assert.equal(report.counts.links, 1);
  assert.ok(report.unresolved.some((x: any) => x.legacyContentId === "legacy_unresolved"));
  return report.counts;
});
check("回填发布指标采样与 Campaign", () => {
  const report = run("backfill", ["--mapping", mapping]);
  assert.equal(report.ok, true); assert.equal(report.counts.publications, 1);
  assert.equal(report.counts.publishRecordsCoveredByPublications, 1);
  assert.equal(report.counts.metricDaily, 1); assert.equal(report.counts.metricSamples, 1); assert.equal(report.counts.campaigns, 1);
  const conn = new Database(dbPath, { readonly: true });
  const pub = conn.prepare("SELECT * FROM work_publications").get();
  assert.equal(pub.legacy_id, "pub_ok"); assert.equal(pub.work_id, work.id); assert.equal(pub.url, "https://example.com/p/1");
  assert.equal(conn.prepare("SELECT to_state FROM work_publication_events").get().to_state, "published");
  assert.equal(conn.prepare("SELECT campaign_key FROM work_campaigns").get().campaign_key, "xhs-EP01");
  assert.equal(conn.prepare("SELECT net_amount_cents FROM work_campaigns").get().net_amount_cents, 900);
  assert.equal(conn.prepare("SELECT COUNT(*) AS n FROM work_publications WHERE legacy_id=?").get("publish_record:record_only").n, 0);
  conn.close(); return report.counts;
});
check("重复回填幂等且行数不重复", () => {
  run("backfill", ["--mapping", mapping]);
  const conn = new Database(dbPath, { readonly: true });
  for (const table of ["work_publications", "work_publication_events", "work_metric_daily", "work_metric_samples", "work_campaigns"]) {
    assert.equal(conn.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 1, table);
  }
  conn.close();
});
check("独立对账覆盖行数与金额", () => {
  const report = run("reconcile");
  assert.equal(report.ok, true); assert.equal(report.counts["source:content_campaigns"], 1);
  assert.equal(report.counts["source:content_metrics"], 1);
  assert.equal(report.comparisons.find((x: any) => x.table === "content_campaigns").targetRows, 1);
  assert.equal(report.comparisons.find((x: any) => x.table === "content_metrics").targetRows, 1);
  assert.ok(report.unresolved.some((x: any) => x.legacyContentId === "legacy_unresolved"));
  assert.equal(report.totals.metricRows.source, 1);
  assert.equal(report.totals.metricRows.target, 1);
  assert.equal(report.totals.views.source, 100);
  assert.equal(report.totals.views.target, 100);
  assert.equal(report.totals.netAmountCents.source, 900);
  assert.equal(report.totals.netAmountCents.target, 900);
  return { counts: report.counts, comparisons: report.comparisons, totals: report.totals };
});
check("无发布登记时 publish_records 独立回填", () => {
  const conn = new Database(dbPath);
  conn.prepare("INSERT INTO contents (id,account_id,code,title,platform,stage,status) VALUES (?,?,?,?,?,?,?)").run("legacy_record_only", "acct_xhs", "EP03", "仅发布记录", "xhs", "publish", "published");
  conn.prepare("INSERT INTO publish_records (id,content_id,platform,url,published_at) VALUES (?,?,?,?,?)").run("record_standalone", "legacy_record_only", "xhs", "https://example.com/standalone", "2026-12-03T10:00:00Z");
  conn.close();
  const extraMapping = path.join(root, "mapping-record-only.json");
  fs.writeFileSync(extraMapping, JSON.stringify([{ legacyContentId: "legacy_ok", projectId: project.id, workId: work.id, revisionId: final.revisionId, matchMethod: "manual" }, { legacyContentId: "legacy_record_only", projectId: project.id, workId: work.id, revisionId: final.revisionId, matchMethod: "manual" }]));
  const report = run("backfill", ["--mapping", extraMapping]);
  assert.equal(report.ok, true);
  assert.equal(report.comparisons.find((x: any) => x.table === "publish_records").targetRows, 1);
});
check("自动桥接要求新旧关联且账号同空间", () => {
  const conn = new Database(dbPath);
  conn.prepare("INSERT INTO reference_items (id,account_id,kind,platform,source_url,dedup_key,title,content_md,captured_at,launched_content_id,launched_project_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
    .run("ref_auto", "acct_xhs", "web_article", "web", "https://example.com/ref", "web:auto", "自动桥接", "", "2026-12-01", "legacy_ok", project.id);
  conn.close();
  const report = run("bridge");
  assert.ok(report.unresolved.some((x: any) => x.legacyContentId === "legacy_unresolved"));
});
check("拒绝标题类桥接方式", () => {
  const bad = path.join(root, "bad-mapping.json");
  fs.writeFileSync(bad, JSON.stringify([{ legacyContentId: "legacy_unresolved", workId: work.id, matchMethod: "title", evidence: "相同标题" }]));
  const result = spawnSync(process.execPath, ["--import", "tsx", "scripts/p3b-archive.ts", "bridge", "--db", dbPath, "--mapping", bad, "--out", path.join(root, "bad.json")], { cwd: process.cwd(), encoding: "utf8" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /禁止的桥接方式/);
});
check("退役库拒绝桥接与回填，对账不伪装通过", () => {
  const retiredPath = path.join(root, "retired.db");
  const retired = runMigrations(retiredPath); retired.sqlite.close();
  const result = spawnSync(process.execPath, ["--import", "tsx", "scripts/p3b-archive.ts", "bridge", "--db", retiredPath, "--mapping", mapping, "--out", path.join(root, "retired-bridge.json")], { cwd: process.cwd(), encoding: "utf8" });
  assert.notEqual(result.status, 0); assert.match(result.stderr, /旧表已退役/);
  const retiredOut = path.join(root, "retired-reconcile.json");
  const reconcile = spawnSync(process.execPath, ["--import", "tsx", "scripts/p3b-archive.ts", "reconcile", "--db", retiredPath, "--out", retiredOut], { cwd: process.cwd(), encoding: "utf8" });
  assert.notEqual(reconcile.status, 0, `retired reconcile unexpectedly passed: ${reconcile.stdout}`);
  const report = JSON.parse(fs.readFileSync(retiredOut, "utf8"));
  assert.equal(report.ok, false); assert.ok(report.missingLegacyTables.includes("contents"));
  return { rejectedBridge: true, reconcileOk: report.ok, missing: report.missingLegacyTables.length };
});
check("生产库未被写入", () => {
  const after = fs.existsSync(prodDb) ? crypto.createHash("sha256").update(fs.readFileSync(prodDb)).digest("hex") : null;
  assert.equal(after, prodHash);
  const conn = new Database(prodDb, { readonly: true });
  assert.equal(conn.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('contents','artifacts','publish_records')").get().n, 0);
  conn.close(); return { sha256: after };
});
const failed = checks.filter((c) => !c.ok);
console.log(JSON.stringify({ total: checks.length, failed: failed.length, checks }, null, 2));
fs.rmSync(root, { recursive: true, force: true });
if (failed.length) process.exit(1);
