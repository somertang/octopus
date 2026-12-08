/** 孤儿清理 UI 隔离验收夹具：临时库 + 临时文件，不读写生产数据。 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { createDb } from "@ws/db";
import { runMigrations } from "@ws/db";
import { createProject } from "@ws/core";
import { createApp } from "../src/app.js";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-orphan-ui-"));
const dataDir = path.join(root, "data");
const dbPath = path.join(root, "app.db");
const migrated = runMigrations(dbPath);
const project = createProject(migrated.db, { workspaceId: "ws_default", title: "UI 孤儿清理验收" });
const assetDir = path.join(dataDir, "project-assets", project.id);
fs.mkdirSync(assetDir, { recursive: true });
const assetName = `${"a".repeat(64)}.png`;
fs.writeFileSync(path.join(assetDir, assetName), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
const old = new Date(Date.now() - 3 * 60 * 60 * 1000);
fs.utimesSync(path.join(assetDir, assetName), old, old);
migrated.sqlite.exec(`
  INSERT INTO content_works(id,project_id,workspace_id,form,title,draft_body,draft_revision,latest_revision_no,status,created_at,updated_at)
  SELECT 'cwork_ui_fixture',id,workspace_id,'image_text','候选验收','{}',0,0,'draft',created_at,updated_at FROM content_projects WHERE id='${project.id}';
  INSERT INTO plugin_runs(id,workspace_id,project_id,work_id,plugin_id,plugin_version,status,outline_state,created_at,updated_at)
  SELECT 'prun_ui_fixture',workspace_id,id,'cwork_ui_fixture','six-page-infographic','test','succeeded','confirmed',created_at,updated_at FROM content_projects WHERE id='${project.id}';
`);
const candidateDir = path.join(dataDir, "plugin-runs", "prun_ui_fixture", "output");
fs.mkdirSync(candidateDir, { recursive: true });
const candidateName = "page-1.png";
fs.writeFileSync(path.join(candidateDir, candidateName), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
fs.utimesSync(path.join(candidateDir, candidateName), old, old);
migrated.sqlite.prepare(`INSERT INTO plugin_candidates(id,run_id,unit_id,kind,seq,relative_path,sha256,bytes,mime,status,created_at,updated_at)
  VALUES ('pcand_ui_fixture','prun_ui_fixture','page-1','image',1,?,?,?,?, 'pending',?,?)`)
  .run(candidateName, "fixture-sha", 4, "image/png", old.toISOString(), old.toISOString());
migrated.sqlite.close();

const { db, sqlite } = createDb(dbPath);
const app = createApp(db, { sqlite, repoRoot: repo, dataDir });
const port = Number(process.env.ORPHAN_UI_PORT ?? 18787);
const rootApp = new Hono();
rootApp.use("*", cors({ origin: "http://127.0.0.1:15173" }));
rootApp.route("/", app);
serve({ fetch: rootApp.fetch, hostname: "127.0.0.1", port }, (info) => {
  console.log(JSON.stringify({ ready: true, port: info.port, root, projectId: project.id, assetName, candidateName }));
});
process.once("SIGTERM", () => { sqlite.close(); fs.rmSync(root, { recursive: true, force: true }); process.exit(0); });
