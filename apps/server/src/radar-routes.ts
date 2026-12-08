import { settings as sqliteSettings, type Db, type Sqlite } from "@ws/db";
import {
  analyzeRadarItem,
  deleteRadarSource,
  enrichExistingRadarItem,
  ensureRadarSources,
  fetchOneSource,
  ignoreRadarItem,
  latestRadarRun,
  launchRadarItem,
  listRadarItems,
  listRadarSources,
  radarEnrichBlocks,
  readAppSettings,
  readRadarEnabled,
  readRadarThreshold,
  reorderRadarSources,
  resolveAccount,
  routeFromCatalog,
  runRadar,
  scoreExistingRadarItem,
  scorePendingRadarItems,
  sendRadarItemToTopics,
  setRadarStarred,
  testApifyToken,
  upsertRadarSource,
  writeRadarEnabled,
  writeRadarThreshold,
} from "@ws/core";
import { AccountKeySchema } from "@ws/shared";
import { eq } from "drizzle-orm";
import type { Hono } from "hono";
import { z } from "zod";

function redact(err: unknown) {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.replace(/sk-[A-Za-z0-9_-]+/g, "[redacted]");
}

const KindSchema = z.enum([
  "weibo",
  "zhihu",
  "baidu",
  "douyin",
  "toutiao",
  "bilibili",
  "juejin",
  "tieba",
  "v2ex",
  "hackernews",
  "github",
  "smzdm",
  "thepaper",
  "rss",
  "tophub",
  "twitter",
  "reddit",
]);

const KEY_APIFY_TOKEN = "source.apify.token";
// 以下 3 个历史旧键已废弃：具体推特大 V 与社区已统一由下方 radar_sources 关系表管理
const LEGACY_KEY_TWITTER_USERS = "source.apify.twitter.users";
const LEGACY_KEY_TWITTER_KEYWORDS = "source.apify.twitter.keywords";
const LEGACY_KEY_REDDIT_SUBS = "source.apify.reddit.subreddits";

function getSetting(db: Db, key: string): string {
  return db.select().from(sqliteSettings).where(eq(sqliteSettings.key, key)).get()?.value ?? "";
}

function setSetting(db: Db, key: string, value: string) {
  db.insert(sqliteSettings)
    .values({ key, value })
    .onConflictDoUpdate({
      target: sqliteSettings.key,
      set: { value, updatedAt: new Date().toISOString() },
    })
    .run();
}

function deleteSetting(db: Db, key: string) {
  db.delete(sqliteSettings).where(eq(sqliteSettings.key, key)).run();
}

/**
 * 热点雷达路由（03 §10.2 / §10.3）。
 * 挂载在 app.ts 里，与 pipeline-routes 并列。
 */
