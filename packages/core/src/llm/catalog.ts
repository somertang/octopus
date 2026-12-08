import {
  catalogModels,
  modelCategoryDefaults,
  modelGateways,
  type Db,
} from "@ws/db";
import { and, eq, inArray } from "drizzle-orm";
import { decryptSecret, encryptSecret } from "../secrets.js";
import {
  MODEL_CATEGORY_ORDER,
  type CategoryDefaults,
  type CatalogModel,
  type GatewayModelInfo,
  type GatewayProtocol,
  type GatewayRequestProtocol,
  type ModelCatalog,
  type ModelCategory,
  type ModelGateway,
  type UpsertGatewayInput,
  toCatalogModels,
} from "@ws/shared";

/* ------------------------------------------------------------------ */
/* 读取                                                               */
/* ------------------------------------------------------------------ */

function parseJsonArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.map((x) => String(x)) : [];
  } catch {
    return [];
  }
}

/** 读完整目录（网关 + 模型 + 每类默认）。apiKey 只在服务端保留，不进返回值。 */
export function readModelCatalog(db: Db): ModelCatalog {
  const gwRows = db.select().from(modelGateways).all();
  const modelRows = db.select().from(catalogModels).all();
  const defRows = db.select().from(modelCategoryDefaults).all();

  const gateways: ModelGateway[] = gwRows.map((g) => ({
    id: g.id,
    name: g.name,
    baseUrl: g.baseUrl,
    hasApiKey: Boolean(g.apiKey?.trim()),
    protocol: g.protocol as GatewayProtocol,
    requestProtocol: g.requestProtocol as GatewayRequestProtocol,
    note: g.note ?? null,
    createdAt: g.createdAt,
    updatedAt: g.updatedAt,
  }));

  const models: CatalogModel[] = modelRows.map((m) => ({
    key: m.key,
    gatewayId: m.gatewayId,
    modelId: m.modelId,
    provider: m.provider,
    displayName: m.displayName ?? undefined,
    category: m.category as ModelCategory,
    modalities: parseJsonArray(m.modalities),
    reasoningLevels: parseJsonArray(m.reasoningLevels),
    supportsImageInput: m.supportsImageInput,
    supportsTools: m.supportsTools,
    discovered: m.discovered,
  }));

  const defaults = {} as ModelCatalog["defaults"];
  for (const cat of MODEL_CATEGORY_ORDER) {
    const row = defRows.find((d) => d.category === cat);
    const def: CategoryDefaults = {
      gatewayId: row?.gatewayId ?? null,
      modelKey: row?.modelKey ?? null,
    };
    defaults[cat] = def;
  }

  return { gateways, models, defaults };
}

/** 读目录，同时把每个网关的密钥带出来（仅服务端内部用）。 */
export function readModelCatalogWithSecrets(db: Db): ModelCatalog & {
  gatewaySecrets: Record<string, string>;
} {
  const base = readModelCatalog(db);
  const gwRows = db.select().from(modelGateways).all();
  const gatewaySecrets: Record<string, string> = {};
  for (const g of gwRows) gatewaySecrets[g.id] = decodeGatewaySecret(g.apiKey ?? "");
  return { ...base, gatewaySecrets };
}

/* ------------------------------------------------------------------ */
/* 写入                                                               */
/* ------------------------------------------------------------------ */

/** 兼容历史明文；新格式为 AES-256-GCM 密文。 */
export function decodeGatewaySecret(value: string): string {
  if (!value) return "";
  return value.startsWith("v1:") ? decryptSecret(value) : value;
}

function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/** 新建或更新一个网关。apiKey 传空串表示「不改动已有密钥」。 */
export function upsertGateway(db: Db, input: UpsertGatewayInput): ModelGateway {
  const id = input.id ?? newId("gw");
  const existing = db.select().from(modelGateways).where(eq(modelGateways.id, id)).get();
  const now = new Date().toISOString();

  if (existing) {
    db.update(modelGateways)
      .set({
        name: input.name,
        baseUrl: input.baseUrl,
        // 空串 = 不改动；显式传 null 才清空；非空密钥加密落库。
        ...(input.apiKey === null
          ? { apiKey: "" }
          : input.apiKey
            ? { apiKey: encryptSecret(input.apiKey) }
            : {}),
        protocol: input.protocol ?? (existing.protocol as GatewayProtocol),
        requestProtocol:
          input.requestProtocol ??
          (existing.requestProtocol as GatewayRequestProtocol),
        note: input.note ?? null,
        updatedAt: now,
      })
      .where(eq(modelGateways.id, id))
      .run();
  } else {
    db.insert(modelGateways)
      .values({
        id,
        name: input.name,
        baseUrl: input.baseUrl,
        apiKey: input.apiKey ? encryptSecret(input.apiKey) : "",
        protocol: input.protocol ?? "openai",
        requestProtocol: input.requestProtocol ?? "chat_completions",
        note: input.note ?? null,
      })
      .run();
  }
  const g = db.select().from(modelGateways).where(eq(modelGateways.id, id)).get();
  if (!g) throw new Error("网关保存失败");
  return {
    id: g.id,
    name: g.name,
    baseUrl: g.baseUrl,
    hasApiKey: Boolean(g.apiKey?.trim()),
    protocol: g.protocol as GatewayProtocol,
    requestProtocol: g.requestProtocol as GatewayRequestProtocol,
    note: g.note ?? null,
    createdAt: g.createdAt,
    updatedAt: g.updatedAt,
  };
}

