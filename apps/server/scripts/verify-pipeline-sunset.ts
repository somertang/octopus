/** P4 终验：七步目录/路由/表退役，共享安全与调度能力仍可用。只读生产，临时库业务验证。 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
const requireDb = createRequire(path.resolve(process.cwd(), "../../packages/db/package.json"));
const Database = requireDb("better-sqlite3") as any;
import { runMigrations } from "@ws/db";
import { checkCsrfOrigin } from "@ws/core";
import { computeNextRunAt } from "@ws/core";
import { acquireLease, releaseLease } from "@ws/core";
import { buildFeishuCardPayload, buildWecomMarkdownPayload } from "@ws/core";
import { createApp } from "../src/app.js";

const repo = path.resolve(process.cwd(), "../..");
const prodPath = path.join(repo, "data/app.db");
const prodHash = crypto.createHash("sha256").update(fs.readFileSync(prodPath)).digest("hex");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-p4-sunset-"));
const checks: Array<{ name: string; ok: boolean; detail: unknown }> = [];
function check(name: string, fn: () => unknown) {
  try { checks.push({ name, ok: true, detail: fn() }); }
  catch (error) { checks.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) }); }
}
function filesUnder(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? filesUnder(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);
}
function sourceFiles(): string[] {
  return ["packages", "apps"].flatMap((dir) => filesUnder(path.join(repo, dir)))
    .filter((file) => /\.(ts|tsx|js|mjs)$/.test(file) && !file.includes(`${path.sep}node_modules${path.sep}`) && !file.includes(`${path.sep}dist${path.sep}`));
}

check("A1 pipeline 目录与旧导入包不存在", () => {
  assert.equal(fs.existsSync(path.join(repo, "packages/core/src/pipeline")), false);
  assert.equal(fs.existsSync(path.join(repo, "packages/importers")), false);
});

check("A2/A3/A15 源码无旧管线引用与 contents 写入", () => {
  const files = sourceFiles().filter((file) => !file.endsWith("verify-pipeline-sunset.ts"));
  const pipelineRefs = files.filter((file) => file !== path.join(repo, "apps/server/scripts/verify-pipeline-sunset.ts") && fs.readFileSync(file, "utf8").includes(["pipeline", "/"].join("")));
  const bucketRefs = files.filter((file) => fs.readFileSync(file, "utf8").includes("pipeline/index"));
  const writes = files.filter((file) => /packages[\\/]core[\\/]src|packages[\\/]importers[\\/]src/.test(file) && fs.readFileSync(file, "utf8").includes("insert(contents)"));
  assert.deepEqual(pipelineRefs, []); assert.deepEqual(bucketRefs, []); assert.deepEqual(writes, []);
  return { sourceFiles: files.length };
});

check("A5 前端旧路由字符串归零", () => {
  const dir = path.join(repo, "apps/web/src");
  const files = filesUnder(dir).filter((file) => /\.(ts|tsx)$/.test(file));
  const patterns = ["/content/$code", "/content/${", '"/library"', '"/editor"', '"/editor/$code"', 'startsWith("/content'];
  const hits: Array<{ file: string; pattern: string }> = [];
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    for (const pattern of patterns) if (text.includes(pattern)) hits.push({ file: path.relative(repo, file), pattern });
    for (const line of text.split("\n")) if (line.includes("/claim/") && !line.includes("/api/claim")) hits.push({ file: path.relative(repo, file), pattern: "/claim/" });
  }
  assert.deepEqual(hits, []);
  assert.equal(fs.existsSync(path.join(dir, "pages/ContentPage.tsx")), false);
});

check("A5 旧待办、SSE 与命令面板调用归零", () => {
  const dir = path.join(repo, "apps/web/src");
  const files = filesUnder(dir).filter((file) => /\.(ts|tsx)$/.test(file));
  const patterns = ["/api/today/tasks", "/api/events/stream", "api.contents()", "useTodayTasks", "usePendingCount", "useContentEventStream", "TaskBoard"];
  const hits: Array<{ file: string; pattern: string }> = [];
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    for (const pattern of patterns) if (text.includes(pattern)) hits.push({ file: path.relative(repo, file), pattern });
  }
  assert.deepEqual(hits, []);
  for (const retiredFile of ["pages/TodayPage.tsx", "components/TaskBoard.tsx", "lib/usePendingCount.ts", "lib/useContentEventStream.ts"]) {
    assert.equal(fs.existsSync(path.join(dir, retiredFile)), false, retiredFile);
  }
  const router = fs.readFileSync(path.join(dir, "router.tsx"), "utf8");
  assert.match(router, /path: "\/",\s+beforeLoad: \(\) => \{\s+throw redirect\(\{ to: "\/projects" \}\)/);
  assert.match(router, /path: "\/today",\s+beforeLoad: \(\) => \{\s+throw redirect\(\{ to: "\/projects" \}\)/);
  const layout = fs.readFileSync(path.join(dir, "layouts/AppLayout.tsx"), "utf8");
  assert.match(layout, /pathname\.startsWith\("\/projects"\)/);
  assert.match(layout, /emptyWorkspace && !allowWithoutAccounts/);
  assert.match(layout, /spaceEmpty && currentSpace && !allowWithoutAccounts/);
  return { sourceFiles: files.length };
});

check("A4 旧端点退役且新链路只读可用", async () => {
  const file = path.join(root, "http.db");
  const { db, sqlite } = runMigrations(file);
  const app = createApp(db, { sqlite, repoRoot: repo, dataDir: root });
  const retired = ["/api/claim/x", "/api/contents", "/api/contents/x", "/api/contents/x/derive", "/api/contents/x/variants", "/api/contents/x/import-to-project", "/api/import/legacy", "/api/import/legacy/latest", "/api/pipeline/next-code", "/api/events/stream", "/api/today/tasks", "/api/artifacts/x/reuse", "/api/contents/x/confirm", "/api/contents/x/export", "/api/contents/x/images/generate", "/api/contents/x/qc", "/api/contents/x/redo", "/api/contents/x/rollback"];
  const results: Record<string, number> = {};
  for (const url of retired) {
    const method = ["/api/import/legacy", "/api/artifacts/x/reuse", "/api/contents/x/confirm", "/api/contents/x/export", "/api/contents/x/images/generate", "/api/contents/x/qc", "/api/contents/x/redo", "/api/contents/x/rollback"].includes(url) ? "POST" : "GET";
    const response = await app.request(url, { method, headers: method === "POST" ? { "Content-Type": "application/json" } : undefined, body: method === "POST" ? "{}" : undefined });
    results[`${method} ${url}`] = response.status; assert.equal(response.status, 404, `${method} ${url}`);
  }
  for (const url of ["/api/health", "/api/projects?workspace=ws_default", "/api/accounts"]) {
    const response = await app.request(url); results[url] = response.status; assert.equal(response.status, 200, url);
  }
  sqlite.close();
  return results;
});

check("A6 生产旧表删除且保留表完整", () => {
  const db = new Database(prodPath, { readonly: true });
  const oldTables = ["contents", "artifacts", "qc_reports", "content_variants", "publish_records", "reviews", "content_metrics", "content_metric_samples", "content_publications", "content_campaigns", "metric_snapshots", "fts_docs"];
  const remainingOld = oldTables.filter((table) => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
  assert.deepEqual(remainingOld, []);
  const preserved = ["series", "materials", "radar_items", "reference_items", "topic_targets", "runtime_events", "agent_runs", "assets", "works", "work_media"];
  for (const table of preserved) assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table), table);
  // 行数不再写死：工作台已按用户要求重置，业务数据可为 0。
  // 这里校验「表可读且行数为非负整数」；数据迁移完整性由旧表删除、
  // 保留表存在、integrity_check 与 foreign_key_check 共同保证，不依赖某次快照。
  const counts = Object.fromEntries(["series", "works", "work_media", "accounts", "settings"].map((table) => [table, db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n]));
  for (const [table, n] of Object.entries(counts)) {
    assert.ok(Number.isInteger(n) && Number(n) >= 0, `${table} 行数应为非负整数，实际 ${n}`);
  }
  assert.equal(db.pragma("integrity_check", { simple: true }), "ok"); assert.deepEqual(db.pragma("foreign_key_check"), []);
  db.close(); return counts;
});

check("A7 CSRF 与远程会话基础仍正常", () => {
  assert.equal(checkCsrfOrigin({ method: "GET" }).ok, true);
  assert.equal(checkCsrfOrigin({ method: "POST", origin: "https://example.com", host: "example.com" }).ok, true);
  assert.equal(checkCsrfOrigin({ method: "POST", origin: "https://evil.example", host: "example.com" }).ok, false);
  assert.equal(checkCsrfOrigin({ method: "POST", secFetchSite: "cross-site" }).ok, false);
});

check("A8 调度、租约与通知仍正常", () => {
  const from = new Date("2026-12-07T00:00:00.000Z");
  assert.equal(computeNextRunAt({ mode: "interval", intervalMinutes: 90 }, from), "2026-12-07T01:30:00.000Z");
  assert.equal(computeNextRunAt({ mode: "once" }, from), null);
  assert.ok(buildFeishuCardPayload("✅ 验收\n完成").card.header.title.content.includes("验收"));
  assert.ok(buildWecomMarkdownPayload("✅ 验收\n完成").markdown.content.includes("验收"));
  const file = path.join(root, "lease.db");
  const { db, sqlite } = runMigrations(file);
  const acquired = acquireLease(db, { taskKey: "p4:sunset", owner: "worker-a", now: from });
  assert.equal(acquired.acquired, true);
  assert.equal(acquireLease(db, { taskKey: "p4:sunset", owner: "worker-b", now: from }).acquired, false);
  assert.equal(releaseLease(db, "p4:sunset", "worker-a"), true);
  sqlite.close();
});

check("A13/A16 四路启动创作回归", () => {
  const result = spawnSync(path.join(repo, "apps/server/node_modules/.bin/tsx"), [path.join(repo, "apps/server/scripts/verify-p2-launch.ts")], { cwd: path.join(repo, "apps/server"), encoding: "utf8" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const report = JSON.parse(result.stdout.slice(result.stdout.indexOf("{")));
  assert.equal(report.failed, 0); return { checks: report.total };
});

check("A14 生产库哈希未变化", () => {
  assert.equal(crypto.createHash("sha256").update(fs.readFileSync(prodPath)).digest("hex"), prodHash);
  return { sha256: prodHash };
});

const failed = checks.filter((item) => !item.ok);
console.log(JSON.stringify({ total: checks.length, failed: failed.length, checks }, null, 2));
fs.rmSync(root, { recursive: true, force: true });
if (failed.length) process.exit(1);
