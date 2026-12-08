import type { Db } from "@ws/db";
import { settings } from "@ws/db";
import { eq } from "drizzle-orm";

const KEY_BASE_URL = "source.mptools.baseUrl";
const KEY_ENABLED = "source.mptools.enabled";
/** 公众号抓取已配置的同一底层服务地址（作品采集优先复用，避免重复配置） */
const KEY_WECHAT_SERVICE = "source.wechat.serviceUrl";

export const DEFAULT_MP_TOOLS_BASE_URL = "http://localhost:5200";

export type MpToolsConfig = {
  baseUrl: string;
  enabled: boolean;
};

function get(db: Db, key: string): string | null {
  return db.select().from(settings).where(eq(settings.key, key)).get()?.value ?? null;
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

export function readMpToolsConfig(db: Db): MpToolsConfig {
  return {
    baseUrl:
      get(db, KEY_BASE_URL) ||
      get(db, KEY_WECHAT_SERVICE) ||
      process.env.MP_TOOLS_BASE_URL ||
      process.env.WECHAT_MP_TOOLS_URL ||
      DEFAULT_MP_TOOLS_BASE_URL,
    enabled: get(db, KEY_ENABLED) !== "0",
  };
}

export function writeMpToolsConfig(
  db: Db,
  patch: { baseUrl?: string; enabled?: boolean },
) {
  const baseUrl = patch.baseUrl?.trim();
  if (baseUrl) set(db, KEY_BASE_URL, baseUrl);
  if (patch.enabled != null) set(db, KEY_ENABLED, patch.enabled ? "1" : "0");
}