/** 删除网关，连同它下面的模型与相关默认设置。 */
export function deleteGateway(db: Db, gatewayId: string): void {
  db.delete(catalogModels).where(eq(catalogModels.gatewayId, gatewayId)).run();
  db.delete(modelCategoryDefaults).where(eq(modelCategoryDefaults.gatewayId, gatewayId)).run();
  db.delete(modelGateways).where(eq(modelGateways.id, gatewayId)).run();
}

/**
 * 用网关 /models 的结果覆盖该网关下的模型目录。
 * 只替换「自动发现」的模型；手工添加的模型保留。
 */
export function syncGatewayModels(
  db: Db,
  gatewayId: string,
  infos: GatewayModelInfo[],
  opts: { category?: ModelCategory | null } = {},
): { added: number; total: number } {
  const discovered = toCatalogModels(gatewayId, infos, opts.category ?? null);
  const manual = db
    .select()
    .from(catalogModels)
    .where(and(eq(catalogModels.gatewayId, gatewayId), eq(catalogModels.discovered, false)))
    .all();

  // 删掉该网关下自动发现的旧模型，再按新列表写入
  const old = db
    .select()
    .from(catalogModels)
    .where(and(eq(catalogModels.gatewayId, gatewayId), eq(catalogModels.discovered, true)))
    .all();
  if (old.length) {
    db.delete(catalogModels)
      .where(
        inArray(
          catalogModels.key,
          old.map((m) => m.key),
        ),
      )
      .run();
  }

  const now = new Date().toISOString();
  // 手工添加过的模型不再作为「自动发现」重复插入（key 相同会主键冲突）
  const manualKeys = new Set(manual.map((m) => m.key));
  const toInsert = discovered.filter((m) => !manualKeys.has(m.key));
  if (toInsert.length) {
    db.insert(catalogModels)
      .values(
        toInsert.map((m) => ({
          key: m.key,
          gatewayId: m.gatewayId,
          modelId: m.modelId,
          provider: m.provider,
          displayName: m.displayName ?? null,
          category: m.category,
          modalities: JSON.stringify(m.modalities),
          reasoningLevels: JSON.stringify(m.reasoningLevels),
          supportsImageInput: m.supportsImageInput,
          supportsTools: m.supportsTools,
          discovered: true,
          createdAt: now,
          updatedAt: now,
        })),
      )
      .run();
  }

  // 手工模型保留，但补上网关这次返回的元数据
  // （种子迁移过来的模型 initially 是空壳，拉取一次后才有模态与思考档位）
  for (const m of manual) {
    const fresh = discovered.find((d) => d.key === m.key);
    db.update(catalogModels)
      .set({
        ...(fresh
          ? {
              displayName: fresh.displayName ?? null,
              modalities: JSON.stringify(fresh.modalities),
              reasoningLevels: JSON.stringify(fresh.reasoningLevels),
              supportsImageInput: fresh.supportsImageInput,
              supportsTools: fresh.supportsTools,
            }
          : {}),
        updatedAt: now,
      })
      .where(eq(catalogModels.key, m.key))
      .run();
  }

  return { added: discovered.length, total: discovered.length + manual.length };
}

