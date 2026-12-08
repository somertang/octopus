/**
 * 本地采集服务（wechat-mp-tools）路由：配置 + 探活。
 *
 * 服务「我的作品」的小红书 / 抖音 / B站主页解析与作品采集；
 * 与公众号抓取共用同一底层 Flask 服务（默认 :5200）。
 * 探活复用 @ws/wechat 的 probeService（该服务本身就是 wechat-mp-tools 的客户端）。
 */

import { readMpToolsConfig, writeMpToolsConfig } from "@ws/core";
import { probeService } from "@ws/wechat";
import type { Db } from "@ws/db";
import type { Hono } from "hono";
import { z } from "zod";

const MpToolsConfigPatchSchema = z.object({
  baseUrl: z.string().trim().min(1).max(200).optional(),
  enabled: z.boolean().optional(),
});

export function mountMpToolsRoutes(app: Hono, db: Db) {
  app.get("/api/mp-tools/status", async (c) => {
    const cfg = readMpToolsConfig(db);
    const status = cfg.enabled
      ? await probeService({ baseUrl: cfg.baseUrl, timeoutMs: 5000 })
      : { online: false, reason: "已停用" };
    return c.json({ ...cfg, status });
  });

  app.put("/api/mp-tools/config", async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = MpToolsConfigPatchSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "参数错误" }, 400);
    }
    writeMpToolsConfig(db, parsed.data);
    const cfg = readMpToolsConfig(db);
    const status = cfg.enabled
      ? await probeService({ baseUrl: cfg.baseUrl, timeoutMs: 5000 })
      : { online: false, reason: "已停用" };
    return c.json({ ...cfg, status });
  });
}
