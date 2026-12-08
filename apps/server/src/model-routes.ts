import type { Db } from "@ws/db";
import {
  addCatalogModel,
  deleteCatalogModel,
  deleteGateway,
  ensureSeedCatalog,
  listGatewayModelInfos,
  readAppSettings,
  readModelCatalog,
  readModelCatalogWithSecrets,
  setCategoryDefaults,
  syncGatewayModels,
  upsertGateway,
} from "@ws/core";
import {
  MODEL_CATEGORY_ORDER,
  ModelCategorySchema,
  UpsertGatewayInputSchema,
  type ModelCategory,
} from "@ws/shared";
import type { Hono } from "hono";
import { z } from "zod";

function redact(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, "sk-***")
    .replace(/Bearer\s+[A-Za-z0-9._-]{8,}/g, "Bearer ***")
    .slice(0, 500);
}

/** 把网关探测常见底层异常转成人话提示，避免向界面暴露生硬的英文或堆栈。 */
function humanizeGatewayTestError(err: unknown): string {
  const clean = redact(err);
  const lower = clean.toLowerCase();
  if (lower.includes("econnrefused") || lower.includes("connection refused")) {
    return "连接被拒绝：请确认目标网关服务已启动且端口正确";
  }
  if (lower.includes("etimedout") || lower.includes("timeout") || lower.includes("aborted")) {
    return "连接超时：请检查网络连通性或确认地址是否可达";
  }
  if (lower.includes("enotfound") || lower.includes("getaddrinfo")) {
    return "域名解析失败：请检查网关地址拼写是否正确";
  }
  if (lower.includes("http 401") || lower.includes("unauthorized")) {
    return "鉴权失败 (HTTP 401)：API 密钥无效或已过期，请核对密钥";
  }
  if (lower.includes("http 403") || lower.includes("forbidden")) {
    return "拒绝访问 (HTTP 403)：当前密钥无权访问该网关或模型清单";
  }
  if (lower.includes("http 404") || lower.includes("not found")) {
    return "端点不存在 (HTTP 404)：请检查网关地址是否需要包含 /v1 后缀";
  }
  if (lower.includes("fetch failed")) {
    return "无法访问该地址：请检查网关服务是否已启动或 URL 格式是否正确";
  }
  return clean;
}

/** 从环境变量兜底出网关密钥（数据库里没配时用）。 */
function envFallbackKey(): string {
  return process.env.GATEWAY_API_KEY ?? "";
}

/**
 * 模型目录 API：大类 → 网关 → 模型 的二维配置。
 * 路径挂在 /api/models/* 下，与已有的 GET /api/models（拉取网关模型列表）共存。
 */