/** 手工添加一个模型（不在网关 /models 列表里的，例如 TTS 这类隐藏模型）。 */
export function addCatalogModel(
  db: Db,
  input: {
    gatewayId: string;
    modelId: string;
    category: ModelCategory;
    displayName?: string;
    /** 是否支持图片输入（视觉核字依赖它；不传则按 false） */
    supportsImageInput?: boolean;
    /** 是否支持工具调用 */
    supportsTools?: boolean;
  },
): CatalogModel {
  const key = `${input.gatewayId}:${input.modelId}`;
  const provider = input.modelId.includes("/")
    ? input.modelId.slice(0, input.modelId.indexOf("/"))
    : input.modelId;
  const now = new Date().toISOString();
  const existing = db.select().from(catalogModels).where(eq(catalogModels.key, key)).get();
  if (existing) {
    // 手工添加的模型标记为 discovered=false，
    // 这样后续「同步网关模型」不会把它当成自动发现的条目删掉
    db.update(catalogModels)
      .set({
        category: input.category,
        discovered: false,
        ...(input.supportsImageInput !== undefined
          ? { supportsImageInput: input.supportsImageInput }
          : {}),
        ...(input.supportsTools !== undefined ? { supportsTools: input.supportsTools } : {}),
        updatedAt: now,
      })
      .where(eq(catalogModels.key, key))
      .run();
  } else {
    db.insert(catalogModels)
      .values({
        key,
        gatewayId: input.gatewayId,
        modelId: input.modelId,
        provider,
        displayName: input.displayName ?? null,
        category: input.category,
        modalities: "[]",
        reasoningLevels: "[]",
        supportsImageInput: input.supportsImageInput ?? false,
        supportsTools: input.supportsTools ?? false,
        discovered: false,
        createdAt: now,
        updatedAt: now,
      })
      .run();
  }
  const m = db.select().from(catalogModels).where(eq(catalogModels.key, key)).get();
  if (!m) throw new Error("模型保存失败");
  return {
    key: m.key,
    gatewayId: m.gatewayId,
    modelId: m.modelId,
    provider: m.provider,
    displayName: m.displayName ?? undefined,
    category: m.category as ModelCategory,
    modalities: parseJsonArray(m.modalities),
    reasoningLevels: parseJsonArray(m.reasoningLevels),
    supportsImageInput: m.supportsImageInput,
    supportsTools: m.supportsTools,
    discovered: m.discovered,
  };
}

/** 删除一个模型条目。 */
export function deleteCatalogModel(db: Db, key: string): void {
  db.delete(catalogModels).where(eq(catalogModels.key, key)).run();
  // 默认设置里引用了这个模型就清掉，避免指向不存在的模型
  for (const cat of MODEL_CATEGORY_ORDER) {
    const row = db
      .select()
      .from(modelCategoryDefaults)
      .where(eq(modelCategoryDefaults.category, cat))
      .get();
    if (row?.modelKey === key) {
      db.update(modelCategoryDefaults)
        .set({ modelKey: null, updatedAt: new Date().toISOString() })
        .where(eq(modelCategoryDefaults.category, cat))
        .run();
    }
  }
}

/** 设置某个大类的默认网关 + 默认模型。 */
export function setCategoryDefaults(
  db: Db,
  category: ModelCategory,
  patch: { gatewayId?: string | null; modelKey?: string | null },
): void {
  const now = new Date().toISOString();
  const existing = db
    .select()
    .from(modelCategoryDefaults)
    .where(eq(modelCategoryDefaults.category, category))
    .get();
  if (existing) {
    db.update(modelCategoryDefaults)
      .set({
        ...(patch.gatewayId !== undefined ? { gatewayId: patch.gatewayId } : {}),
        ...(patch.modelKey !== undefined ? { modelKey: patch.modelKey } : {}),
        updatedAt: now,
      })
      .where(eq(modelCategoryDefaults.category, category))
      .run();
  } else {
    db.insert(modelCategoryDefaults)
      .values({
        category,
        gatewayId: patch.gatewayId ?? null,
        modelKey: patch.modelKey ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .run();
  }
}

/** 首次使用时把现有的单网关配置灌进目录（迁移兼容）。 */
export function ensureSeedCatalog(
  db: Db,
  opts: { baseUrl: string; apiKey: string; legacyModels: string[] },
): void {
  const count = db.select().from(modelGateways).all().length;
  if (count > 0) return;

  const now = new Date().toISOString();
  const gwId = "gw_default";
  db.insert(modelGateways)
    .values({
      id: gwId,
      name: "默认网关",
      baseUrl: opts.baseUrl,
      apiKey: opts.apiKey,
      protocol: "openai",
      requestProtocol: "chat_completions",
      note: "由旧的单网关配置迁移而来",
      createdAt: now,
      updatedAt: now,
    })
    .run();

  // 旧的四个任务路由各有一个主模型，按其输出模态归类
  const legacyCategory: Record<string, ModelCategory> = {
    "workbuddy/deepseek-v4.1-flash": "text",
    "cursor/gemini-3.5-flash": "text",
    "ai-studio/gemini-nano-banana-2.1": "image",
    "minimax-code-global/MiniMax-Image": "image",
  };
  for (const modelId of opts.legacyModels) {
    const category = legacyCategory[modelId] ?? "text";
    const key = `${gwId}:${modelId}`;
    if (db.select().from(catalogModels).where(eq(catalogModels.key, key)).get()) continue;
    db.insert(catalogModels)
      .values({
        key,
        gatewayId: gwId,
        modelId,
        provider: modelId.includes("/") ? modelId.slice(0, modelId.indexOf("/")) : modelId,
        displayName: modelId.includes("/") ? modelId.slice(modelId.indexOf("/") + 1) : modelId,
        category,
        modalities: "[]",
        reasoningLevels: "[]",
        supportsImageInput: false,
        supportsTools: false,
        discovered: false,
        createdAt: now,
        updatedAt: now,
      })
      .run();
  }
}
