/**
 * 生产模型网关密钥加密：先备份数据库与密钥文件，再在单事务中加密历史明文。
 * 仅在用户明确授权生产写入后运行；日志与报告不包含任何密钥明文或密文。
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { and, eq } from "drizzle-orm";
import { backupDbReadonly, createDb, modelGateways } from "@ws/db";
import { decryptSecret, encryptSecret, resetSecretKeyCache, secretKeyPath } from "@ws/core";

const requireDb = createRequire(path.resolve(process.cwd(), "../../packages/db/package.json"));
const Database = requireDb("better-sqlite3") as any;
assert.equal(process.env.WS_ALLOW_GATEWAY_SECRET_ENCRYPTION, "1", "拒绝执行：需要显式设置 WS_ALLOW_GATEWAY_SECRET_ENCRYPTION=1。");
const repo = path.resolve(process.cwd(), "../..");
const prodPath = path.resolve(process.env.GATEWAY_SECRET_DB_PATH ?? path.join(repo, "data/app.db"));
const keyPath = secretKeyPath();
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const productionPath = path.join(repo, "data/app.db");
const isProduction = path.resolve(prodPath) === productionPath;
const backupDir = path.join(repo, "reports", `${isProduction ? "production" : "isolated"}-gateway-secret-encryption-${stamp}`);
fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });

function sha256(file: string) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

assert.ok(fs.existsSync(keyPath), "加密密钥文件不存在，拒绝创建新密钥后继续。");
assert.equal(fs.statSync(keyPath).mode & 0o777, 0o600, "加密密钥文件权限必须为 0600。");
const beforeHash = sha256(prodPath);
const beforeKeyHash = sha256(keyPath);
const databaseBackup = path.join(backupDir, "app.db.before");
const keyBackup = path.join(backupDir, "secret.before");
await backupDbReadonly(prodPath, databaseBackup);
fs.copyFileSync(keyPath, keyBackup, fs.constants.COPYFILE_EXCL);
fs.chmodSync(keyBackup, 0o600);

const backup = new Database(databaseBackup, { readonly: true });
const pending = backup.prepare("SELECT id FROM model_gateways WHERE api_key != '' AND api_key NOT LIKE 'v1:%' ORDER BY id").all() as Array<{ id: string }>;
assert.equal(backup.pragma("integrity_check", { simple: true }), "ok");
assert.deepEqual(backup.pragma("foreign_key_check"), []);
backup.close();
assert.ok(pending.length > 0, "没有待加密的历史明文密钥。");
assert.equal(sha256(keyBackup), beforeKeyHash);

const { db, sqlite } = createDb(prodPath);
const encryptedIds: string[] = [];
try {
  db.transaction((tx) => {
    const rows = tx.select().from(modelGateways).orderBy(modelGateways.id).all();
    for (const row of rows) {
      if (!row.apiKey || row.apiKey.startsWith("v1:")) continue;
      const cipher = encryptSecret(row.apiKey);
      assert.equal(decryptSecret(cipher), row.apiKey);
      const changed = tx.update(modelGateways).set({ apiKey: cipher, updatedAt: new Date().toISOString() })
        .where(and(eq(modelGateways.id, row.id), eq(modelGateways.apiKey, row.apiKey))).run();
      assert.equal(changed.changes, 1, `网关 ${row.id} 已被并发修改，事务回滚。`);
      encryptedIds.push(row.id);
    }
    assert.equal(encryptedIds.length, pending.length, "待加密密钥数量发生变化，事务回滚。");
  });
} catch (error) {
  sqlite.close();
  throw error;
}

const verify = new Database(prodPath, { readonly: true });
try {
  assert.equal(verify.prepare("SELECT COUNT(*) AS n FROM model_gateways WHERE api_key != '' AND api_key NOT LIKE 'v1:%'").get().n, 0);
  assert.equal(verify.pragma("integrity_check", { simple: true }), "ok");
  assert.deepEqual(verify.pragma("foreign_key_check"), []);
  const rows = verify.prepare("SELECT id, api_key FROM model_gateways WHERE api_key != '' ORDER BY id").all() as Array<{ id: string; api_key: string }>;
  resetSecretKeyCache();
  for (const row of rows) {
    assert.match(row.api_key, /^v1:/);
    assert.ok(decryptSecret(row.api_key).length > 0);
  }
} finally {
  verify.close();
  sqlite.close();
}
assert.equal(sha256(prodPath) === beforeHash, false, "数据库哈希未变化，加密可能未生效。");
assert.equal(sha256(keyPath), beforeKeyHash, "加密密钥文件不应被修改。");

const report = {
  ok: true,
  executedAt: new Date().toISOString(),
  target: isProduction ? "production" : "isolated",
  encryptedGatewayIds: encryptedIds,
  encryptedCount: encryptedIds.length,
  remainingPlaintext: 0,
  integrityCheck: "ok",
  foreignKeyErrors: 0,
  databaseSha256Before: beforeHash,
  databaseSha256After: sha256(prodPath),
  keyFileUnchanged: true,
  backupDir: path.relative(repo, backupDir),
  note: "备份目录包含数据库和加密密钥，不得提交到版本库。",
};
fs.writeFileSync(path.join(backupDir, "result.json"), JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
console.log(JSON.stringify(report, null, 2));
