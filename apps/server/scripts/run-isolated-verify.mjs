/**
 * 一键运行所有离线/隔离验收脚本（自动跳过会产生真实付费调用的 verify-real-image.ts）。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(scriptsDir, "..");
const tsxBin = path.join(serverRoot, "node_modules", ".bin", "tsx");

const SKIP = new Set(["verify-real-image.ts"]);
const scripts = fs
  .readdirSync(scriptsDir)
  .filter((name) => name.startsWith("verify-") && name.endsWith(".ts") && !SKIP.has(name))
  .sort();

if (scripts.length === 0) {
  console.error("未找到任何隔离验收脚本。");
  process.exit(1);
}

let failed = 0;
for (const script of scripts) {
  process.stdout.write(`\n==> Running ${script} ...\n`);
  const res = spawnSync(tsxBin, [path.join(scriptsDir, script)], {
    cwd: serverRoot,
    stdio: "inherit",
    env: process.env,
  });
  if (res.status !== 0) {
    failed += 1;
    console.error(`FAILED: ${script} (exit ${res.status ?? "null"})`);
  }
}

console.log(`\nIsolated verification summary: ${scripts.length - failed}/${scripts.length} passed.`);
if (failed > 0) process.exit(1);
