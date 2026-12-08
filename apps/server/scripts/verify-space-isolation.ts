/** 多空间资源隔离：参考库、选题立项与我的作品媒体评论；仅临时库。 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runMigrations } from "@ws/db";
import { createProject, deleteReferenceBlogger, deleteReferenceItem, getReferenceItemDetail, updateReferenceItem } from "@ws/core";
import { createApp } from "../src/app.js";

const repo = path.resolve(process.cwd(), "../..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-space-isolation-"));
const migrated = runMigrations(path.join(root, "app.db"));
const { db, sqlite } = migrated;
const now = new Date().toISOString();
sqlite.exec(`
  INSERT INTO workspaces(id,slug,name,sort_order,last_path,style_ref_asset_ids,created_at,updated_at) VALUES
    ('ws_a','a','空间A',0,'/projects','[]','${now}','${now}'),
    ('ws_b','b','空间B',1,'/projects','[]','${now}','${now}');
  INSERT INTO accounts(id,slug,name,platform,workspace_id,status,created_at,updated_at) VALUES
    ('acct_a','acct_a','账号A','xhs','ws_a','active','${now}','${now}'),
    ('acct_b','acct_b','账号B','xhs','ws_b','active','${now}','${now}');
  INSERT INTO reference_bloggers(id,account_id,platform,external_user_id,nickname,homepage_url,created_at,updated_at)
    VALUES ('blog_a','acct_a','xhs','u1','博主A','https://example.com/a','${now}','${now}');
  INSERT INTO reference_items(id,account_id,blogger_id,kind,platform,source_url,dedup_key,title,content_md,media_json,stats_json,comments_json,tags,analysis_json,starred,captured_at,created_at,updated_at)
    VALUES ('ref_a','acct_a','blog_a','xhs_note','xhs','https://example.com/ref','x:1','参考A','正文','[]','{}','[]','[]','{}',0,'${now}','${now}','${now}');
  INSERT INTO topics(id,account_id,workspace_id,title,status,created_at,updated_at)
    VALUES ('topic_a','acct_a','ws_a','选题A','inbox','${now}','${now}');
  INSERT INTO works(id,account_id,workspace_id,platform,platform_work_id,first_seen_at,last_synced_at,created_at,updated_at)
    VALUES ('work_a','acct_a','ws_a','douyin','sec1','${now}','${now}','${now}','${now}');
`);

const app = createApp(db, { sqlite, repoRoot: repo, dataDir: root });
const checks: Array<{ name: string; ok: boolean; detail?: unknown }> = [];
async function check(name: string, fn: () => unknown) {
  try { checks.push({ name, ok: true, detail: await fn() }); }
  catch (error) { checks.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) }); }
}
function request(url: string, method = "GET", body?: unknown) {
  return app.request(url, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
}

await check("X01 参考详情与封面拒绝跨空间", async () => {
  assert.equal((await request("/api/references/ref_a?workspace=ws_b")).status, 404);
  assert.equal((await request("/api/references/cover/ref_a?workspace=ws_b")).status, 404);
  assert.equal((await request("/api/references/ref_a")).status, 400);
});

await check("X02 参考修改删除与博主删除拒绝跨空间", async () => {
  assert.equal((await request("/api/references/ref_a?workspace=ws_b", "PATCH", { title: "篡改" })).status, 400);
  assert.equal((await request("/api/references/ref_a?workspace=ws_b", "DELETE")).status, 200);
  assert.equal(getReferenceItemDetail(db, "ref_a", "ws_a")?.title, "参考A");
  assert.equal((await request("/api/references/bloggers/blog_a?workspace=ws_b&deleteNotes=1", "DELETE")).status, 400);
  assert.ok(getReferenceItemDetail(db, "ref_a", "ws_a"));
  assert.throws(() => deleteReferenceBlogger(db, "blog_a", { workspaceId: "ws_b", deleteNotes: true }), /未找到/);
});

await check("X03 项目不能绑定其他空间选题", () => {
  assert.throws(() => createProject(db, { workspaceId: "ws_b", title: "跨空间", topicId: "topic_a" }), /选题/);
  assert.ok(createProject(db, { workspaceId: "ws_a", title: "本空间", topicId: "topic_a" }));
});

await check("X04 我的作品媒体评论拒绝跨空间", async () => {
  for (const suffix of ["media", "comments", "comments/sync"]) {
    const res = await request(`/api/my-works/works/work_a/${suffix}?workspaceId=ws_b`, suffix.endsWith("sync") ? "POST" : "GET");
    assert.equal(res.status, 404, suffix);
  }
  assert.equal((await request("/api/my-works/works/work_a/media?workspaceId=ws_a")).status, 200);
});

await check("X05 事实接口拒绝请求体覆盖空间", async () => {
  const res = await request("/api/works/work_a/metrics?workspace=ws_b", "POST", {
    workspaceId: "ws_a", platform: "douyin", day: "2026-12-07", views: 1,
  });
  assert.equal(res.status, 403);
});

await check("X06 有采集作品的账号拒绝跨空间迁移", async () => {
  const res = await request("/api/accounts/acct_a", "PATCH", { workspaceId: "ws_b" });
  assert.equal(res.status, 400);
  assert.equal(sqlite.prepare("SELECT workspace_id FROM accounts WHERE id='acct_a'").get().workspace_id, "ws_a");
});

await check("X07 空间规范与 IP 角色更新拒绝跨空间 ID", async () => {
  sqlite.exec(`
    INSERT INTO specs(id,account_id,workspace_id,kind,version,title,body,active,created_at,updated_at)
      VALUES ('spec_a','acct_a','ws_a','profile',1,'规范A','正文',1,'${now}','${now}');
    INSERT INTO ip_characters(id,workspace_id,account_id,name,active,created_at,updated_at)
      VALUES ('ip_a','ws_a','acct_a','角色A',1,'${now}','${now}');
  `);
  assert.equal((await request("/api/specs/spec_a?workspace=ws_b", "PUT", { title: "篡改" })).status, 400);
  assert.equal((await request("/api/specs/spec_a/active?workspace=ws_b", "PATCH", { active: false })).status, 400);
  assert.equal((await request("/api/ip-characters/ip_a?workspace=ws_b", "PUT", { name: "篡改" })).status, 400);
  assert.equal((await request("/api/ip-characters/ip_a/active?workspace=ws_b", "PATCH", { active: false })).status, 400);
  assert.equal(sqlite.prepare("SELECT title FROM specs WHERE id='spec_a'").get().title, "规范A");
  assert.equal(sqlite.prepare("SELECT name FROM ip_characters WHERE id='ip_a'").get().name, "角色A");
  assert.equal((await request("/api/specs/spec_a?workspace=ws_a", "PUT", { title: "更新" })).status, 200);
});

await check("X08 文件夹重命名与删除拒绝跨空间", async () => {
  sqlite.exec("INSERT INTO work_folders(id,workspace_id,name,sort_order,created_at,updated_at) VALUES ('folder_a','ws_a','文件夹A',0,'${now}','${now}')");
  assert.equal((await request("/api/my-works/folders/folder_a?workspaceId=ws_b", "PATCH", { name: "篡改" })).status, 404);
  assert.equal((await request("/api/my-works/folders/folder_a?workspaceId=ws_b", "DELETE")).status, 404);
  assert.equal(sqlite.prepare("SELECT name FROM work_folders WHERE id='folder_a'").get().name, "文件夹A");
  assert.equal((await request("/api/my-works/folders/folder_a?workspaceId=ws_a", "PATCH", { name: "更新" })).status, 200);
});

const failed = checks.filter((item) => !item.ok);
console.log(JSON.stringify({ total: checks.length, failed: failed.length, checks }, null, 2));
sqlite.close();
fs.rmSync(root, { recursive: true, force: true });
if (failed.length) process.exit(1);
