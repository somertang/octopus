import { z } from "zod";

/**
 * 模型配置目录（仿 NewMax 的模型设置：先分大类，每类下挂多个模型网关，
 * 每个网关下再挂多个模型，并为每类指定「默认网关 + 默认模型」）。
 *
 * 这里的「网关」= 一个 OpenAI 兼容端点（baseUrl + apiKey）；
 * 「供应商」= 从模型 ID 前缀解析出的 provider 标签（magpie / antigravity / cursor …）。
 * 两者并存：网关决定「往哪发」，供应商标签决定「这个模型来自谁」。
 */

/** 模型大类。文本生成下仍按用途（写作/视觉/质检）保留细粒度路由。 */
export const ModelCategorySchema = z.enum([
  "text",
  "image",
  "video",
  "speech",
  "transcription",
]);
export type ModelCategory = z.infer<typeof ModelCategorySchema>;

export const MODEL_CATEGORY_LABELS: Record<ModelCategory, string> = {
  text: "文本生成",
  image: "图像生成",
  video: "视频生成",
  speech: "语音生成",
  transcription: "语音识别",
};

/** 大类的定义顺序，用于界面展示。 */
export const MODEL_CATEGORY_ORDER: ModelCategory[] = [
  "text",
  "image",
  "video",
  "speech",
  "transcription",
];

/** 网关协议。实测本地网关同时提供 OpenAI 兼容与 Anthropic 原生两种协议。 */
export const GatewayProtocolSchema = z.enum(["openai", "anthropic"]);
export type GatewayProtocol = z.infer<typeof GatewayProtocolSchema>;

/** 请求协议（OpenAI 格式下的两种请求体约定）。 */
export const GatewayRequestProtocolSchema = z.enum(["chat_completions", "responses"]);
export type GatewayRequestProtocol = z.infer<typeof GatewayRequestProtocolSchema>;

/**
 * 模型网关：一个 OpenAI 兼容端点。
 * apiKey 只在服务端保存，不随 GET 接口返回（只回 hasApiKey）。
 */