export function mountRadarRoutes(app: Hono, db: Db, sqlite: Sqlite) {
  // 首次访问自动写入默认订阅源
  app.get("/api/radar/sources", (c) => {
    ensureRadarSources(db);
    return c.json({ sources: listRadarSources(db) });
  });

  // --- Apify 海外社媒凭据中心 ---
  app.get("/api/radar/apify", (c) => {
    const token = getSetting(db, KEY_APIFY_TOKEN) || process.env.APIFY_TOKEN || "";
    return c.json({
      hasToken: Boolean(token),
      tokenPreview: token ? `${token.slice(0, 8)}...${token.slice(-4)}` : "",
    });
  });

  app.put("/api/radar/apify", async (c) => {
    const body = z
      .object({
        token: z.string().optional(),
      })
      .parse(await c.req.json());

    if (body.token !== undefined) {
      const cleanToken = body.token.trim();
      if (cleanToken) {
        setSetting(db, KEY_APIFY_TOKEN, cleanToken);
      }
    }

    // 自动清理废弃的 3 个历史旧配置键，避免数据库数据脏化
    deleteSetting(db, LEGACY_KEY_TWITTER_USERS);
    deleteSetting(db, LEGACY_KEY_TWITTER_KEYWORDS);
    deleteSetting(db, LEGACY_KEY_REDDIT_SUBS);

    return c.json({ ok: true });
  });

  app.post("/api/radar/apify/test", async (c) => {
    const body = z
      .object({
        token: z.string().optional(),
      })
      .parse(await c.req.json());

    const token = body.token?.trim() || getSetting(db, KEY_APIFY_TOKEN) || process.env.APIFY_TOKEN || "";
    if (!token) {
      return c.json({ ok: false, error: "未提供 Apify Token 且系统未配置" }, 400);
    }

    const res = await testApifyToken(token);
    return c.json(res);
  });

  /** 测试订阅源连通性（用于设置页预览） */
  app.post("/api/radar/sources/test", async (c) => {
    const body = z
      .object({
        kind: KindSchema,
        name: z.string().default("测试源"),
        url: z.string().min(1).nullable().optional(),
        fetchLimit: z.number().int().min(1).max(30).default(5),
      })
      .parse(await c.req.json());
    try {
      const apifyToken = getSetting(db, KEY_APIFY_TOKEN) || process.env.APIFY_TOKEN || "";
      const res = await fetchOneSource({
        kind: body.kind,
        name: body.name,
        url: body.url,
        limit: body.fetchLimit,
        apifyToken,
      });
      return c.json({
        ok: res.status === "success",
        status: res.status,
        count: res.items.length,
        error: res.error,
        sample: res.items.slice(0, 3),
      });
    } catch (err) {
      return c.json({ ok: false, error: redact(err) }, 400);
    }
  });

  app.post("/api/radar/sources", async (c) => {
    const body = z
      .object({
        id: z.string().optional(),
        kind: KindSchema,
        name: z.string().min(1),
        url: z.string().nullable().optional(),
        category: z.string().nullable().optional(),
        fetchLimit: z.number().int().min(1).max(100).optional(),
        enabled: z.boolean().optional(),
        account: AccountKeySchema.nullable().optional(),
      })
      .parse(await c.req.json());
    try {
      const source = upsertRadarSource(db, {
        id: body.id,
        kind: body.kind,
        name: body.name,
        url: body.url,
        category: body.category ?? null,
        fetchLimit: body.fetchLimit,
        enabled: body.enabled,
        accountId: body.account ? resolveAccount(db, body.account).id : null,
      });
      return c.json({ source });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.delete("/api/radar/sources/:id", (c) => {
    try {
      deleteRadarSource(db, c.req.param("id"));
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.put("/api/radar/sources/order", async (c) => {
    const body = z
      .object({
        ids: z.array(z.string().min(1)).min(1),
      })
      .parse(await c.req.json());
    const sources = reorderRadarSources(db, body.ids);
    return c.json({ ok: true, sources });
  });

  // 门槛与开关：每个账号单独设置
  app.get("/api/radar/settings", (c) => {
    const key = AccountKeySchema.safeParse(c.req.query("account"));
    const accountKey = key.success ? key.data : "xhs";
    return c.json({
      account: accountKey,
      threshold: readRadarThreshold(db, accountKey),
      enabled: readRadarEnabled(db, accountKey),
    });
  });

  app.put("/api/radar/settings", async (c) => {
    const body = z
      .object({
        account: AccountKeySchema,
        threshold: z.number().min(0).max(10).optional(),
        enabled: z.boolean().optional(),
      })
      .parse(await c.req.json());
    if (body.threshold != null) writeRadarThreshold(db, body.account, body.threshold);
    if (body.enabled != null) writeRadarEnabled(db, body.account, body.enabled);
    return c.json({
      ok: true,
      threshold: readRadarThreshold(db, body.account),
      enabled: readRadarEnabled(db, body.account),
    });
  });

  // 列表：默认只返回过门槛的，includeBelow=1 时连门槛以下一起返回
  app.get("/api/radar/items", (c) => {
    const key = AccountKeySchema.safeParse(c.req.query("account"));
    const accountKey = key.success ? key.data : "xhs";
    const includeBelow = c.req.query("includeBelow") === "1";
    const includeIgnored = c.req.query("includeIgnored") === "1";
    return c.json(
      listRadarItems(db, {
        accountKey,
        workspaceId: c.req.query("workspace") || null,
        includeBelowThreshold: includeBelow,
        includeIgnored,
        limit: Number(c.req.query("limit") ?? "60"),
      }),
    );
  });

  // 最近一次运行的诊断
  app.get("/api/radar/run", (c) => {
    const key = AccountKeySchema.safeParse(c.req.query("account"));
    const accountKey = key.success ? key.data : "xhs";
    return c.json({ run: latestRadarRun(db, accountKey) });
  });

  // 手动跑一轮；score=0 时只采集不打分（排障用）
  app.post("/api/radar/run", async (c) => {
    const body = z
      .object({
        account: AccountKeySchema,
        score: z.boolean().optional(),
        onlySourceIds: z.array(z.string()).optional(),
        maxItemsPerSource: z.number().int().min(1).max(100).optional(),
        /** false = 忽略源级冷却强制拉新（单卡「仅刷新该源」用） */
        respectInterval: z.boolean().optional(),
      })
      .parse(await c.req.json().catch(() => ({})));
    try {
      const settings = readAppSettings(db);
      // 热点打分走「文本生成」类默认模型（目录优先）
      const scoreRoute = routeFromCatalog(db, "text", {
        legacyModelId: settings.gateway.routes.qc.primary,
        timeoutMs: settings.gateway.routes.qc.timeoutMs,
      });
      const result = await runRadar(db, {
        accountKey: body.account,
        gateway: scoreRoute.gateway,
        route: scoreRoute.route,
        score: body.score,
        onlySourceIds: body.onlySourceIds,
        maxItemsPerSource: body.maxItemsPerSource,
        // 单源刷新（onlySourceIds 有值）默认强制拉新；全量抓取遵守冷却
        respectInterval: body.respectInterval ?? !body.onlySourceIds?.length,
      });
      return c.json({ ok: true, ...result });
    } catch (err) {
      return c.json({ error: redact(err) }, 500);
    }
  });

  // 选题分析抽屉（参照宇宙第一工作台）：来源核验 + 重复检查 + 创作方向
  app.get("/api/radar/items/:id/analysis", (c) => {
    try {
      const r = analyzeRadarItem(db, c.req.param("id"));
      return c.json(r);
    } catch (err) {
      return c.json({ error: redact(err) }, 404);
    }
  });

  // 补背景区块定义（03 §10.3）
  app.get("/api/radar/blocks", (c) => {
    const key = AccountKeySchema.safeParse(c.req.query("account"));
    const acct = resolveAccount(db, key.success ? key.data : "xhs");
    return c.json({ blocks: radarEnrichBlocks(acct.slug, acct.platform) });
  });

  // 给单条补背景（历史条目补漏，或第一次没补成功时重试）
  app.post("/api/radar/items/:id/enrich", async (c) => {
    const body = z
      .object({ account: AccountKeySchema })
      .parse(await c.req.json().catch(() => ({})));
    try {
      const settings = readAppSettings(db);
      // 补背景走「文本生成」类默认模型（目录优先）
      const enrichRoute = routeFromCatalog(db, "text", {
        legacyModelId: settings.gateway.routes.writing.primary,
        timeoutMs: settings.gateway.routes.writing.timeoutMs,
      });
      const r = await enrichExistingRadarItem(db, {
        itemId: c.req.param("id"),
        accountKey: body.account,
        gateway: enrichRoute.gateway,
        route: enrichRoute.route,
      });
      return c.json(r);
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  // 按需单条打分（全量热榜 + 按需打分模式）
  app.post("/api/radar/items/:id/score", async (c) => {
    const body = z
      .object({
        account: AccountKeySchema,
        enrich: z.boolean().optional(),
      })
      .parse(await c.req.json().catch(() => ({})));
    try {
      const settings = readAppSettings(db);
      // 按需打分走「文本生成」类默认模型（目录优先）
      const scoreOneRoute = routeFromCatalog(db, "text", {
        legacyModelId: settings.gateway.routes.qc.primary,
        timeoutMs: settings.gateway.routes.qc.timeoutMs,
      });
      const r = await scoreExistingRadarItem(db, {
        itemId: c.req.param("id"),
        accountKey: body.account,
        gateway: scoreOneRoute.gateway,
        route: scoreOneRoute.route,
        enrich: body.enrich,
      });
      return c.json(r);
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  // 批量按需评估未打分热点（供选题灵感库使用）
  app.post("/api/radar/score-pending", async (c) => {
    const body = z
      .object({
        account: AccountKeySchema,
        limit: z.number().int().min(1).max(30).optional(),
      })
      .parse(await c.req.json().catch(() => ({})));
    try {
      const settings = readAppSettings(db);
      // 批量按需评估走「文本生成」类默认模型（目录优先）
      const scorePendingRoute = routeFromCatalog(db, "text", {
        legacyModelId: settings.gateway.routes.qc.primary,
        timeoutMs: settings.gateway.routes.qc.timeoutMs,
      });
      const r = await scorePendingRadarItems(db, {
        accountKey: body.account,
        gateway: scorePendingRoute.gateway,
        route: scorePendingRoute.route,
        limit: body.limit,
      });
      return c.json({ ok: true, ...r });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  // 三个动作（03 §10.3）
  app.post("/api/radar/items/:id/send", async (c) => {
    const body = z
      .object({ angle: z.string().optional() })
      .parse(await c.req.json().catch(() => ({})));
    try {
      const r = sendRadarItemToTopics(db, c.req.param("id"), { angle: body.angle });
      return c.json({ ok: true, ...r });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.post("/api/radar/items/:id/launch", async (c) => {
    const body = z
      .object({
        account: AccountKeySchema,
        angle: z.string().optional(),
        direction: z.string().optional(),
      })
      .parse(await c.req.json());
    try {
      const r = launchRadarItem(db, c.req.param("id"), body.account, {
        angle: body.angle,
        direction: body.direction,
      });
      return c.json({ ok: true, ...r });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.post("/api/radar/items/:id/ignore", (c) => {
    ignoreRadarItem(db, c.req.param("id"));
    return c.json({ ok: true });
  });

  // 收藏 / 取消收藏（对齐参考站热点广场的 ★）
  app.patch("/api/radar/items/:id/star", async (c) => {
    const body = z.object({ starred: z.boolean() }).parse(await c.req.json());
    try {
      const r = setRadarStarred(db, c.req.param("id"), body.starred);
      return c.json({ ok: true, ...r });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });
}
