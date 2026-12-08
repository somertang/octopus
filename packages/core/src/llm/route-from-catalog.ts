import type { Db } from "@ws/db";
import { resolveModel, type ModelCategory, type ModelRoute } from "@ws/shared";
import { readModelCatalogWithSecrets } from "./catalog.js";
import { gatewayConfigFromEnv } from "../settings.js";
import type { GatewayConfig } from "./gateway.js";

/**
 * 「模型目录」→ core 既有 `ModelRoute + GatewayConfig` 的桥接层。
 *
 * 为什么需要它：core 内部的生图、视觉核字、热点打分、补背景、Agent
 * 都吃 `ModelRoute`（primary / fallback / timeoutMs）与单个 `GatewayConfig`。
 * 这套契约本身是对的（内部不变），但配置来源已经从「设置页的任务路由」
 * 迁到了「模型目录（大类 → 网关 → 模型）」。
 *
 * 因此这里统一按目录解析：谁要模型，就调这个函数，不再直接读
 * `settings.gateway.routes.*`，也不再依赖 `.env` 里的单一网关密钥。
 *
 * 解析顺序（与 shared 的 `resolveModel` 一致）：
 *   1. 该类默认模型
 *   2. 该类默认网关下的第一个模型
 *   3. 旧任务路由的 primary（目录还没配时的兜底）
 *   4. 该类第一个可用模型
 */

const DEFAULT_TIMEOUT_MS: Record<ModelCategory, number> = {
  text: 60_000,
  image: 120_000,
  video: 180_000,
  speech: 90_000,
  transcription: 90_000,
};

export type CatalogRoute = {
  /** 解析出的网关（baseUrl + 密钥都来自目录） */
  gateway: GatewayConfig;
  /** core 内部通用的路由形状；fallback 恒为空（目录只有单一默认模型） */
  route: ModelRoute;
  /** 实际要用的模型 ID */
  modelId: string;
  /** 命中的目录条目 key（`<gatewayId>:<modelId>`）；兜底时为 null */
  modelKey: string | null;
  /** true = 来自模型目录；false = 目录为空，回退到旧任务路由 */
  fromCatalog: boolean;
};

/**
 * 按模型目录解析出某一大类最终要用的网关与模型。
 *
 * @param opts.legacyModelId  目录为空时的兜底模型（旧任务路由的 primary）
 * @param opts.requireImageInput 要求模型支持图片输入（视觉核字用）
 * @param opts.timeoutMs      覆盖默认超时
 */
export function routeFromCatalog(
  db: Db,
  category: ModelCategory,
  opts: {
    legacyModelId?: string | null;
    requireImageInput?: boolean;
    timeoutMs?: number;
  } = {},
): CatalogRoute {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS[category];
  const catalog = readModelCatalogWithSecrets(db);

  const gatewayOf = (gatewayId: string): GatewayConfig | null => {
    const gw = catalog.gateways.find((g) => g.id === gatewayId);
    if (!gw) return null;
    // 目录里配了密钥就用它；没配才回退环境变量
    const apiKey =
      catalog.gatewaySecrets[gw.id]?.trim() || process.env.GATEWAY_API_KEY?.trim() || "";
    if (!apiKey) return null;
    return {
      baseUrl: gw.baseUrl,
      apiKey,
      protocol: gw.protocol,
      requestProtocol: gw.requestProtocol,
    };
  };

  // 视觉核字：优先挑该类里支持图片输入的模型（用户选了「与写稿共用 text 类」，
  // 但共用一个纯文本模型会必然失败，所以这里在同类别内做一次能力筛选）
  if (opts.requireImageInput && category === "text") {
    const def = catalog.defaults.text;
    const preferred =
      (def.modelKey ? catalog.models.find((m) => m.key === def.modelKey) : undefined) ??
      (def.gatewayId
        ? catalog.models.find((m) => m.category === "text" && m.gatewayId === def.gatewayId)
        : undefined) ??
      catalog.models.find((m) => m.category === "text");
    if (preferred?.supportsImageInput) {
      const gw = gatewayOf(preferred.gatewayId);
      if (gw) {
        return {
          gateway: gw,
          route: { primary: preferred.modelId, timeoutMs },
          modelId: preferred.modelId,
          modelKey: preferred.key,
          fromCatalog: true,
        };
      }
    }
    const visionCapable = catalog.models.find(
      (m) => m.category === "text" && m.supportsImageInput,
    );
    if (visionCapable) {
      const gw = gatewayOf(visionCapable.gatewayId);
      if (gw) {
        return {
          gateway: gw,
          route: { primary: visionCapable.modelId, timeoutMs },
          modelId: visionCapable.modelId,
          modelKey: visionCapable.key,
          fromCatalog: true,
        };
      }
    }
  }

  /**
   * 关键顺序：**目录优先，旧路由只作最后兜底**。
   * 目录里只要存在该类模型，就不该让旧 `routes.*.primary` 插进来——
   * 否则「模型目录」形同虚设（改目录不生效，还得去改旧路由）。
   */
  const hasCategoryModels = catalog.models.some((m) => m.category === category);
  const resolved = resolveModel(catalog, category, {
    legacyFallbackModelId: hasCategoryModels ? null : (opts.legacyModelId ?? null),
  });

  if (resolved) {
    const gw = gatewayOf(resolved.gatewayId);
    if (gw) {
      /**
       * 备用模型：同一网关下同类的第二个可用模型。
       *
       * 为什么必须同网关：`ModelRoute.fallback` 只是一个 modelId，真正发请求用的
       * 还是同一个 `GatewayConfig`（一个 baseUrl + 一份密钥）。跨网关写在这里会
       * 把模型名打到错误的地址上，比不切更糟。
       *
       * 为什么现在才补：此前 route 恒为 `{ primary }`，导致 `router.ts` 里
       * 「主模型首个输出前失败就切备用」的分支永远不成立——UI 上「换模型重试」
       * 也一并失效（它同样依赖 route.fallback）。同网关只有这一个模型时仍为空，
       * 行为与之前一致（不切，直接报错）。
       */
      const altOf = (sameProviderOnly: boolean) =>
        catalog.models.find(
          (m) =>
            m.gatewayId === resolved.gatewayId &&
            m.category === category &&
            m.modelId !== resolved.modelId &&
            m.discovered &&
            (!sameProviderOnly || m.provider === resolved.provider) &&
            (!opts.requireImageInput || m.supportsImageInput),
        );
      // 优先同供应商：跨供应商的备用模型在价格与输出风格上差异太大，
      // 用户没显式选过却被自动切过去，比不切更意外。
      const alt = altOf(true) ?? altOf(false);
      return {
        gateway: gw,
        route: {
          primary: resolved.modelId,
          ...(alt ? { fallback: alt.modelId } : {}),
          timeoutMs,
        },
        modelId: resolved.modelId,
        modelKey: resolved.key,
        fromCatalog: true,
      };
    }
  }

  // 目录完全没有可用模型（新库还没 seed）：回退旧任务路由 + 环境变量网关。
  // 这是最后一道兜底，保证冷启动不会因为目录为空而全线不可用。
  const legacyModel = opts.legacyModelId?.trim();
  if (legacyModel) {
    return {
      gateway: gatewayConfigFromEnv(),
      route: { primary: legacyModel, timeoutMs },
      modelId: legacyModel,
      modelKey: null,
      fromCatalog: false,
    };
  }

  throw new Error(
    `模型目录里没有可用的「${category}」模型：请到「设置 → 模型与网关」配置网关与默认模型。`,
  );
}
