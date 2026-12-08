import { describe, expect, it } from "vitest";
import type { Db } from "@ws/db";
import { runMigrations } from "@ws/db";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  addCatalogModel,
  deleteCatalogModel,
  deleteGateway,
  ensureSeedCatalog,
  readModelCatalog,
  readModelCatalogWithSecrets,
  setCategoryDefaults,
  syncGatewayModels,
  upsertGateway,
} from "../src/llm/catalog.js";
import {
  categoryOfGatewayModel,
  providerOfModelId,
  reasoningLevelsOf,
  resolveModel,
  toCatalogModels,
  type GatewayModelInfo,
} from "@ws/shared";

function makeDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-model-catalog-"));
  const { db, sqlite } = runMigrations(path.join(dir, "app.db"));
  return { db, sqlite, dir };
}

const SAMPLE_INFOS: GatewayModelInfo[] = [
  {
    id: "workbuddy/deepseek-v4.1-flash",
    display_name: "DeepSeek V4.1 Flash",
    modalities: { input: ["text"], output: ["text"] },
    reasoning: true,
    supported_reasoning_levels: [{ effort: "low" }, { effort: "medium" }, { effort: "high" }],
    supported_parameters: ["tools"],
  },
  {
    id: "ai-studio/gemini-nano-banana-2.1",
    display_name: "Nano Banana 2.1",
    modalities: { input: ["text", "image"], output: ["image"] },
    supported_parameters: [],
  },
  {
    id: "minimax-code-global/MiniMax-Hailuo-2.3",
    modalities: { input: ["text", "image"], output: ["video"] },
  },
  {
    id: "ai-studio/gemini-3.8-flash-tts",
    modalities: { input: ["text"], output: ["audio"] },
  },
];

describe("模型目录：供应商标签与分类", () => {
  it("从模型 ID 前缀解析供应商标签", () => {
    expect(providerOfModelId("workbuddy/deepseek-v4.1-flash")).toBe("workbuddy");
    expect(providerOfModelId("cursor/claude-sonnet-4-5@200k")).toBe("cursor");
    // 没有斜杠时整段当标签
    expect(providerOfModelId("plain-model")).toBe("plain-model");
  });

  it("按输出模态把模型归到大类", () => {
    expect(categoryOfGatewayModel(SAMPLE_INFOS[0]!)).toBe("text");
    expect(categoryOfGatewayModel(SAMPLE_INFOS[1]!)).toBe("image");
    expect(categoryOfGatewayModel(SAMPLE_INFOS[2]!)).toBe("video");
    expect(categoryOfGatewayModel(SAMPLE_INFOS[3]!)).toBe("speech");
  });

  it("没有 modalities 元信息时按模型名兜底", () => {
    expect(categoryOfGatewayModel({ id: "x/whatever-tts" })).toBe("speech");
    expect(categoryOfGatewayModel({ id: "x/whatever-image" })).toBe("image");
    expect(categoryOfGatewayModel({ id: "x/whatever" })).toBe("text");
  });

  it("读取思考档位", () => {
    expect(reasoningLevelsOf(SAMPLE_INFOS[0]!)).toEqual(["low", "medium", "high"]);
    // 只声明 reasoning:true 没给档位时给一组常用值
    expect(reasoningLevelsOf({ id: "a/b", reasoning: true })).toEqual(["low", "medium", "high"]);
    expect(reasoningLevelsOf({ id: "a/b" })).toEqual([]);
  });

  it("转换时带上图片输入与工具能力", () => {
    const models = toCatalogModels("gw1", SAMPLE_INFOS, null);
    const text = models.find((m) => m.modelId === "workbuddy/deepseek-v4.1-flash")!;
    expect(text.supportsTools).toBe(true);
    expect(text.supportsImageInput).toBe(false);
    const img = models.find((m) => m.modelId === "ai-studio/gemini-nano-banana-2.1")!;
    expect(img.supportsImageInput).toBe(true);
    expect(img.category).toBe("image");
    expect(img.key).toBe("gw1:ai-studio/gemini-nano-banana-2.1");
  });
});

