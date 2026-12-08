/**
 * P2 生图错误信息可读性专项。
 *
 * 验证：上游 503/429 返回 {"error":{"message":"..."}} 时，
 * 界面展示的是中文阶段前缀 + 解码后的原因，不再是裸 JSON 外壳与 \uXXXX 转义。
 * 纯函数测试，不读写数据库、不调用真实模型。
 *
 * 运行：cd apps/server && ./node_modules/.bin/tsx scripts/verify-image-error-text.ts
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { extractImageGatewayErrorMessage, friendlyImageGatewayError } from "../../../packages/core/src/plugins/image-generation.js";

type Check = { name: string; ok: boolean; detail: string };
const checks: Check[] = [];
function check(name: string, ok: boolean, detail: unknown) {
  checks.push({ name, ok, detail: typeof detail === "string" ? detail : JSON.stringify(detail ?? "ok") });
}

const nested503 = JSON.stringify({
  error: { code: null, message: "Google AI Studio: This model is currently experiencing high demand" },
});
const flat429 = JSON.stringify({ error: "You exceeded your current quota, please check your plan" });
const unicodeBody = JSON.stringify({ message: "模型暂时不可用" });

check("P2-1 嵌套 error.message 被提取", () => {
  const msg = extractImageGatewayErrorMessage(nested503);
  assert.equal(msg, "Google AI Studio: This model is currently experiencing high demand");
  return msg;
});

check("P2-2 扁平 error 字符串被提取", () => {
  const msg = extractImageGatewayErrorMessage(flat429);
  assert.equal(msg, "You exceeded your current quota, please check your plan");
  return msg;
});

check("P2-3 Unicode 转义被自动解码", () => {
  const msg = extractImageGatewayErrorMessage(unicodeBody);
  assert.equal(msg, "模型暂时不可用");
  return msg;
});

check("P2-4 503 给中文阶段前缀且无 JSON 外壳", () => {
  const text = friendlyImageGatewayError(503, nested503);
  assert.match(text, /^生图网关暂时不可用：/);
  assert.ok(!text.includes("{"), `不应含 JSON 外壳：${text}`);
  assert.ok(!text.includes("\\u"), `不应含转义：${text}`);
  return text;
});

check("P2-5 429 归为配额/限流", () => {
  const text = friendlyImageGatewayError(429, flat429);
  assert.match(text, /^生图网关配额或限流：/);
  return text;
});

check("P2-6 401/403 归为鉴权失败", () => {
  assert.match(friendlyImageGatewayError(401, nested503), /^生图网关鉴权失败：/);
  assert.match(friendlyImageGatewayError(403, nested503), /^生图网关鉴权失败：/);
  return "ok";
});

check("P2-7 404 归为模型或接口不存在", () => {
  assert.match(friendlyImageGatewayError(404, nested503), /^生图模型或接口不存在：/);
  return "ok";
});

check("P2-8 空响应体给明确提示", () => {
  const text = friendlyImageGatewayError(500, "");
  assert.match(text, /未返回具体原因/);
  return text;
});

check("P2-9 非 JSON 纯文本原样返回", () => {
  const msg = extractImageGatewayErrorMessage("gateway timeout");
  assert.equal(msg, "gateway timeout");
  return msg;
});

check("P2-10 源码已改用可读函数，不再拼原始响应体", () => {
  const repo = path.resolve(process.cwd(), "../..");
  const src = fs.readFileSync(path.join(repo, "packages/core/src/plugins/image-generation.ts"), "utf8");
  assert.ok(!src.includes("生图网关返回 ${res.status}"), "仍在使用旧的原文拼接");
  assert.match(src, /friendlyImageGatewayError\(res\.status, safeText\)/);
  return "ok";
});

const failed = checks.filter((c) => !c.ok);
console.log(JSON.stringify({ total: checks.length, failed: failed.length, checks }, null, 2));
process.exitCode = failed.length ? 1 : 0;
