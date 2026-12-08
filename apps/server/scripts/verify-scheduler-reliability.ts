/** 调度可靠性：配置同步固定任务与通知失败语义；临时库，无外部请求。 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { jobs, runMigrations } from "@ws/db";
import { dispatchNotification, writeNotificationConfig } from "@ws/core";
import { createApp } from "../src/app.js";
import { reloadJobScheduler, syncSystemScheduleJobs } from "../src/job-scheduler.js";

const repo = path.resolve(process.cwd(), "../..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-scheduler-reliability-"));
const migrated = runMigrations(path.join(root, "app.db"));
const { db, sqlite } = migrated;
const app = createApp(db, { sqlite, repoRoot: repo, dataDir: root });
const checks: Array<{ name: string; ok: boolean; detail?: unknown }> = [];
async function check(name: string, fn: () => unknown) {
  try { checks.push({ name, ok: true, detail: await fn() }); }
  catch (error) { checks.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) }); }
}

await check("J01 保存调度配置创建固定任务且重复保存不新增", async () => {
  const payload = { enabled: true, radar: { mode: "interval", minutes: 30 }, metricsCollect: { mode: "interval", minutes: 120 }, weeklyDigest: { enabled: true, weekday: 1, time: "09:30" } };
  for (let i = 0; i < 2; i++) {
    const res = await app.request("/api/system/schedules", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    assert.equal(res.status, 200);
  }
  const rows = db.select().from(jobs).all();
  assert.equal(rows.length, 3);
  assert.ok(rows.every((job) => job.status === "queued" && job.nextRunAt));
  reloadJobScheduler(db);
  assert.equal(db.select().from(jobs).all().length, 3);
});

await check("J02 关闭调度移除到期时间", async () => {
  syncSystemScheduleJobs(db);
  const res = await app.request("/api/system/schedules", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: false, radar: { mode: "interval", minutes: 30 }, metricsCollect: { mode: "interval", minutes: 120 }, weeklyDigest: { enabled: true, weekday: 1, time: "09:30" } }) });
  assert.equal(res.status, 200);
  assert.ok(db.select().from(jobs).all().every((job) => job.nextRunAt === null));
});

await check("J05 调度配置与任务同步失败时整体回滚", async () => {
  const before = sqlite.prepare("SELECT value FROM settings WHERE key='system.schedules'").get()?.value;
  const jobsBefore = sqlite.prepare("SELECT COUNT(*) AS n FROM jobs").get().n;
  sqlite.exec("CREATE TRIGGER fail_job_sync BEFORE INSERT ON jobs BEGIN SELECT RAISE(ABORT, 'sync failed'); END;");
  const res = await app.request("/api/system/schedules", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: true, radar: { mode: "interval", minutes: 45 }, metricsCollect: { mode: "interval", minutes: 120 }, weeklyDigest: { enabled: true, weekday: 1, time: "09:30" } }) });
  sqlite.exec("DROP TRIGGER fail_job_sync");
  assert.equal(res.status, 400);
  assert.equal(sqlite.prepare("SELECT value FROM settings WHERE key='system.schedules'").get()?.value, before);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM jobs").get().n, jobsBefore);
});

await check("J04 插件可单独修改生图模型", async () => {
  const res = await app.request("/api/plugins/six-page-infographic", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ imageModelKey: "gateway:image" }),
  });
  assert.equal(res.status, 200);
});

await check("J03 通知全部失败可被识别，部分失败不算全失败", async () => {
  writeNotificationConfig(db, { enabled: true, events: { digest: true }, wecomWebhook: "https://example.invalid/webhook" });
  const failed = await dispatchNotification(db, "测试", { eventKind: "digest", force: true, fetchImpl: async () => new Response("fail", { status: 500 }) });
  assert.equal(failed.results.length, 1);
  assert.equal(failed.results[0]!.ok, false);
  writeNotificationConfig(db, { enabled: true, events: { digest: true }, wecomWebhook: "https://example.invalid/webhook", feishuWebhook: "https://example.invalid/feishu" });
  const partial = await dispatchNotification(db, "测试", { eventKind: "digest", force: true, fetchImpl: async (input) => String(input).includes("feishu") ? new Response(JSON.stringify({ StatusCode: 0 }), { status: 200, headers: { "Content-Type": "application/json" } }) : new Response("fail", { status: 500 }) });
  assert.equal(partial.results.length, 2);
  assert.equal(partial.results.some((result) => result.ok), true);
});

const failed = checks.filter((item) => !item.ok);
console.log(JSON.stringify({ total: checks.length, failed: failed.length, checks }, null, 2));
sqlite.close();
fs.rmSync(root, { recursive: true, force: true });
if (failed.length) process.exit(1);