describe("模型目录：增删改查", () => {
  it("新建网关后目录能读到它（密钥不回传）", () => {
    const { db } = makeDb();
    const gw = upsertGateway(db, {
      name: "magpie",
      baseUrl: "http://127.0.0.1:3425/v1",
      apiKey: "sk-secret-value",
    });
    expect(gw.hasApiKey).toBe(true);
    expect(gw.apiKey).toBeUndefined();

    const catalog = readModelCatalog(db);
    expect(catalog.gateways).toHaveLength(1);
    expect(catalog.gateways[0]!.hasApiKey).toBe(true);
    // 普通读取不带密钥
    expect((catalog.gateways[0] as { apiKey?: string }).apiKey).toBeUndefined();

    // 服务端内部读能拿到密钥
    const withSecrets = readModelCatalogWithSecrets(db);
    expect(withSecrets.gatewaySecrets[gw.id]).toBe("sk-secret-value");
  });

  it("更新网关时传空密钥表示不改密钥", () => {
    const { db } = makeDb();
    const gw = upsertGateway(db, { name: "a", baseUrl: "http://x/v1", apiKey: "k1" });
    upsertGateway(db, { id: gw.id, name: "b", baseUrl: "http://y/v1" });
    const withSecrets = readModelCatalogWithSecrets(db);
    expect(withSecrets.gatewaySecrets[gw.id]).toBe("k1");
    expect(withSecrets.gateways[0]!.name).toBe("b");
    expect(withSecrets.gateways[0]!.baseUrl).toBe("http://y/v1");
  });

  it("同步网关模型会按大类归类并记录思考档位", () => {
    const { db } = makeDb();
    const gw = upsertGateway(db, { name: "gw", baseUrl: "http://x/v1", apiKey: "k" });
    const res = syncGatewayModels(db, gw.id, SAMPLE_INFOS);
    expect(res.added).toBe(4);

    const catalog = readModelCatalog(db);
    const byCat = (c: string) => catalog.models.filter((m) => m.category === c);
    expect(byCat("text")).toHaveLength(1);
    expect(byCat("image")).toHaveLength(1);
    expect(byCat("video")).toHaveLength(1);
    expect(byCat("speech")).toHaveLength(1);
    expect(byCat("text")[0]!.reasoningLevels).toEqual(["low", "medium", "high"]);
    expect(byCat("text")[0]!.provider).toBe("workbuddy");
  });

  it("重复同步不会留下旧模型（只替换自动发现的）", () => {
    const { db } = makeDb();
    const gw = upsertGateway(db, { name: "gw", baseUrl: "http://x/v1" });
    syncGatewayModels(db, gw.id, SAMPLE_INFOS);
    syncGatewayModels(db, gw.id, SAMPLE_INFOS.slice(0, 2));
    const catalog = readModelCatalog(db);
    expect(catalog.models).toHaveLength(2);
  });

  it("手工添加的模型在同步后仍保留", () => {
    const { db } = makeDb();
    const gw = upsertGateway(db, { name: "gw", baseUrl: "http://x/v1" });
    syncGatewayModels(db, gw.id, SAMPLE_INFOS);
    // 这个模型不在网关 /models 列表里（网关实测：TTS 模型存在但列表里没有）
    addCatalogModel(db, {
      gatewayId: gw.id,
      modelId: "ai-studio/gemini-3.8-flash-tts",
      category: "speech",
    });
    syncGatewayModels(db, gw.id, SAMPLE_INFOS);
    const catalog = readModelCatalog(db);
    const manual = catalog.models.find(
      (m) => m.modelId === "ai-studio/gemini-3.8-flash-tts",
    );
    expect(manual).toBeDefined();
    expect(manual!.discovered).toBe(false);
    expect(manual!.category).toBe("speech");
  });

  it("删除网关会连带清掉它的模型和默认设置", () => {
    const { db } = makeDb();
    const gw = upsertGateway(db, { name: "gw", baseUrl: "http://x/v1" });
    syncGatewayModels(db, gw.id, SAMPLE_INFOS);
    setCategoryDefaults(db, "text", { gatewayId: gw.id, modelKey: null });
    deleteGateway(db, gw.id);
    const catalog = readModelCatalog(db);
    expect(catalog.gateways).toHaveLength(0);
    expect(catalog.models).toHaveLength(0);
    expect(catalog.defaults.text.gatewayId).toBeNull();
  });

  it("删除模型会清掉指向它的默认设置", () => {
    const { db } = makeDb();
    const gw = upsertGateway(db, { name: "gw", baseUrl: "http://x/v1" });
    syncGatewayModels(db, gw.id, SAMPLE_INFOS);
    const key = "gw:workbuddy/deepseek-v4.1-flash";
    setCategoryDefaults(db, "text", { gatewayId: gw.id, modelKey: key });
    deleteCatalogModel(db, key);
    const catalog = readModelCatalog(db);
    expect(catalog.defaults.text.modelKey).toBeNull();
  });

  it("旧的单网关配置能一次性灌进目录（迁移兼容）", () => {
    const { db } = makeDb();
    ensureSeedCatalog(db, {
      baseUrl: "http://127.0.0.1:3425/v1",
      apiKey: "env-key",
      legacyModels: [
        "workbuddy/deepseek-v4.1-flash",
        "ai-studio/gemini-nano-banana-2.1",
      ],
    });
    const catalog = readModelCatalog(db);
    expect(catalog.gateways).toHaveLength(1);
    expect(catalog.models).toHaveLength(2);
    expect(catalog.models.find((m) => m.category === "image")).toBeDefined();

    // 再调用不会重复灌
    ensureSeedCatalog(db, {
      baseUrl: "http://other/v1",
      apiKey: "k",
      legacyModels: ["x/y"],
    });
    expect(readModelCatalog(db).gateways).toHaveLength(1);
  });
});

