/** 公众号离线文章读取边界：软链接越界返回 403，正常文章可读；临时目录。 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runMigrations } from "@ws/db";
import { createApp } from "../src/app.js";

const repo = path.resolve(process.cwd(), "../..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-article-path-"));
const dataDir = path.join(root, "data");
const articles = path.join(dataDir, "articles_full", "account");
fs.mkdirSync(articles, { recursive: true });
const secret = path.join(root, "secret.html");
fs.writeFileSync(secret, "secret");
fs.writeFileSync(path.join(articles, "ok.html"), "<p>ok</p>");
fs.symlinkSync(secret, path.join(articles, "leak.html"));
const { db, sqlite } = runMigrations(path.join(root, "app.db"));
sqlite.prepare("INSERT INTO settings(key,value) VALUES ('source.wechat.dataDir',?)").run(dataDir);
const app = createApp(db, { sqlite, repoRoot: repo, dataDir });
const url = (file: string) => `/api/source/wechat/file?path=${encodeURIComponent(file)}`;

const normal = await app.request(url(path.join(articles, "ok.html")));
assert.equal(normal.status, 200);
assert.equal(await normal.text(), "<p>ok</p>");
for (const file of [path.join(articles, "leak.html"), secret]) {
  const response = await app.request(url(file));
  assert.equal(response.status, 403, file);
}
console.log(JSON.stringify({ ok: true, checks: 3, productionUntouched: true }));
sqlite.close();
fs.rmSync(root, { recursive: true, force: true });
