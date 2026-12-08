/** 重置原子性与失败上报：仅使用临时数据库与临时目录。 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runMigrations } from "@ws/db";
import { resetWorkspaceData, ResetFailure } from "@ws/core";
import { createApp } from "../src/app.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-reset-"));
const repo = path.resolve(process.cwd(), "../..");
const migrated = runMigrations(path.join(root, "reset.db"));
const dataDir = path.join(root, "data");
fs.mkdirSync(dataDir, { recursive: true });
const checks: Array<{ name: string; ok: boolean; detail?: unknown }> = [];
let queue = Promise.resolve();
function check(name: string, fn: () => unknown) {
  queue = queue.then(async () => {
    try { checks.push({ name, ok: true, detail: await fn() }); }
    catch (error) { checks.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) }); }
  });
}
function seed() {
  migrated.sqlite.exec(`
    INSERT INTO accounts (id,slug,name,platform,workspace_id) VALUES ('a','a','账号','xhs','ws_default');
    INSERT INTO content_projects (id,workspace_id,title,status) VALUES ('p','ws_default','项目','active');
  `);
}

check("R01 成功重置清空业务数据并保留配置", () => {
  seed();
  migrated.sqlite.prepare("INSERT INTO settings(key,value) VALUES ('model.gateway','{\"keep\":true}')").run();
  fs.mkdirSync(path.join(dataDir, "assets"), { recursive: true });
  const result = resetWorkspaceData(migrated.db, dataDir);
  assert.deepEqual(result.errors, []);
  assert.equal(migrated.sqlite.prepare("SELECT COUNT(*) AS n FROM accounts").get().n, 0);
  assert.equal(migrated.sqlite.prepare("SELECT COUNT(*) AS n FROM content_projects").get().n, 0);
  assert.equal(migrated.sqlite.prepare("SELECT value FROM settings WHERE key='model.gateway'").get().value, '{"keep":true}');
  assert.ok(fs.statSync(path.join(dataDir, "assets")).isDirectory());
});

check("R02 表删除失败整体回滚", () => {
  seed();
  migrated.sqlite.exec("CREATE TRIGGER block_accounts BEFORE DELETE ON accounts BEGIN SELECT RAISE(ABORT, 'blocked'); END;");
  assert.throws(() => resetWorkspaceData(migrated.db, dataDir));
  assert.equal(migrated.sqlite.prepare("SELECT COUNT(*) AS n FROM accounts").get().n, 1);
  assert.equal(migrated.sqlite.prepare("SELECT COUNT(*) AS n FROM content_projects").get().n, 1);
  migrated.sqlite.exec("DROP TRIGGER block_accounts");
});

check("R03 目录失败显式抛出且不会声称成功", async () => {
  const app = createApp(migrated.db, { sqlite: migrated.sqlite, repoRoot: repo, dataDir });
  await app.request("/api/system/reset", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ confirm: "重置工作台" }) });
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.writeFileSync(dataDir, "block");
  assert.throws(() => resetWorkspaceData(migrated.db, dataDir), (error: unknown) => {
    assert.ok(error instanceof ResetFailure);
    assert.ok(error.result.errors.some((item) => item.includes("目录 assets")));
    return true;
  });
});

check("R04 HTTP 500 返回 ok:false 与失败明细", async () => {
  seed();
  migrated.sqlite.exec("CREATE TRIGGER block_accounts BEFORE DELETE ON accounts BEGIN SELECT RAISE(ABORT, 'blocked'); END;");
  const app = createApp(migrated.db, { sqlite: migrated.sqlite, repoRoot: repo, dataDir });
  const response = await app.request("/api/system/reset", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ confirm: "重置工作台" }),
  });
  assert.equal(response.status, 500);
  const body = await response.json();
  assert.equal(body.ok, false);
  assert.ok(body.error);
  assert.equal(migrated.sqlite.prepare("SELECT COUNT(*) AS n FROM accounts").get().n, 1);
  migrated.sqlite.exec("DROP TRIGGER block_accounts");
});

await queue;
const failed = checks.filter((item) => !item.ok);
console.log(JSON.stringify({ total: checks.length, failed: failed.length, checks }, null, 2));
migrated.sqlite.close();
fs.rmSync(root, { recursive: true, force: true });
if (failed.length) process.exit(1);