describe("模型目录：默认模型解析", () => {
  function seedTwoGateways(db: Db) {
    const gw1 = upsertGateway(db, {
      name: "gw1",
      baseUrl: "http://a/v1",
      apiKey: "k1",
    });
    const gw2 = upsertGateway(db, {
      name: "gw2",
      baseUrl: "http://b/v1",
      apiKey: "k2",
    });
    syncGatewayModels(db, gw1.id, [
      { id: "workbuddy/a", modalities: { output: ["text"] } },
      { id: "workbuddy/b", modalities: { output: ["text"] } },
    ]);
    syncGatewayModels(db, gw2.id, [
      { id: "cursor/c", modalities: { output: ["text"] } },
      { id: "ai-studio/img", modalities: { output: ["image"] } },
    ]);
    return { gw1, gw2 };
  }

  it("优先用类默认模型", () => {
    const { db } = makeDb();
    const { gw1 } = seedTwoGateways(db);
    setCategoryDefaults(db, "text", {
      gatewayId: gw1.id,
      modelKey: `${gw1.id}:workbuddy/b`,
    });
    const catalog = readModelCatalog(db);
    const r = resolveModel(catalog, "text");
    expect(r?.modelId).toBe("workbuddy/b");
    expect(r?.gatewayId).toBe(gw1.id);
    expect(r?.usedDefault).toBe(true);
  });

  it("显式指定模型覆盖默认", () => {
    const { db } = makeDb();
    const { gw1 } = seedTwoGateways(db);
    setCategoryDefaults(db, "text", {
      gatewayId: gw1.id,
      modelKey: `${gw1.id}:workbuddy/b`,
    });
    const catalog = readModelCatalog(db);
    const r = resolveModel(catalog, "text", { modelKey: `${gw1.id}:workbuddy/a` });
    expect(r?.modelId).toBe("workbuddy/a");
    expect(r?.usedDefault).toBe(false);
  });

  it("只配默认网关时取该网关下该类的第一个模型", () => {
    const { db } = makeDb();
    const { gw2 } = seedTwoGateways(db);
    setCategoryDefaults(db, "text", { gatewayId: gw2.id, modelKey: null });
    const catalog = readModelCatalog(db);
    const r = resolveModel(catalog, "text");
    expect(r?.modelId).toBe("cursor/c");
    expect(r?.gatewayId).toBe(gw2.id);
  });

  it("没有默认设置时回落到旧路由的模型", () => {
    const { db } = makeDb();
    seedTwoGateways(db);
    const catalog = readModelCatalog(db);
    const r = resolveModel(catalog, "text", {
      legacyFallbackModelId: "workbuddy/legacy",
    });
    expect(r?.modelId).toBe("workbuddy/legacy");
    expect(r?.usedDefault).toBe(true);
  });

  it("不同大类各自解析（图像类不会拿到文本模型）", () => {
    const { db } = makeDb();
    seedTwoGateways(db);
    const catalog = readModelCatalog(db);
    const img = resolveModel(catalog, "image");
    expect(img?.modelId).toBe("ai-studio/img");
    expect(resolveModel(catalog, "speech")).toBeNull();
  });

  it("多网关存在同名模型时，按 modelKey 精确路由到对应网关", () => {
    const { db } = makeDb();
    const gw1 = upsertGateway(db, { name: "gw1", baseUrl: "http://a/v1", apiKey: "k1" });
    const gw2 = upsertGateway(db, { name: "gw2", baseUrl: "http://b/v1", apiKey: "k2" });
    syncGatewayModels(db, gw1.id, [{ id: "shared/model", modalities: { output: ["text"] } }]);
    syncGatewayModels(db, gw2.id, [{ id: "shared/model", modalities: { output: ["text"] } }]);
    const catalog = readModelCatalog(db);
    const r = resolveModel(catalog, "text", { modelKey: `${gw2.id}:shared/model` });
    expect(r?.gatewayId).toBe(gw2.id);
    expect(r?.baseUrl).toBe("http://b/v1");
  });
});
