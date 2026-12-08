/** P3b-1 隔离验收：发布实例、审计、指标、Campaign 与迁移。只使用临时数据库，不写生产库、不调用外部服务。 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runMigrations, accounts, workspaces as workspaceTable, rebuildWorkFts, searchFts } from "@ws/db";
import {
  createProject, createWork, saveWorkDraft, finalizeWork,
  upsertPlatformRule, createAdaptation, confirmAdaptation, buildWidgetPayload, runSystemDoctor, resetWorkspaceData, recordConversionDaily, getConversionOverview, getMetricsOverview,
} from "@ws/core";
import { createApp } from "../src/app.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-p3b1-"));
const dataDir = path.join(root, "data");
fs.mkdirSync(dataDir, { recursive: true });
const prodDb = path.resolve(process.cwd(), "../../data/app.db");
const before = fs.existsSync(prodDb) ? fs.statSync(prodDb).mtimeMs : null;
const { db, sqlite } = runMigrations(path.join(root, "app.db"));
db.insert(accounts).values([
  { id: "acct_xhs", slug: "xhs", name: "小红书", platform: "xhs", workspaceId: "ws_default" },
  { id: "acct_gzh", slug: "gzh", name: "公众号", platform: "wechat_mp", workspaceId: "ws_default" },
]).run();
db.insert(workspaceTable).values({ id: "ws_other", slug: "other", name: "其他空间" }).run();
db.insert(accounts).values({ id: "acct_other", slug: "other", name: "其他空间", platform: "xhs", workspaceId: "ws_other" }).run();
const app = createApp(db, { sqlite, repoRoot: process.cwd(), dataDir });
const checks: Array<{ name: string; ok: boolean; detail: unknown }> = [];
async function check(name: string, fn: () => unknown | Promise<unknown>) {
  try { checks.push({ name, ok: true, detail: await fn() }); }
  catch (error) { checks.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) }); }
}

async function call(method: string, url: string, body?: unknown) {
  const res = await app.request(url, { method, headers: body === undefined ? undefined : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text(); let json: any; try { json = JSON.parse(text); } catch { json = null; }
  return { status: res.status, json };
}

const project = createProject(db, { workspaceId: "ws_default", title: "P3b 发布验收" });
const work = createWork(db, { projectId: project.id, workspaceId: "ws_default", form: "longform", title: "母稿" });
saveWorkDraft(db, { workId: work.id, workspaceId: "ws_default", title: "母稿", body: { schemaVersion: 1, markdown: "# 母稿\n\n正文。" }, expectedRevision: 0 });
const finalized = finalizeWork(db, { workId: work.id, workspaceId: "ws_default", expectedRevision: 1 });
const rule = upsertPlatformRule(db, { platform: "wechat_mp", contentType: "图文（news）", version: "test", status: "verified", source: "隔离测试" });
const adaptation = createAdaptation(db, { workspaceId: "ws_default", workId: work.id, revisionId: finalized.revisionId, ruleId: rule.id, accountId: "acct_gzh" });
confirmAdaptation(db, adaptation.adaptation.id, "ws_default");

await check("创建发布实例并固化快照", async () => {
  const r = await call("POST", "/api/publications?workspace=ws_default", {
    workId: work.id, revisionId: finalized.revisionId, adaptationId: adaptation.adaptation.id,
    accountId: "acct_gzh", platform: "wechat_mp", contentType: "图文（news）", idempotencyKey: "idem-p3b-1",
  });
  assert.equal(r.status, 200); assert.equal(r.json.publication.state, "planned");
  assert.equal(r.json.publication.workId, work.id); assert.equal(r.json.publication.adaptationId, adaptation.adaptation.id);
  assert.equal(JSON.parse(r.json.publication.snapshotJson).revisionId, finalized.revisionId);
  return r.json.publication.id;
});
const pubId = (checks[0]!.detail as string);
await check("幂等键重复创建不新增记录", async () => {
  const r = await call("POST", "/api/publications?workspace=ws_default", { workId: work.id, revisionId: finalized.revisionId, accountId: "acct_gzh", platform: "wechat_mp", contentType: "图文（news）", idempotencyKey: "idem-p3b-1" });
  assert.equal(r.status, 200); assert.equal(r.json.publication.id, pubId);
  const list = await call("GET", "/api/publications?workspace=ws_default"); assert.equal(list.json.publications.length, 1);
});
await check("已填好状态受防重锁保护", async () => {
  const filled = await call("POST", `/api/publications/${pubId}/transition?workspace=ws_default`, { toState: "filled" });
  assert.equal(filled.status, 200);
  const blocked = await call("POST", `/api/publications/${pubId}/transition?workspace=ws_default`, { toState: "running" });
  assert.equal(blocked.status, 409);
});
await check("force 回退写审计事件", async () => {
  const r = await call("POST", `/api/publications/${pubId}/transition?workspace=ws_default`, { toState: "running", force: true, detail: "隔离演练" });
  assert.equal(r.status, 200); assert.ok(r.json.events.some((e: any) => e.eventType === "force_transition"));
});
await check("发布完成回填链接与外部 ID", async () => {
  const r = await call("POST", `/api/publications/${pubId}/transition?workspace=ws_default`, { toState: "published", url: "https://example.com/p/1", externalId: "ext-1", publishedTitle: "实际标题" });
  assert.equal(r.status, 200); assert.equal(r.json.publication.url, "https://example.com/p/1"); assert.ok(r.json.publication.publishedAt);
});
await check("发布实例级日指标与采样写入", async () => {
  const r = await call("POST", `/api/works/${work.id}/metrics?workspace=ws_default`, { platform: "wechat_mp", publicationId: pubId, day: "2026-12-07", views: 100, likes: 5, extra: { registrations: 2 } });
  assert.equal(r.status, 200); assert.equal(r.json.metric.scopeKey, `publication:${pubId}`); assert.equal(r.json.metric.accountId, "acct_gzh");
  const sample = await call("POST", `/api/works/${work.id}/metric-samples?workspace=ws_default`, { platform: "wechat_mp", publicationId: pubId, ts: "2026-12-07T10:00", views: 120 });
  assert.equal(sample.status, 200); assert.equal(sample.json.sample.views, 120);
  const list = await call("GET", `/api/works/${work.id}/metrics?workspace=ws_default`); assert.equal(list.json.daily.length, 1); assert.equal(list.json.samples.length, 1);
});
await check("无发布实例的作品级指标允许空账号", async () => {
  const r = await call("POST", `/api/works/${work.id}/metrics?workspace=ws_default`, { platform: "xhs", day: "2026-12-07", views: 10 });
  assert.equal(r.status, 200); assert.equal(r.json.metric.scopeKey, `work:${work.id}`); assert.equal(r.json.metric.accountId, null);
});
await check("Campaign 保留 UTM 并计算净额", async () => {
  const r = await call("POST", `/api/works/${work.id}/campaigns?workspace=ws_default`, { accountId: "acct_gzh", platform: "wechat_mp", campaignKey: "legacy-utm-key", targetUrl: "https://example.com", trackedUrl: "https://example.com?utm_campaign=legacy-utm-key", grossAmountCents: 1000, refundAmountCents: 200 });
  assert.equal(r.status, 200); assert.equal(r.json.campaign.campaignKey, "legacy-utm-key"); assert.equal(r.json.campaign.netAmountCents, 800);
  const bad = await call("POST", `/api/works/${work.id}/campaigns?workspace=ws_default`, { accountId: "acct_gzh", platform: "wechat_mp", campaignKey: "bad", targetUrl: "https://example.com", trackedUrl: "https://example.com", grossAmountCents: 100, refundAmountCents: 200 });
  assert.equal(bad.status, 400);
});
await check("跨空间读取发布记录返回 404", async () => {
  const r = await call("GET", `/api/publications/${pubId}?workspace=ws_other`); assert.equal(r.status, 404);
});
await check("不匹配账号平台拒绝创建发布", async () => {
  const r = await call("POST", "/api/publications?workspace=ws_default", { workId: work.id, revisionId: finalized.revisionId, accountId: "acct_xhs", platform: "wechat_mp", contentType: "图文（news）" });
  assert.equal(r.status, 400);
});
await check("Widget 使用新指标与任务口径", async () => {
  const payload = buildWidgetPayload(db, { accountKey: "gzh" });
  assert.equal(payload.totals.views, 100);
  assert.equal(payload.tasks.awaitingConfirm, 0);
  assert.equal(payload.latestEpisode?.code, work.id);
});
await check("Doctor 统计新项目作品与指标", () => {
  const report = runSystemDoctor(db);
  const item = report.items.find((i: any) => i.id === "database");
  assert.ok(item.detail.includes("项目 1 个"));
  assert.ok(item.detail.includes("作品 1 件"));
  assert.ok(item.detail.includes("指标快照 2 条"));
});
await check("FTS v2 空间隔离且支持零账号项目", () => {
  rebuildWorkFts(db, sqlite);
  const hit = searchFts(sqlite, "P3b", { workspaceId: "ws_default" });
  assert.ok(hit.some((h: any) => h.entityType === "project"));
  assert.equal(searchFts(sqlite, "P3b", { workspaceId: "ws_other" }).length, 0);
});
await check("同日不同店铺日转化拒绝覆盖", async () => {
  recordConversionDaily(db, { accountKey: "gzh", day: "2026-12-07", shopName: "店铺A", grossYuan: 10 });
  assert.throws(() => recordConversionDaily(db, { accountKey: "gzh", day: "2026-12-07", shopName: "店铺B", grossYuan: 20 }), /不能静默覆盖/);
});
await check("旧指标与转化接口走新模型", async () => {
  const metrics = getMetricsOverview(db, { accountKey: "gzh" });
  assert.equal(metrics.summary.totalViews, 100);
  const conversions = getConversionOverview(db, { accountKey: "gzh" });
  assert.equal(conversions.campaigns[0]?.campaignKey, "legacy-utm-key");
  assert.equal(conversions.summary.netYuan, 8);
});
await check("Reset 清空新事实表与导出目录", () => {
  const dir = path.join(dataDir, "project-exports", work.id);
  fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, "x.zip"), "x");
  const result = resetWorkspaceData(db, dataDir);
  assert.ok((result.counts.work_publications ?? 0) >= 1);
  assert.ok((result.counts.work_metric_daily ?? 0) >= 2);
  assert.ok(!fs.existsSync(dir));
});
await check("生产库未写入", () => {
  const after = fs.existsSync(prodDb) ? fs.statSync(prodDb).mtimeMs : null; assert.equal(after, before); return { before, after };
});

const failed = checks.filter((c) => !c.ok);
console.log(JSON.stringify({ total: checks.length, failed: failed.length, checks }, null, 2));
sqlite.close(); fs.rmSync(root, { recursive: true, force: true });
if (failed.length) process.exit(1);
