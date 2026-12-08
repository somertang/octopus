/**
 * 后端不可达 / 上游模型失败分类专项。
 * 使用临时数据库、Vite 临时端口与本机模拟上游，不写生产库、不调用真实模型。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const requireDb = createRequire(path.resolve(process.cwd(), "../../packages/db/package.json"));
const requireWeb = createRequire(path.resolve(process.cwd(), "../../apps/web/package.json"));
const Database = requireDb("better-sqlite3") as any;
import { runMigrations } from "@ws/db";
import { createApp } from "../src/app.js";
import {
  ApiRequestError,
  describeRequestFailure,
  isBackendUnavailable,
  isFrontendUnavailable,
  parseApiErrorBody,
  modelTestFailureCode,
} from "../../web/src/lib/request-error";

const repo = path.resolve(process.cwd(), "../..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-request-errors-"));
const migrated = runMigrations(path.join(root, "app.db"));
const checks: Array<{ name: string; ok: boolean; detail?: unknown }> = [];
let queue = Promise.resolve();
function check(name: string, fn: () => unknown) {
  queue = queue.then(async () => {
    try { checks.push({ name, ok: true, detail: await fn() }); }
    catch (error) { checks.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) }); }
  });
}

async function listen(server: http.Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return address.port;
}
async function close(server: http.Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

let upstreamCalls = 0;
let upstreamMode: "success" | "unauthorized" | "delay" = "success";
const upstream = http.createServer((req, res) => {
  if (req.url === "/v1/models") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ data: [{ id: "test/model" }] }));
    return;
  }
  if (req.url !== "/v1/chat/completions") {
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
    return;
  }
  upstreamCalls += 1;
  if (upstreamMode === "unauthorized") {
    res.writeHead(401, { "Content-Type": "application/json", "x-magpie-rid": "rid_test_401" });
    res.end(JSON.stringify({ error: { message: "invalid api key" } }));
    return;
  }
  if (upstreamMode === "delay") {
    setTimeout(() => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id: "late", choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    }, 1500);
    return;
  }
  res.writeHead(200, { "Content-Type": "application/json", "x-magpie-rid": "rid_test_ok" });
  res.end(JSON.stringify({ id: "test", choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
});

let upstreamPort = 0;
let app: ReturnType<typeof createApp> | undefined;
check("E01 代理在后端停止时返回 503 + BACKEND_UNAVAILABLE", async () => {
  const viteModule = await import(pathToFileURL(requireWeb.resolve("vite")).href);
  const { backendUnavailableProxy } = await import(pathToFileURL(path.join(repo, "apps/web/vite-proxy-error.ts")).href);
  const targetServer = http.createServer();
  const targetPort = await listen(targetServer);
  await close(targetServer);
  const vite = await viteModule.createServer({
    configFile: false,
    root: path.join(repo, "apps/web"),
    logLevel: "silent",
    server: { host: "127.0.0.1", port: 0 },
    plugins: [backendUnavailableProxy(`http://127.0.0.1:${targetPort}`)],
  });
  try {
    await vite.listen();
    const address = vite.httpServer?.address();
    assert.ok(address && typeof address === "object");
    const res = await fetch(`http://127.0.0.1:${address.port}/api/settings/test-connection`, { method: "POST" });
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.code, "BACKEND_UNAVAILABLE");
    assert.equal(body.stage, "local_backend");
    assert.match(body.message, /未启动/);
  } finally {
    await vite.close();
  }
});

check("E02 前端空 500 / 网络异常不会误报成模型故障", () => {
  const empty500 = parseApiErrorBody(500, "");
  assert.equal(empty500.code, "BACKEND_UNAVAILABLE");
  assert.equal(isBackendUnavailable(empty500), true);
  assert.equal(isBackendUnavailable(new TypeError("Failed to fetch")), false);
  const auth = parseApiErrorBody(500, JSON.stringify({ code: "UPSTREAM_AUTH_ERROR", message: "密钥无效" }));
  assert.equal(auth.code, "UPSTREAM_AUTH_ERROR");
  assert.equal(isBackendUnavailable(auth), false);
  assert.ok(new ApiRequestError({ code: "MODEL_CONFIG_ERROR" }) instanceof Error);
});

check("E02c 浏览器 fetch 失败归为前端不可达，不再误报后端未启动", () => {
  const fetchErr = new TypeError("Failed to fetch");
  const desc = describeRequestFailure(fetchErr);
  assert.match(desc, /前端服务|本地网络/);
  assert.doesNotMatch(desc, /后端服务（8787）未启动/);
  // api.ts 的 request() 捕获 fetch 异常后抛出的错误码
  const fe = new ApiRequestError({ code: "FRONTEND_UNAVAILABLE" });
  assert.equal(isFrontendUnavailable(fe), true);
  assert.equal(isBackendUnavailable(fe), false);
  // 真正的后端不可达（代理 503）仍归 BACKEND_UNAVAILABLE
  const be = parseApiErrorBody(503, "");
  assert.equal(isBackendUnavailable(be), true);
  assert.equal(isFrontendUnavailable(be), false);
  // 源码断言：api.ts 的 request() 不再把 fetch 异常标成 BACKEND_UNAVAILABLE
  const apiSrc = fs.readFileSync(path.resolve(repo, "apps/web/src/lib/api.ts"), "utf8");
  const reqCatch = apiSrc.slice(apiSrc.indexOf("async function request"), apiSrc.indexOf("async function request") + 400);
  assert.match(reqCatch, /FRONTEND_UNAVAILABLE/);
  assert.doesNotMatch(reqCatch, /catch[\s\S]*code:\s*["']BACKEND_UNAVAILABLE["']/);
});

check("E02b 模型测试结果按阶段分类，配置失败不归为上游故障", () => {
  assert.equal(modelTestFailureCode({ stage: "configuration" }), "MODEL_CONFIG_ERROR");
  assert.equal(modelTestFailureCode({ stage: "timeout" }), "UPSTREAM_TIMEOUT");
  assert.equal(modelTestFailureCode({ stage: "upstream", upstreamStatus: 401 }), "UPSTREAM_AUTH_ERROR");
  assert.equal(modelTestFailureCode({ stage: "upstream", upstreamStatus: 404 }), "UPSTREAM_NOT_FOUND");
  assert.equal(modelTestFailureCode({ stage: "upstream", upstreamStatus: 0 }), "UPSTREAM_NETWORK_ERROR");
});

check("E03 后端配置缺失返回 configuration，不调用上游", async () => {
  const empty = runMigrations(path.join(root, "empty.db"));
  const emptyApp = createApp(empty.db, { sqlite: empty.sqlite, repoRoot: repo, dataDir: path.join(root, "empty-data") });
  const before = upstreamCalls;
  const res = await emptyApp.request("http://local/api/settings/test-connection", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
  });
  assert.equal(res.status, 200);
  const body = await res.json() as any;
  assert.equal(body.ok, false);
  assert.equal(body.stage, "configuration");
  assert.equal(upstreamCalls, before);
  empty.sqlite.close();
});

check("E04 默认模型成功只调用一次并带模型与阶段", async () => {
  upstreamMode = "success";
  const res = await app!.request("http://local/api/settings/test-connection", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
  });
  assert.equal(res.status, 200);
  const body = await res.json() as any;
  assert.equal(body.ok, true);
  assert.equal(body.model, "test/model");
  assert.equal(body.stage, "upstream");
  assert.equal(body.upstreamStatus, 200);
  assert.equal(body.retryCount, 0);
});

check("E05 上游 401 保留状态、阶段与 providerRid，且不重试", async () => {
  upstreamMode = "unauthorized";
  const before = upstreamCalls;
  const res = await app!.request("http://local/api/settings/test-connection", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
  });
  const body = await res.json() as any;
  assert.equal(body.ok, false);
  assert.equal(body.stage, "upstream");
  assert.equal(body.upstreamStatus, 401);
  assert.equal(body.providerRid, "rid_test_401");
  assert.equal(body.retryCount, 0);
  assert.equal(upstreamCalls - before, 1);
});

check("E06 超时返回 timeout，不与后端不可达混淆", async () => {
  upstreamMode = "delay";
  const routes = { writing: { primary: "test/model", fallback: null, timeoutMs: 300 } };
  migrated.sqlite.prepare("INSERT INTO settings (key,value) VALUES ('gateway.routes',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .run(JSON.stringify(routes));
  const before = upstreamCalls;
  const res = await app!.request("http://local/api/settings/test-connection", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
  });
  const body = await res.json() as any;
  assert.equal(body.ok, false);
  assert.equal(body.stage, "timeout", JSON.stringify(body));
  assert.equal(body.retryCount, 0, JSON.stringify(body));
  assert.equal(body.retryCount, 0);
  assert.equal(upstreamCalls - before, 1);
});

queue = queue.finally(async () => {
  if (app) app = undefined;
  migrated.sqlite.close();
  await close(upstream);
});

(async () => {
  upstreamPort = await listen(upstream);
  migrated.sqlite.prepare("INSERT INTO model_gateways (id,name,base_url,api_key,protocol,request_protocol,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)")
    .run("gw_test", "测试网关", `http://127.0.0.1:${upstreamPort}/v1`, "test-key", "openai", "chat_completions", new Date().toISOString(), new Date().toISOString());
  migrated.sqlite.prepare("INSERT INTO catalog_models (key,gateway_id,model_id,provider,display_name,category,modalities,reasoning_levels,supports_image_input,supports_tools,discovered,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run("gw_test:test/model", "gw_test", "test/model", "test", "测试模型", "text", "[\"text\"]", "[]", 0, 0, 1, new Date().toISOString(), new Date().toISOString());
  migrated.sqlite.prepare("INSERT INTO model_category_defaults (category,gateway_id,model_key,created_at,updated_at) VALUES (?,?,?,?,?)")
    .run("text", "gw_test", "gw_test:test/model", new Date().toISOString(), new Date().toISOString());
  app = createApp(migrated.db, { sqlite: migrated.sqlite, repoRoot: repo, dataDir: path.join(root, "data") });
  await queue;
  const failed = checks.filter((item) => !item.ok);
  console.log(JSON.stringify({ checks, passed: checks.length - failed.length, total: checks.length }, null, 2));
  if (failed.length) process.exitCode = 1;
})().catch(async (error) => {
  console.error(error);
  migrated.sqlite.close();
  upstream.closeAllConnections();
  await close(upstream).catch(() => undefined);
  process.exitCode = 1;
});