export const ModelGatewaySchema = z.object({
  id: z.string().min(1),
  /** 供应商/网关名称，例如「magpie」「本地网关」 */
  name: z.string().trim().min(1).max(60),
  baseUrl: z.string().trim().min(1),
  /** 服务端保存的密钥；API 返回时为 undefined */
  apiKey: z.string().optional(),
  hasApiKey: z.boolean().default(false),
  protocol: GatewayProtocolSchema.default("openai"),
  requestProtocol: GatewayRequestProtocolSchema.default("chat_completions"),
  /** 备注，例如「本地聚合网关」 */
  note: z.string().max(200).nullable().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type ModelGateway = z.infer<typeof ModelGatewaySchema>;

/** 写入网关用的输入。apiKey 为空表示「不改动已有密钥」。 */
export const UpsertGatewayInputSchema = z.object({
  id: z.string().trim().min(1).optional(),
  name: z.string().trim().min(1).max(60),
  baseUrl: z.string().trim().min(1),
  apiKey: z.string().optional(),
  protocol: GatewayProtocolSchema.optional(),
  requestProtocol: GatewayRequestProtocolSchema.optional(),
  note: z.string().max(200).nullable().optional(),
});
export type UpsertGatewayInput = z.infer<typeof UpsertGatewayInputSchema>;

/** 网关下的一个模型。 */
export const CatalogModelSchema = z.object({
  /** 全局唯一：`<gatewayId>:<modelId>` */
  key: z.string().min(1),
  gatewayId: z.string().min(1),
  /** 模型 ID，例如 workbuddy/deepseek-v4.1-flash */
  modelId: z.string().trim().min(1),
  /** 从模型 ID 前缀解析出的供应商标签，例如 workbuddy */
  provider: z.string().trim().min(1),
  /** 显示名（网关 /models 返回的 display_name 时优先用） */
  displayName: z.string().optional(),
  /** 该模型适用的类别 */
  category: ModelCategorySchema,
  /** 输出模态（text / image / video / audio），来自网关 /models 的 modalities */
  modalities: z.array(z.string()).default([]),
  /** 支持的思考档位（none/low/medium/high/xhigh/max） */
  reasoningLevels: z.array(z.string()).default([]),
  /** 是否支持图片输入 */
  supportsImageInput: z.boolean().default(false),
  /** 是否支持工具调用 */
  supportsTools: z.boolean().default(false),
  /** 是否已在网关 /models 列表里被发现（false = 手工填的，可能不可用） */
  discovered: z.boolean().default(true),
});
export type CatalogModel = z.infer<typeof CatalogModelSchema>;

/** 每个大类的默认网关 + 默认模型。 */
export const CategoryDefaultsSchema = z.object({
  /** 默认网关 id；为空表示用第一个网关 */
  gatewayId: z.string().nullable().default(null),
  /** 默认模型 key（`<gatewayId>:<modelId>`）；为空表示用该网关的第一个模型 */
  modelKey: z.string().nullable().default(null),
});
export type CategoryDefaults = z.infer<typeof CategoryDefaultsSchema>;

export const ModelDefaultsSchema = z.object({
  text: CategoryDefaultsSchema.default({ gatewayId: null, modelKey: null }),
  image: CategoryDefaultsSchema.default({ gatewayId: null, modelKey: null }),
  video: CategoryDefaultsSchema.default({ gatewayId: null, modelKey: null }),
  speech: CategoryDefaultsSchema.default({ gatewayId: null, modelKey: null }),
  transcription: CategoryDefaultsSchema.default({ gatewayId: null, modelKey: null }),
});
export type ModelDefaults = z.infer<typeof ModelDefaultsSchema>;

/** 完整的模型目录。 */
export const ModelCatalogSchema = z.object({
  gateways: z.array(ModelGatewaySchema).default([]),
  models: z.array(CatalogModelSchema).default([]),
  defaults: ModelDefaultsSchema.default({
    text: { gatewayId: null, modelKey: null },
    image: { gatewayId: null, modelKey: null },
    video: { gatewayId: null, modelKey: null },
    speech: { gatewayId: null, modelKey: null },
    transcription: { gatewayId: null, modelKey: null },
  }),
});
export type ModelCatalog = z.infer<typeof ModelCatalogSchema>;

/* ------------------------------------------------------------------ */
/* 供应商标签解析                                                      */
/* ------------------------------------------------------------------ */

/** 已知供应商标签 → 中文名。未知标签直接用原样。 */
export const PROVIDER_LABELS: Record<string, string> = {
  magpie: "magpie",
  antigravity: "Antigravity",
  cursor: "Cursor",
  workbuddy: "WorkBuddy",
  "ai-studio": "AI Studio",
  "minimax-code-global": "MiniMax",
  "newmax-gateway": "NewMax Gateway",
  default: "Claude",
};

/**
 * 从模型 ID 解析供应商标签。
 * `workbuddy/deepseek-v4.1-flash` → `workbuddy`
 * `plain-model` → `plain`（没有斜杠时用整段当标签）
 */
export function providerOfModelId(modelId: string): string {
  const trimmed = modelId.trim();
  const slash = trimmed.indexOf("/");
  if (slash > 0) return trimmed.slice(0, slash);
  return trimmed || "unknown";
}

/** 模型 ID 的显示名：去掉供应商前缀后的部分。 */
export function displayNameOfModelId(modelId: string): string {
  const slash = modelId.indexOf("/");
  return slash >= 0 ? modelId.slice(slash + 1) : modelId;
}

/* ------------------------------------------------------------------ */
/* 模态分类                                                           */
/* ------------------------------------------------------------------ */

/** 网关 /models 返回的单条模型元数据（只取用得到的字段）。 */
export type GatewayModelInfo = {
  id: string;
  display_name?: string;
  modalities?: { input?: string[]; output?: string[] };
  reasoning?: boolean;
  supported_reasoning_levels?: Array<{ effort?: string }>;
  supported_parameters?: string[];
  native_endpoints?: string[];
};

export type ModelModality = "text" | "image" | "video" | "audio";

function modalitySet(list: string[] | undefined): Set<string> {
  const out = new Set<string>();
  for (const raw of list ?? []) {
    const m = raw.trim().toLowerCase();
    if (!m) continue;
    if (m.startsWith("text")) out.add("text");
    else if (m.startsWith("image")) out.add("image");
    else if (m.startsWith("video")) out.add("video");
    else if (m.startsWith("audio")) out.add("audio");
  }
  return out;
}

/**
 * 按输出模态把网关模型归到某个大类。
 * 输出含 image → 图像生成；含 video → 视频生成；含 audio → 语音生成；
 * 其余（含纯文本）→ 文本生成。
 */
export function categoryOfGatewayModel(info: GatewayModelInfo): ModelCategory | null {
  const out = modalitySet(info.modalities?.output);
  if (out.has("video")) return "video";
  if (out.has("image")) return "image";
  if (out.has("audio")) return "speech";
  if (out.has("text")) return "text";
  // 没有 modalities 元信息时按模型名兜底
  const id = info.id.toLowerCase();
  if (id.includes("tts") || id.includes("speech")) return "speech";
  if (id.includes("image")) return "image";
  if (id.includes("video") || id.includes("hailuo")) return "video";
  return "text";
}

/** 该模型可用的思考档位。 */
export function reasoningLevelsOf(info: GatewayModelInfo): string[] {
  const levels = (info.supported_reasoning_levels ?? [])
    .map((l) => l.effort)
    .filter((e): e is string => Boolean(e));
  if (levels.length) return [...new Set(levels)];
  return info.reasoning ? ["low", "medium", "high"] : [];
}

/** 思考档位的展示顺序（从弱到强）。 */
export const REASONING_EFFORT_ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/** 把网关模型列表转成目录条目。 */
export function toCatalogModels(
  gatewayId: string,
  infos: GatewayModelInfo[],
  category: ModelCategory | null,
): CatalogModel[] {
  const out: CatalogModel[] = [];
  for (const info of infos) {
    if (!info?.id) continue;
    const cat = category ?? categoryOfGatewayModel(info);
    if (!cat) continue;
    const input = modalitySet(info.modalities?.input);
    out.push({
      key: `${gatewayId}:${info.id}`,
      gatewayId,
      modelId: info.id,
      provider: providerOfModelId(info.id),
      displayName: info.display_name ?? displayNameOfModelId(info.id),
      category: cat,
      modalities: [...modalitySet(info.modalities?.output)],
      reasoningLevels: reasoningLevelsOf(info),
      supportsImageInput: input.has("image"),
      supportsTools: (info.supported_parameters ?? []).includes("tools"),
      discovered: true,
    });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 解析：选出最终要用的网关 + 模型                                     */
/* ------------------------------------------------------------------ */

export type ResolvedModel = {
  gatewayId: string;
  baseUrl: string;
  apiKey: string;
  modelId: string;
  provider: string;
  /** 最终模型 key */
  key: string;
  /** 是否走了兜底（没有显式指定，用了类默认或第一个可用模型） */
  usedDefault: boolean;
};

export type ResolveOptions = {
  /** 显式指定模型 key（`<gatewayId>:<modelId>`）；优先于默认设置 */
  modelKey?: string | null;
  /** 显式指定网关 id；只给网关时取该网关下该类的第一个模型 */
  gatewayId?: string | null;
  /** 兜底用的旧式路由（writing / vision / image / qc 的 primary） */
  legacyFallbackModelId?: string | null;
};

/**
 * 按「显式指定 → 类默认 → 旧式路由 → 首个可用」顺序解析出最终模型。
 * apiKey 从网关条目读；实际密钥由服务端在调用时从数据库取。
 */
export function resolveModel(
  catalog: ModelCatalog,
  category: ModelCategory,
  opts: ResolveOptions = {},
): ResolvedModel | null {
  const modelsOf = (gatewayId: string) =>
    catalog.models.filter((m) => m.category === category && m.gatewayId === gatewayId);

  const byKey = (key: string) => catalog.models.find((m) => m.key === key);

  // 1. 显式指定模型
  if (opts.modelKey) {
    const m = byKey(opts.modelKey);
    if (m) {
      const gw = catalog.gateways.find((g) => g.id === m.gatewayId);
      if (gw) {
        return {
          gatewayId: gw.id,
          baseUrl: gw.baseUrl,
          apiKey: gw.apiKey ?? "",
          modelId: m.modelId,
          provider: m.provider,
          key: m.key,
          usedDefault: false,
        };
      }
    }
  }

  // 2. 显式指定网关 → 该网关下该类第一个模型
  if (opts.gatewayId) {
    const gw = catalog.gateways.find((g) => g.id === opts.gatewayId);
    const m = gw ? modelsOf(gw.id)[0] : undefined;
    if (gw && m) {
      return {
        gatewayId: gw.id,
        baseUrl: gw.baseUrl,
        apiKey: gw.apiKey ?? "",
        modelId: m.modelId,
        provider: m.provider,
        key: m.key,
        usedDefault: false,
      };
    }
  }

  // 3. 类默认设置
  const def = catalog.defaults[category];
  if (def.modelKey) {
    const m = byKey(def.modelKey);
    if (m) {
      const gw = catalog.gateways.find((g) => g.id === m.gatewayId);
      if (gw) {
        return {
          gatewayId: gw.id,
          baseUrl: gw.baseUrl,
          apiKey: gw.apiKey ?? "",
          modelId: m.modelId,
          provider: m.provider,
          key: m.key,
          usedDefault: true,
        };
      }
    }
  }
  if (def.gatewayId) {
    const gw = catalog.gateways.find((g) => g.id === def.gatewayId);
    const m = gw ? modelsOf(gw.id)[0] : undefined;
    if (gw && m) {
      return {
        gatewayId: gw.id,
        baseUrl: gw.baseUrl,
        apiKey: gw.apiKey ?? "",
        modelId: m.modelId,
        provider: m.provider,
        key: m.key,
        usedDefault: true,
      };
    }
  }

  // 4. 旧式路由兜底：把旧 primary 模型 ID 套到第一个网关上
  if (opts.legacyFallbackModelId) {
    const gw = catalog.gateways[0];
    if (gw) {
      return {
        gatewayId: gw.id,
        baseUrl: gw.baseUrl,
        apiKey: gw.apiKey ?? "",
        modelId: opts.legacyFallbackModelId,
        provider: providerOfModelId(opts.legacyFallbackModelId),
        key: `${gw.id}:${opts.legacyFallbackModelId}`,
        usedDefault: true,
      };
    }
  }

  // 5. 该类第一个可用模型
  const any = catalog.models.find((m) => m.category === category);
  if (any) {
    const gw = catalog.gateways.find((g) => g.id === any.gatewayId);
    if (gw) {
      return {
        gatewayId: gw.id,
        baseUrl: gw.baseUrl,
        apiKey: gw.apiKey ?? "",
        modelId: any.modelId,
        provider: any.provider,
        key: any.key,
        usedDefault: true,
      };
    }
  }
  return null;
}

/** 某个大类下的全部模型（按供应商、模型 ID 排序）。 */
export function modelsInCategory(
  catalog: ModelCatalog,
  category: ModelCategory,
): CatalogModel[] {
  return catalog.models
    .filter((m) => m.category === category)
    .sort((a, b) => a.provider.localeCompare(b.provider) || a.modelId.localeCompare(b.modelId));
}
