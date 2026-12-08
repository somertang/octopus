import type { Db } from "@ws/db";
import { settings } from "@ws/db";
import {
  DEFAULT_MODEL_PRICES,
  DEFAULT_MODEL_ROUTES,
  ModelPricesSchema,
  type AccountKey,
  type AppSettings,
  type ModelPrices,
  type ModelRoutes,
} from "@ws/shared";
import { eq } from "drizzle-orm";

const KEYS = {
  lastAccount: "lastAccount",
  gatewayBaseUrl: "gateway.baseUrl",
  costThreshold: "gateway.costApprovalThresholdUsd",
  routes: "gateway.routes",
  modelPrices: "gateway.modelPrices",
} as const;

function get(db: Db, key: string) {
  return db.select().from(settings).where(eq(settings.key, key)).get()?.value;
}

function set(db: Db, key: string, value: string) {
  db.insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value, updatedAt: new Date().toISOString() },
    })
    .run();
}

export function readAppSettings(db: Db): AppSettings {
  const routesRaw = get(db, KEYS.routes);
  let routes: ModelRoutes = DEFAULT_MODEL_ROUTES;
  if (routesRaw) {
    try {
      routes = { ...DEFAULT_MODEL_ROUTES, ...JSON.parse(routesRaw) };
    } catch {
      routes = DEFAULT_MODEL_ROUTES;
    }
  }
  let modelPrices: ModelPrices = DEFAULT_MODEL_PRICES;
  const pricesRaw = get(db, KEYS.modelPrices);
  if (pricesRaw) {
    try {
      // 用户填的覆盖默认值
      modelPrices = { ...DEFAULT_MODEL_PRICES, ...ModelPricesSchema.parse(JSON.parse(pricesRaw)) };
    } catch {
      modelPrices = DEFAULT_MODEL_PRICES;
    }
  }
  const last = get(db, KEYS.lastAccount);
  return {
    lastAccount: last?.trim() || "xhs",
    gateway: {
      baseUrl:
        get(db, KEYS.gatewayBaseUrl) ??
        process.env.GATEWAY_BASE_URL ??
        "http://127.0.0.1:3425/v1",
      hasApiKey: Boolean(process.env.GATEWAY_API_KEY),
      costApprovalThresholdUsd: Number(
        get(db, KEYS.costThreshold) ?? "1",
      ),
      routes,
      modelPrices,
    },
  };
}

export function writeLastAccount(db: Db, account: AccountKey) {
  set(db, KEYS.lastAccount, account);
}

export function writeGatewaySettings(
  db: Db,
  patch: {
    baseUrl?: string;
    costApprovalThresholdUsd?: number;
    routes?: ModelRoutes;
    modelPrices?: ModelPrices;
  },
) {
  if (patch.baseUrl) set(db, KEYS.gatewayBaseUrl, patch.baseUrl);
  if (patch.costApprovalThresholdUsd != null) {
    set(db, KEYS.costThreshold, String(patch.costApprovalThresholdUsd));
  }
  if (patch.routes) set(db, KEYS.routes, JSON.stringify(patch.routes));
  if (patch.modelPrices) set(db, KEYS.modelPrices, JSON.stringify(patch.modelPrices));
}

export function gatewayConfigFromEnv(baseUrl?: string) {
  const apiKey = process.env.GATEWAY_API_KEY;
  if (!apiKey) {
    throw new Error("GATEWAY_API_KEY is missing in .env");
  }
  return {
    baseUrl:
      baseUrl ??
      process.env.GATEWAY_BASE_URL ??
      "http://127.0.0.1:3425/v1",
    apiKey,
  };
}