export function mountModelRoutes(app: Hono, db: Db) {
  /** 读完整目录（密钥不回传）。 */
  app.get("/api/model-catalog", (c) => {
    return c.json(readModelCatalog(db));
  });

  /** 新建 / 更新一个网关。 */
  app.post("/api/model-catalog/gateways", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = UpsertGatewayInputSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "参数不对" }, 400);
    }
    try {
      const gw = upsertGateway(db, parsed.data);
      return c.json({ gateway: gw });
    } catch (err) {
      return c.json({ error: redact(err) }, 500);
    }
  });

  /** 删除网关及其下模型。 */
  app.delete("/api/model-catalog/gateways/:id", (c) => {
    const id = c.req.param("id");
    deleteGateway(db, id);
    return c.json({ ok: true });
  });

  /** 测试网关连接（只读，测 /models 连通性，不入库）。 */
  app.post("/api/model-catalog/gateways/test", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const { id, baseUrl, apiKey } = (body ?? {}) as {
      id?: string;
      baseUrl?: string;
      apiKey?: string;
    };
    if (!baseUrl?.trim() && !id) {
      return c.json({ ok: false, latencyMs: 0, message: "缺少网关地址" }, 400);
    }
    const started = Date.now();
    try {
      let finalUrl = baseUrl?.trim();
      let finalKey = apiKey?.trim();
      if (id) {
        const withSecrets = readModelCatalogWithSecrets(db);
        const gw = withSecrets.gateways.find((g) => g.id === id);
        if (gw && !finalUrl) finalUrl = gw.baseUrl;
        if (!finalKey) finalKey = withSecrets.gatewaySecrets[id]?.trim();
      }
      if (!finalKey) finalKey = envFallbackKey();
      if (!finalUrl) {
        return c.json({ ok: false, latencyMs: 0, message: "未找到网关地址" }, 400);
      }
      const infos = await listGatewayModelInfos({
        baseUrl: finalUrl,
        apiKey: finalKey,
      });
      return c.json({
        ok: true,
        latencyMs: Date.now() - started,
        count: infos.length,
        models: infos.slice(0, 8).map((m) => m.id),
        message: `连通成功！检测到 ${infos.length} 个可用模型`,
      });
    } catch (err) {
      return c.json(
        {
          ok: false,
          latencyMs: Date.now() - started,
          message: humanizeGatewayTestError(err),
        },
        502,
      );
    }
  });

  /** 从网关拉取模型清单，刷新该网关下的模型目录。 */
  app.post("/api/model-catalog/gateways/:id/sync", async (c) => {
    const id = c.req.param("id");
    const catalog = readModelCatalog(db);
    const gw = catalog.gateways.find((g) => g.id === id);
    if (!gw) return c.json({ error: "网关不存在" }, 404);
    try {
      // 用该网关自己配的密钥；没配就退回环境变量
      const withSecrets = readModelCatalogWithSecrets(db);
      const apiKey = withSecrets.gatewaySecrets[id]?.trim() || envFallbackKey();
      const infos = await listGatewayModelInfos({
        baseUrl: gw.baseUrl,
        apiKey,
      });
      const result = syncGatewayModels(db, id, infos);
      return c.json({ ok: true, ...result });
    } catch (err) {
      return c.json({ error: redact(err) }, 502);
    }
  });

  /** 手工添加一个模型（网关 /models 列表里没有的，例如 TTS 这类隐藏模型）。 */
  app.post("/api/model-catalog/models", async (c) => {
    const body = await c.req
      .json()
      .catch(() => null);
    const parsed = z
      .object({
        gatewayId: z.string().min(1),
        modelId: z.string().trim().min(1),
        category: ModelCategorySchema,
        displayName: z.string().optional(),
        /** 视觉核字要用它挑模型；不传则按 false */
        supportsImageInput: z.boolean().optional(),
        supportsTools: z.boolean().optional(),
      })
      .safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "参数不对" }, 400);
    }
    try {
      const model = addCatalogModel(db, parsed.data);
      return c.json({ model });
    } catch (err) {
      return c.json({ error: redact(err) }, 500);
    }
  });

  /** 删除一个模型条目。 */
  app.delete("/api/model-catalog/models/:key", (c) => {
    const key = decodeURIComponent(c.req.param("key"));
    deleteCatalogModel(db, key);
    return c.json({ ok: true });
  });

  /** 设置某个大类的默认网关 / 默认模型。 */
  app.patch("/api/model-catalog/defaults", async (c) => {
    const body = await c.req
      .json()
      .catch(() => null);
    const parsed = z
      .object({
        category: ModelCategorySchema,
        gatewayId: z.string().nullable().optional(),
        modelKey: z.string().nullable().optional(),
      })
      .safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "参数不对" }, 400);
    }
    setCategoryDefaults(db, parsed.data.category, {
      gatewayId: parsed.data.gatewayId,
      modelKey: parsed.data.modelKey,
    });
    return c.json(readModelCatalog(db));
  });

  /**
   * 首次访问时把旧的单网关配置灌进目录。
   * 这样老用户不用重配，直接就有「默认网关 + 原有模型」。
   */
  app.post("/api/model-catalog/seed", async (c) => {
    const settings = readAppSettings(db);
    const legacyModels = [
      settings.gateway.routes.writing.primary,
      settings.gateway.routes.vision.primary,
      settings.gateway.routes.image.primary,
      settings.gateway.routes.qc.primary,
    ].filter((m): m is string => Boolean(m));
    try {
      ensureSeedCatalog(db, {
        baseUrl: settings.gateway.baseUrl,
        apiKey: envFallbackKey(),
        legacyModels: [...new Set(legacyModels)],
      });
    } catch (err) {
      return c.json({ error: redact(err) }, 500);
    }
    return c.json(readModelCatalog(db));
  });

  /**
   * 解析某个大类最终要用的模型（用于界面展示「当前默认」）。
   * 也给 Agent 的默认模型逻辑用。
   */
  app.get("/api/model-catalog/resolved/:category", (c) => {
    const parsed = ModelCategorySchema.safeParse(c.req.param("category"));
    if (!parsed.success) return c.json({ error: "类别不对" }, 400);
    const category: ModelCategory = parsed.data;
    const catalog = readModelCatalog(db);
    const settings = readAppSettings(db);
    const legacy = {
      text: settings.gateway.routes.writing.primary,
      image: settings.gateway.routes.image.primary,
      video: null,
      speech: null,
      transcription: null,
    }[category];
    const def = catalog.defaults[category];
    // 复用共享层的解析规则（显式 → 类默认 → 旧路由 → 首个可用）
    const resolved = resolveCatalogModel(catalog, category, def, legacy);
    return c.json({ resolved, categories: MODEL_CATEGORY_ORDER });
  });
}

/** 本地复制的解析逻辑（避免 core 里再引一层依赖）。 */
function resolveCatalogModel(
  catalog: ReturnType<typeof readModelCatalog>,
  category: ModelCategory,
  def: { gatewayId: string | null; modelKey: string | null },
  legacyModelId: string | null,
) {
  const modelsOf = (gwId: string) =>
    catalog.models.filter((m) => m.category === category && m.gatewayId === gwId);
  const build = (m: (typeof catalog.models)[number], gwId: string) => {
    const gw = catalog.gateways.find((g) => g.id === gwId);
    if (!gw) return null;
    return {
      gatewayId: gw.id,
      gatewayName: gw.name,
      baseUrl: gw.baseUrl,
      modelId: m.modelId,
      provider: m.provider,
      key: m.key,
    };
  };

  if (def.modelKey) {
    const m = catalog.models.find((x) => x.key === def.modelKey);
    if (m) {
      const r = build(m, m.gatewayId);
      if (r) return { ...r, source: "default" as const };
    }
  }
  if (def.gatewayId) {
    const m = modelsOf(def.gatewayId)[0];
    if (m) {
      const r = build(m, def.gatewayId);
      if (r) return { ...r, source: "default" as const };
    }
  }
  // 目录里还有该类模型 → 先取第一个可用的；旧路由只在目录空时才兜底
  const any = catalog.models.find((m) => m.category === category);
  if (any) {
    const r = build(any, any.gatewayId);
    if (r) return { ...r, source: "fallback" as const };
  }
  if (legacyModelId) {
    const gw = catalog.gateways[0];
    if (gw) {
      return {
        gatewayId: gw.id,
        gatewayName: gw.name,
        baseUrl: gw.baseUrl,
        modelId: legacyModelId,
        provider: legacyModelId.includes("/")
          ? legacyModelId.slice(0, legacyModelId.indexOf("/"))
          : legacyModelId,
        key: `${gw.id}:${legacyModelId}`,
        source: "legacy" as const,
      };
    }
  }
  return null;
}
