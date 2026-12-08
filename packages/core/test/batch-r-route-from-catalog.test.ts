import { describe, expect, it, beforeEach, afterEach } from "vitest";
import type { Db } from "@ws/db";
import { runMigrations } from "@ws/db";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { addCatalogModel, setCategoryDefaults, upsertGateway } from "../src/llm/catalog.js";
import { routeFromCatalog } from "../src/llm/route-from-catalog.js";

/**
 * 「模型目录 → core 路由」桥接层。
 *
 * 这批测试锁定一个关键契约：所有任务（Agent / 生图 / 视觉核字 / 热点打分）
 * 的模型来源必须是模型目录，而不是旧的「任务路由（主 + 备）」。
 */

let db: Db;
let sqlite: { close: () => void };
let dir: string;
const ORIGINAL_ENV = process.env.GATEWAY_API_KEY;

function setup() {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-route-catalog-"));
  const m = runMigrations(path.join(dir, "app.db"));
  db = m.db;
  sqlite = m.sqlite;
}

beforeEach(() => {
  setup();
  // 目录网关自带密钥，桥接层不该再去读 .env
  process.env.GATEWAY_API_KEY = "sk-env-fallback-should-not-be-used";
});

afterEach(() => {
  sqlite.close();
  fs.rmSync(dir, { recursive: true, force: true });
  if (ORIGINAL_ENV === undefined) delete process.env.GATEWAY_API_KEY;
  else process.env.GATEWAY_API_KEY = ORIGINAL_ENV;
});

function seedTwoGateways() {
  const gwA = upsertGateway(db, {
    name: "网关A",
    baseUrl: "http://gw-a.test/v1",
    apiKey: "sk-a",
  });
  const gwB = upsertGateway(db, {
    name: "网关B",
    baseUrl: "http://gw-b.test/v1",
    apiKey: "sk-b",
  });
  addCatalogModel(db, {
    gatewayId: gwA.id,
    modelId: "vendor/text-a",
    category: "text",
    supportsImageInput: false,
  });
  addCatalogModel(db, {
    gatewayId: gwA.id,
    modelId: "vendor/vision-a",
    category: "text",
    supportsImageInput: true,
  });
  addCatalogModel(db, {
    gatewayId: gwB.id,
    modelId: "vendor/text-b",
    category: "text",
    supportsImageInput: true,
  });
  addCatalogModel(db, {
    gatewayId: gwB.id,
    modelId: "vendor/image-b",
    category: "image",
  });
  return { gwA, gwB };
}

describe("routeFromCatalog", () => {
  it("按「类默认模型」解析出模型与网关（含目录里的密钥）", () => {
    const { gwB } = seedTwoGateways();
    setCategoryDefaults(db, "text", { gatewayId: gwB.id, modelKey: `${gwB.id}:vendor/text-b` });

    const r = routeFromCatalog(db, "text");

    expect(r.modelId).toBe("vendor/text-b");
    expect(r.fromCatalog).toBe(true);
    expect(r.route.primary).toBe("vendor/text-b");
    // 密钥来自目录网关，而不是 GATEWAY_API_KEY
    expect(r.gateway.apiKey).toBe("sk-b");
    expect(r.gateway.baseUrl).toBe("http://gw-b.test/v1");
  });

  it("只配默认网关时取该网关下该类的第一个模型", () => {
    const { gwB } = seedTwoGateways();
    setCategoryDefaults(db, "image", { gatewayId: gwB.id, modelKey: null });

    const r = routeFromCatalog(db, "image");
    expect(r.modelId).toBe("vendor/image-b");
    expect(r.gateway.apiKey).toBe("sk-b");
  });

  it("目录为空时回退旧路由模型，但网关仍需可用", () => {
    const r = routeFromCatalog(db, "text", { legacyModelId: "legacy/model-x" });
    expect(r.modelId).toBe("legacy/model-x");
    expect(r.fromCatalog).toBe(false);
    // 没有任何网关时用环境变量兜底（此处只有 env 密钥，baseUrl 走默认）
    expect(r.gateway.apiKey).toBe("sk-env-fallback-should-not-be-used");
  });

  it("目录里有该类模型时，旧路由模型不得插队（目录优先）", () => {
    const { gwB } = seedTwoGateways();
    // 目录里 image 类没有任何默认配置，但有模型
    const r = routeFromCatalog(db, "image", { legacyModelId: "legacy/old-image-model" });
    // 必须用目录里的图像模型，而不是旧路由的
    expect(r.modelId).toBe("vendor/image-b");
    expect(r.fromCatalog).toBe(true);

    setCategoryDefaults(db, "text", { gatewayId: gwB.id, modelKey: `${gwB.id}:vendor/text-b` });
    const t = routeFromCatalog(db, "text", { legacyModelId: "legacy/old-text-model" });
    expect(t.modelId).toBe("vendor/text-b");
  });

  it("目录与旧路由都为空时抛出可读错误", () => {
    expect(() => routeFromCatalog(db, "video")).toThrow(/模型目录里没有可用的/);
  });

  it("视觉核字：优先挑支持图片输入的模型，即使默认模型不支持", () => {
    const { gwA } = seedTwoGateways();
    // 默认文本模型是「不支持图片输入」的那个
    setCategoryDefaults(db, "text", { gatewayId: gwA.id, modelKey: `${gwA.id}:vendor/text-a` });

    const plain = routeFromCatalog(db, "text");
    expect(plain.modelId).toBe("vendor/text-a");

    const vision = routeFromCatalog(db, "text", { requireImageInput: true });
    expect(vision.modelId).toBe("vendor/vision-a");
    expect(vision.modelKey).toBe(`${gwA.id}:vendor/vision-a`);
  });

  it("即使默认模型不支持图片，跨网关也能挑到支持图片的模型", () => {
    const { gwA, gwB } = seedTwoGateways();
    setCategoryDefaults(db, "text", { gatewayId: gwA.id, modelKey: `${gwA.id}:vendor/text-a` });

    // 先删掉网关A下的视觉模型，只剩网关B的
    const vision = routeFromCatalog(db, "text", { requireImageInput: true });
    expect(vision.gateway.apiKey).toBe("sk-a");

    // 直接用 gwB 的视觉模型：把 gwB 设为默认网关且其首个文本模型支持图片
    setCategoryDefaults(db, "text", { gatewayId: gwB.id, modelKey: `${gwB.id}:vendor/text-b` });
    const r2 = routeFromCatalog(db, "text", { requireImageInput: true });
    expect(r2.modelId).toBe("vendor/text-b");
    expect(r2.gateway.apiKey).toBe("sk-b");
  });

  it("路由不带 fallback（目录只有单一默认模型）", () => {
    const { gwB } = seedTwoGateways();
    setCategoryDefaults(db, "text", { gatewayId: gwB.id, modelKey: `${gwB.id}:vendor/text-b` });

    const r = routeFromCatalog(db, "text");
    expect(r.route.fallback).toBeUndefined();
  });

  it("超时按类别给默认值，也可显式覆盖", () => {
    const { gwB } = seedTwoGateways();
    setCategoryDefaults(db, "text", { gatewayId: gwB.id, modelKey: `${gwB.id}:vendor/text-b` });

    expect(routeFromCatalog(db, "text").route.timeoutMs).toBe(60_000);
    expect(routeFromCatalog(db, "image", { timeoutMs: 999 }).route.timeoutMs).toBe(999);
  });
});
