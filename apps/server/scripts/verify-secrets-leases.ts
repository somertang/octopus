/** 模型密钥落库加密与租约原子性：临时库、临时密钥、无外部请求。 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { runMigrations } from "@ws/db";
import { acquireLease, readModelCatalogWithSecrets, renewLease, releaseLease, resetSecretKeyCache, upsertGateway } from "@ws/core";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-secrets-leases-"));
const repo = path.resolve(process.cwd(), "../..");
process.env.WS_SECRET_KEY_FILE = path.join(root, "secret.key");
resetSecretKeyCache();
const migrated = runMigrations(path.join(root, "app.db"));
const checks: Array<{ name: string; ok: boolean; detail?: unknown }> = [];
let queue = Promise.resolve();
function check(name: string, fn: () => unknown) {
  queue = queue.then(async () => {
    try { checks.push({ name, ok: true, detail: await fn() }); }
    catch (error) { checks.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) }); }
  });
}

check("S01 网关密钥密文落库且读取可解密", () => {
  upsertGateway(migrated.db, { id: "gw", name: "网关", baseUrl: "https://example.invalid/v1", apiKey: "sk-test-secret" });
  const raw = migrated.sqlite.prepare("SELECT api_key FROM model_gateways WHERE id='gw'").get().api_key;
  assert.match(raw, /^v1:/);
  assert.ok(!raw.includes("sk-test-secret"));
  assert.equal(readModelCatalogWithSecrets(migrated.db).gatewaySecrets.gw, "sk-test-secret");
});

check("S02 空串保留、null 清空密钥", () => {
  upsertGateway(migrated.db, { id: "gw", name: "网关", baseUrl: "https://example.invalid/v1", apiKey: "" });
  assert.equal(readModelCatalogWithSecrets(migrated.db).gatewaySecrets.gw, "sk-test-secret");
  upsertGateway(migrated.db, { id: "gw", name: "网关", baseUrl: "https://example.invalid/v1", apiKey: null as unknown as string });
  assert.equal(readModelCatalogWithSecrets(migrated.db).gatewaySecrets.gw, "");
});

check("S03 历史明文兼容", () => {
  migrated.sqlite.prepare("UPDATE model_gateways SET api_key='legacy-key' WHERE id='gw'").run();
  assert.equal(readModelCatalogWithSecrets(migrated.db).gatewaySecrets.gw, "legacy-key");
});

check("L01 租约互斥、过期抢占与原子续租释放", () => {
  const now = new Date("2026-12-07T00:00:00.000Z");
  assert.equal(acquireLease(migrated.db, { taskKey: "job", owner: "a", now }).acquired, true);
  assert.equal(acquireLease(migrated.db, { taskKey: "job", owner: "b", now }).reason, "held");
  const later = new Date(now.getTime() + 6 * 60_000);
  assert.equal(acquireLease(migrated.db, { taskKey: "job", owner: "b", now: later }).reason, "expired");
  assert.equal(renewLease(migrated.db, "job", "a"), false);
  assert.equal(renewLease(migrated.db, "job", "b"), true);
  assert.equal(releaseLease(migrated.db, "job", "a"), false);
  assert.equal(releaseLease(migrated.db, "job", "b"), true);
});

check("L02 多进程竞争同一任务仅一个持有者", async () => {
  const worker = `
    import { createDb } from ${JSON.stringify(path.join(repo, "packages/db/src/client.ts"))};
    import { acquireLease } from ${JSON.stringify(path.join(repo, "packages/core/src/infra/task-lease.ts"))};
    const { db, sqlite } = createDb(process.argv[2]);
    const result = acquireLease(db, { taskKey: 'race', owner: process.argv[3], now: new Date('2026-12-07T00:00:00Z') });
    console.log(JSON.stringify(result)); sqlite.close();
  `;
  const script = path.join(root, "worker.ts");
  fs.writeFileSync(script, worker);
  const dbPath = path.join(root, "race.db");
  const raceDb = runMigrations(dbPath);
  raceDb.sqlite.close();
  const outputs = await Promise.all(["a", "b", "c", "d"].map((owner) => new Promise<string>((resolve, reject) => {
    const child = spawn(path.join(repo, "apps/server/node_modules/.bin/tsx"), [script, dbPath, owner], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = ""; let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => code === 0 ? resolve(stdout) : reject(new Error(stderr)));
  })));
  const acquired = outputs.filter((output) => JSON.parse(output).acquired);
  assert.equal(acquired.length, 1);
  const race = runMigrations(dbPath);
  releaseLease(race.db, "race", JSON.parse(acquired[0]!).lease.owner);
  race.sqlite.close();
});

await queue;
const failed = checks.filter((item) => !item.ok);
console.log(JSON.stringify({ total: checks.length, failed: failed.length, checks }, null, 2));
migrated.sqlite.close();
fs.rmSync(root, { recursive: true, force: true });
if (failed.length) process.exit(1);
