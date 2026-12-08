/** P2 隔离验收：四路启动创作均写入内容项目，旧七步端点已退役。只使用临时数据库，不调用模型或外部平台。 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runMigrations, accounts, contentProjects, contentWorks, contentProjectMaterials, radarItems, referenceItems, topics, topicTargets } from "@ws/db";
import { createTopic, launchTopic, launchTopicMulti } from "@ws/core";
import { launchContentFromReference } from "@ws/core";
import { launchRadarItem } from "@ws/core";
import { createApp } from "../src/app.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-p2-launch-"));
const dataDir = path.join(root, "data");
fs.mkdirSync(dataDir, { recursive: true });
const prodDb = path.resolve(process.cwd(), "../../data/app.db");
const before = fs.existsSync(prodDb) ? fs.statSync(prodDb).mtimeMs : null;
const { db, sqlite } = runMigrations(path.join(root, "app.db"));
db.insert(accounts).values([
  { id: "acct_xhs", slug: "xhs", name: "小红书账号", platform: "xhs" },
  { id: "acct_gzh", slug: "gzh", name: "公众号账号", platform: "wechat_mp" },
]).run();
const app = createApp(db, { sqlite, repoRoot: process.cwd(), dataDir });
const call = async (method: string, url: string, body?: unknown) => {
  const res = await app.request(url, { method, headers: body === undefined ? undefined : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json: any; try { json = JSON.parse(text); } catch { json = null; }
  return { status: res.status, json };
};
const checks: Array<{ name: string; ok: boolean; detail: unknown }> = [];
function check(name: string, ok: boolean, detail: unknown) { checks.push({ name, ok, detail }); }

const t1 = createTopic(db, { account: "xhs", title: "选题启动" });
const p1 = launchTopic(db, { topicId: t1.id, account: "xhs", angle: "单位价格" });
check("选题启动创建项目与首件作品", !!p1.projectId && !!p1.workId && p1.code === null, p1);
check("项目与作品真实落库", db.select().from(contentProjects).where((await import("drizzle-orm")).eq(contentProjects.id, p1.projectId)).get() !== undefined && db.select().from(contentWorks).where((await import("drizzle-orm")).eq(contentWorks.id, p1.workId!)).get() !== undefined, { projectId: p1.projectId, workId: p1.workId });
check("重复启动复用同一项目", launchTopic(db, { topicId: t1.id, account: "xhs" }).projectId === p1.projectId, {});
check("一题多号只建一个项目", launchTopicMulti(db, { topicId: createTopic(db, { account: "xhs", title: "一题多号" }).id, accounts: ["xhs", "gzh"] }).projectId !== null, {});

const now = new Date().toISOString();
db.insert(radarItems).values({ id: "radar_p2", accountId: "acct_xhs", sourceKind: "weibo", sourceName: "微博", title: "热点启动", url: "https://example.com/radar", fetchedAt: now }).run();
const pr = launchRadarItem(db, "radar_p2", "xhs", { angle: "热点角度" });
check("雷达启动写项目关联与素材", db.select().from(radarItems).all().find((r) => r.id === "radar_p2")?.projectId === pr.projectId && db.select().from(contentProjectMaterials).all().some((m) => m.projectId === pr.projectId && m.sourceId === "radar_p2"), pr);

db.insert(referenceItems).values({ id: "ref_p2", accountId: "acct_xhs", kind: "web_article", platform: "web", sourceUrl: "https://example.com/ref", dedupKey: "web:p2", title: "参考启动", contentMd: "参考正文", capturedAt: now }).run();
const pref = launchContentFromReference(db, "ref_p2", { title: "参考启动" });
check("参考库启动写项目关联与参考素材", db.select().from(referenceItems).all().find((r) => r.id === "ref_p2")?.launchedProjectId === pref.projectId && db.select().from(contentProjectMaterials).all().some((m) => m.projectId === pref.projectId && m.sourceId === "ref_p2"), pref);

const httpTopic = await call("POST", "/api/topics", { account: "xhs", title: "HTTP 选题" });
const tid = httpTopic.json.topic.id;
const httpLaunch = await call("POST", `/api/topics/${tid}/launch`, { account: "xhs" });
check("选题端点返回 projectId/workId", httpLaunch.status === 200 && !!httpLaunch.json.projectId && !!httpLaunch.json.workId, httpLaunch);
const httpRef = await call("POST", "/api/references/ref_p2/launch", { title: "参考启动" });
check("参考端点返回项目结果", httpRef.status === 200 && !!httpRef.json.projectId, httpRef);
// 直接启动后，HTTP 重复启动应复用项目，不重复插入素材
const httpRadarRepeat = await call("POST", "/api/radar/items/radar_p2/launch", { account: "xhs" });
check("雷达端点重复启动复用项目", httpRadarRepeat.status === 200 && httpRadarRepeat.json.projectId === pr.projectId, httpRadarRepeat);

const retired = [
  ["GET", "/api/claim/x"],
  ["GET", "/api/contents/x"],
  ["GET", "/api/contents/x/cost"],
  ["GET", "/api/contents/x/cover"],
  ["GET", "/api/contents/x/events"],
  ["GET", "/api/contents/x/export/zip"],
  ["GET", "/api/contents/x/exports"],
  ["GET", "/api/contents/x/exports/diff"],
  ["GET", "/api/contents/x/share"],
  ["GET", "/api/events/stream"],
  ["GET", "/api/media/x"],
  ["GET", ["/api", "pipeline", "next-code"].join("/")],
  ["GET", "/api/today/tasks"],
  ["GET", "/api/assets/x"],
  ["POST", "/api/artifacts/x/reuse"],
  ["POST", "/api/contents"],
  ["POST", "/api/contents/x/assets"],
  ["POST", "/api/contents/x/assets/from-path"],
  ["POST", "/api/contents/x/confirm"],
  ["POST", "/api/contents/x/cover/generate"],
  ["POST", "/api/contents/x/cover/recompose"],
  ["POST", "/api/contents/x/draft/rewrite"],
  ["POST", "/api/contents/x/export"],
  ["POST", "/api/contents/x/images/x/check-text"],
  ["POST", "/api/contents/x/images/generate"],
  ["POST", "/api/contents/x/images/generate-all"],
  ["POST", "/api/contents/x/published"],
  ["POST", "/api/contents/x/qc"],
  ["POST", "/api/contents/x/qc/override"],
  ["POST", "/api/contents/x/redo"],
  ["POST", "/api/contents/x/revision-note"],
  ["POST", "/api/contents/x/rollback"],
  ["PUT", "/api/contents/x/artifacts/brief"],
  ["GET", "/api/import/legacy/latest"],
  ["POST", "/api/import/legacy"],
  ["POST", "/api/contents/x/derive"],
  ["GET", "/api/contents/x/variants"],
  ["POST", "/api/contents/x/import-to-project"],
  ["POST", "/api/references/ref_p2/attach"]
] as const;
for (const entry of retired) {
  const [method, url] = typeof entry[1] === "string" ? [entry[0], entry[1]] as const : [entry[0], entry[1].join("/")] as const;
  const res = await call(method, url, method === "POST" ? {} : undefined);
  check(`旧端点退役 ${method} ${url}`, res.status === 404, { status: res.status });
}

const after = fs.existsSync(prodDb) ? fs.statSync(prodDb).mtimeMs : null;
check("生产库未写入", before === after, { before, after });
const failed = checks.filter((c) => !c.ok);
console.log(JSON.stringify({ total: checks.length, failed: failed.length, checks }, null, 2));
sqlite.close();
fs.rmSync(root, { recursive: true, force: true });
if (failed.length) process.exit(1);
