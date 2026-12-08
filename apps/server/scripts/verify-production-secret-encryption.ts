/** 生产网关密钥加密隔离演练：只读备份到临时副本，不写生产库。 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { backupDbReadonly, createDb, modelGateways, type Db } from "@ws/db";
import { eq } from "drizzle-orm";
import { decryptSecret, encryptSecret, readModelCatalogWithSecrets, resetSecretKeyCache } from "@ws/core";

const repo = path.resolve(process.cwd(), "../..");
const prodPath = path.join(repo, "data/app.db");
const prodHash = crypto.createHash("sha256").update(fs.readFileSync(prodPath)).digest("hex");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-secret-drill-"));
const copy = path.join(root, "production-copy.db");
await backupDbReadonly(prodPath, copy);
process.env.WS_SECRET_KEY_FILE = path.join(root, "secret.key");
resetSecretKeyCache();
const { db, sqlite } = createDb(copy);

function encryptStoredGateways(conn: Db) {
  let migrated = 0;
  for (const row of conn.select().from(modelGateways).all()) {
    if (!row.apiKey || row.apiKey.startsWith("v1:")) continue;
    const decrypted = row.apiKey;
    const encrypted = encryptSecret(decrypted);
    conn.update(modelGateways).set({ apiKey: encrypted }).where(eq(modelGateways.id, row.id)).run();
    assert.equal(decryptSecret(encrypted), decrypted);
    migrated++;
  }
  return migrated;
}

const sourceRows = sqlite.prepare("SELECT id, api_key FROM model_gateways ORDER BY id").all() as Array<{ id: string; api_key: string }>;
// 使用独立夹具验证明文加密；生产副本已加密时只验证幂等与解密，不再要求存在明文。
const plaintext = sourceRows.find((row) => row.api_key && !row.api_key.startsWith("v1:"));
const fixtureId = "__verify_plaintext_fixture__";
if (plaintext) {
  plaintext.api_key = "verify-only-plaintext";
  db.update(modelGateways).set({ apiKey: plaintext.api_key }).where(eq(modelGateways.id, plaintext.id)).run();
} else {
  db.insert(modelGateways).values({ id: fixtureId, name: "验证夹具", baseUrl: "https://example.invalid", apiKey: "verify-only-plaintext" }).run();
}
const fixture = sqlite.prepare("SELECT api_key FROM model_gateways WHERE id=?").get(plaintext?.id ?? fixtureId).api_key;
const migrated = encryptStoredGateways(db);
assert.equal(migrated, 1);
const stored = sqlite.prepare("SELECT api_key FROM model_gateways WHERE id=?").get(plaintext?.id ?? fixtureId).api_key;
assert.match(stored, /^v1:/);
assert.equal(decryptSecret(stored), "verify-only-plaintext");
// 生产密文使用生产密钥，临时密钥无法解密；这里只验证夹具与生产副本未被改写。
if (plaintext) {
  const secrets = readModelCatalogWithSecrets(db).gatewaySecrets;
  assert.equal(secrets[plaintext.id], "verify-only-plaintext");
}
assert.equal(sqlite.pragma("integrity_check", { simple: true }), "ok");
assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
assert.equal(encryptStoredGateways(db), 0);
assert.equal(fs.statSync(process.env.WS_SECRET_KEY_FILE!).mode & 0o777, 0o600);
assert.equal(crypto.createHash("sha256").update(fs.readFileSync(prodPath)).digest("hex"), prodHash);
console.log(JSON.stringify({ ok: true, migrated, fixtureVerified: true, source: "production readonly copy", productionUnchanged: true, keyMode: "0600" }, null, 2));
sqlite.close();
fs.rmSync(root, { recursive: true, force: true });
