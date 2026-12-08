/** 数据正确性回归：Campaign 冲突、草稿状态、选题立项字段；临时库。 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runMigrations } from "@ws/db";
import { createProject, createWork, finalizeWork, saveWorkDraft, upsertWorkCampaign } from "@ws/core";
import { createApp } from "../src/app.js";

const repo = path.resolve(process.cwd(), "../..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-data-correctness-"));
const migrated = runMigrations(path.join(root, "app.db"));
const { db, sqlite } = migrated;
const now = new Date().toISOString();
sqlite.exec(`
  INSERT INTO accounts(id,slug,name,platform,workspace_id,status,created_at,updated_at) VALUES ('acct','acct','账号','xhs','ws_default','active','${now}','${now}');
  INSERT INTO topics(id,account_id,workspace_id,title,status,created_at,updated_at) VALUES ('topic','acct','ws_default','已立项选题','inbox','${now}','${now}');
`);
const projectA = createProject(db, { workspaceId: "ws_default", title: "项目A", topicId: "topic" });
const projectB = createProject(db, { workspaceId: "ws_default", title: "项目B" });
const workA = createWork(db, { projectId: projectA.id, workspaceId: "ws_default", form: "shortform", title: "作品A" });
const workB = createWork(db, { projectId: projectB.id, workspaceId: "ws_default", form: "shortform", title: "作品B" });
const checks: Array<{ name: string; ok: boolean; detail?: unknown }> = [];
async function check(name: string, fn: () => unknown) {
  try { checks.push({ name, ok: true, detail: await fn() }); }
  catch (error) { checks.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) }); }
}
const campaign = { workspaceId: "ws_default", accountId: "acct", platform: "xhs", campaignKey: "shared-utm", targetUrl: "https://example.com/a", trackedUrl: "https://example.com/a?utm=1" };

await check("D01 同作品 Campaign 可更新且不覆盖其他作品", () => {
  upsertWorkCampaign(db, { ...campaign, workId: workA.id, grossAmountCents: 100 });
  upsertWorkCampaign(db, { ...campaign, workId: workA.id, grossAmountCents: 200 });
  assert.throws(() => upsertWorkCampaign(db, { ...campaign, workId: workB.id }), /已被其他作品使用/);
  assert.equal(sqlite.prepare("SELECT gross_amount_cents FROM work_campaigns WHERE campaign_key='shared-utm'").get().gross_amount_cents, 200);
});

await check("D02 定稿后保存草稿恢复 draft 状态", () => {
  saveWorkDraft(db, { workId: workA.id, workspaceId: "ws_default", title: "作品A", body: { schemaVersion: 1, text: "正文" }, expectedRevision: 0 });
  finalizeWork(db, { workId: workA.id, workspaceId: "ws_default", expectedRevision: 1 });
  const saved = saveWorkDraft(db, { workId: workA.id, workspaceId: "ws_default", title: "作品A", body: { schemaVersion: 1, text: "修改" }, expectedRevision: 1 });
  assert.equal(saved.status, "draft");
});

await check("D03 选题列表返回已立项项目与状态", async () => {
  const app = createApp(db, { sqlite, repoRoot: repo, dataDir: root });
  const res = await app.request("/api/topics?account=acct&workspace=ws_default");
  assert.equal(res.status, 200);
  const body = await res.json();
  const topic = body.topics.find((item: { id: string }) => item.id === "topic");
  assert.equal(topic.contentCode, projectA.id);
  assert.ok(topic.contentStatus);
});

const failed = checks.filter((item) => !item.ok);
console.log(JSON.stringify({ total: checks.length, failed: failed.length, checks }, null, 2));
sqlite.close();
fs.rmSync(root, { recursive: true, force: true });
if (failed.length) process.exit(1);
