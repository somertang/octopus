import {
  accounts,
  contentProjectMaterials,
  contentProjects,
  contentWorks,
  materials,
  radarItems,
  radarRuns,
  radarSources,
  topics,
  type Db,
  type Sqlite,
} from "@ws/db";
import { type AccountKey } from "@ws/shared";
import { and, asc, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import type { GatewayConfig } from "../llm/gateway.js";
import type { ModelRoute } from "@ws/shared";
import { resolveAccount } from "../accounts.js";
import { workspaceIdForAccount } from "../specs.js";
import { dedupeAndMerge, type TaggedItem } from "./dedupe.js";
import { enrichRadarItem, resolveEnrichProfile } from "./enrich.js";
import { fetchOneSource, type RadarKind } from "./fetchers.js";
export { fetchOneSource, type RadarKind, type RawRadarItem } from "./fetchers.js";
export {
  fetchTwitterViaApify,
  fetchRedditViaApify,
  testApifyToken,
  type TwitterApifyOptions,
  type RedditApifyOptions,
} from "./apify.js";
import { scoreRadarItem } from "./score.js";
import { recordAgentRun } from "../llm/record.js";
import { createTopicFromRadar, launchTopic } from "../kernel/topics.js";

/**
 * 热点雷达主链路（03 §10.2 / §10.3，TS 版 Horizon）。
 *
 * 抓取 → URL 去重 → 同事件合并 → 按账号画像打分 → 入库 → 门槛过滤留给查询
 * 每次运行写一行 radar_runs 作为诊断，前端拿它显示
 * 「今日简报 08:00 · 抓取 312 条 → 合并 48 个事件 → 过门槛 4 个」。
 */

/**
 * 系统内置采集源 ID 集合（含当前 13 个默认源 + 4 个历史固定内置源）。
 * 系统内置源不可修改 link / rss link（url），也不可删除，仅支持启用/停用、改名、调整上限与排序。
 */
export const BUILTIN_RADAR_SOURCE_IDS = new Set<string>([
  "src_weibo",
  "src_zhihu",
  "src_baidu",
  "src_douyin",
  "src_toutiao",
  "src_tieba",
  "src_bilibili",
  "src_v2ex",
  "src_github",
  "src_hn",
  "src_juejin",
  "src_rss_36kr",
  "src_rss_huxiu",
  "src_rss_sspai",
  "src_rss_linuxdo_top",
  "src_tophub_weibo",
  "src_twitter_apify",
  "src_smzdm",
  "src_thepaper",
  "src_rss_ithome",
  "src_rss_wallstreetcn",
]);

export function isBuiltinRadarSourceId(id: string): boolean {
  return BUILTIN_RADAR_SOURCE_IDS.has(id);
}

/** 校验自定义/新建采集源的 link / rss link（仅带 url 的源类型生效） */
export function validateRadarSourceUrl(kind: RadarKind, rawUrl: string | null | undefined): string | null {
  const needsUrl = kind === "rss" || kind === "tophub" || kind === "twitter" || kind === "reddit";
  const trimmed = rawUrl?.trim() ?? "";
  if (!needsUrl) {
    return null;
  }
  if (!trimmed) {
    if (kind === "rss") throw new Error("请输入合法的 RSS 链接（需以 http:// 或 https:// 开头）");
    if (kind === "tophub") throw new Error("请填写 Tophub 链接或节点 ID");
    if (kind === "twitter") throw new Error("请填写监控博主用户名或关键词");
    throw new Error("请填写目标 Subreddit 社区名");
  }
  if (kind === "rss") {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error("请输入合法的 RSS 链接（需以 http:// 或 https:// 开头）");
    }
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname) {
      throw new Error("请输入合法的 RSS 链接（需以 http:// 或 https:// 开头）");
    }
    return trimmed;
  }
  if (kind === "tophub") {
    if (/^https?:\/\//i.test(trimmed)) {
      let parsed: URL;
      try {
        parsed = new URL(trimmed);
      } catch {
        throw new Error("请输入合法的 Tophub 链接或纯节点 ID");
      }
      if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname) {
        throw new Error("请输入合法的 Tophub 链接或纯节点 ID");
      }
      return trimmed;
    }
    if (/^[\w-]+$/.test(trimmed)) {
      return trimmed;
    }
    throw new Error("Tophub 节点 ID 仅支持字母、数字、下划线与短横线，或填写完整 http(s):// 链接");
  }
  if (/[\r\n]/.test(trimmed)) {
    throw new Error("采集配置不能包含换行符");
  }
  return trimmed;
}

/**
 * 各来源类型的推荐最小刷新间隔（对标 newsnow 的分源 interval）。
 *
 * 目的不是「省流量」，而是避免用户连点「立即抓取」把 20 个源全部并发打一遍，
 * 触发微博/知乎/B站/百度的反爬风控。热榜类变化快给 5 分钟，
 * 快讯/资讯类给 10~15 分钟，社区/周榜类给 30 分钟。
 */
export function radarSourceIntervalMs(kind: string): number {
  switch (kind) {
    case "weibo":
    case "baidu":
    case "douyin":
    case "toutiao":
      return 5 * 60_000;
    case "zhihu":
    case "bilibili":
    case "tieba":
    case "thepaper":
    case "smzdm":
      return 10 * 60_000;
    case "juejin":
    case "v2ex":
    case "hackernews":
    case "github":
    case "rss":
    case "tophub":
      return 15 * 60_000;
    case "twitter":
    case "reddit":
      // Apify 按次计费，冷却放长
      return 30 * 60_000;
    default:
      return 10 * 60_000;
  }
}

/** 新装默认订阅源：国内四榜 + 几个消费类 RSS（03 §10.2）。 */
export const DEFAULT_RADAR_SOURCES: Array<{
  id: string;
  kind: RadarKind;
  name: string;
  url: string | null;
  category: string | null;
  fetchLimit: number;
  accountId: string | null;
  enabled?: boolean;
}> = [
  {
    id: "src_weibo",
    kind: "weibo",
    name: "微博热搜",
    url: null,
    category: "consumer-exposure",
    fetchLimit: 20,
    accountId: null,
  },
  {
    id: "src_zhihu",
    kind: "zhihu",
    name: "知乎热榜",
    url: null,
    category: "consumer-psychology",
    fetchLimit: 20,
    accountId: null,
  },
  {
    id: "src_baidu",
    kind: "baidu",
    name: "百度热搜",
    url: null,
    category: "daily-life-trends",
    fetchLimit: 20,
    accountId: null,
  },
  {
    id: "src_douyin",
    kind: "douyin",
    name: "抖音热榜",
    url: null,
    category: "short-video-trends",
    fetchLimit: 20,
    accountId: null,
  },
  {
    id: "src_toutiao",
    kind: "toutiao",
    name: "今日头条",
    url: null,
    category: "daily-life-trends",
    fetchLimit: 20,
    accountId: null,
  },
  {
    id: "src_tieba",
    kind: "tieba",
    name: "百度贴吧",
    url: null,
    category: "consumer-psychology",
    fetchLimit: 20,
    accountId: null,
  },
  {
    id: "src_bilibili",
    kind: "bilibili",
    name: "B站热搜",
    url: null,
    category: "short-video-trends",
    fetchLimit: 20,
    accountId: null,
  },
  {
    id: "src_v2ex",
    kind: "v2ex",
    name: "V2EX 热门",
    url: null,
    category: "consumer-psychology",
    fetchLimit: 10,
    accountId: null,
  },
  {
    id: "src_rss_huxiu",
    kind: "rss",
    name: "虎嗅精选 (RSS)",
    url: "https://rss.huxiu.com/",
    category: "industry-insights",
    fetchLimit: 15,
    accountId: null,
  },
  {
    id: "src_rss_sspai",
    kind: "rss",
    name: "少数派精选 (RSS)",
    url: "https://sspai.com/feed",
    category: "digital-lifestyle",
    fetchLimit: 15,
    accountId: null,
  },
  {
    id: "src_rss_linuxdo_top",
    kind: "rss",
    name: "LINUX DO 热门话题 (RSS)",
    url: "https://linuxdorss.longpink.com/top.xml",
    category: "tech-community",
    fetchLimit: 20,
    accountId: null,
  },
  {
    id: "src_tophub_weibo",
    kind: "tophub",
    name: "Tophub 微博热搜榜 (备选)",
    url: "https://tophub.today/n/KqndgxeLl9",
    category: "consumer-exposure",
    fetchLimit: 15,
    accountId: null,
  },
  {
    id: "src_twitter_apify",
    kind: "twitter",
    name: "Twitter/X 出海前沿 (Apify)",
    url: "paulg,levelsio,sama",
    category: "tech-frontier",
    fetchLimit: 10,
    accountId: null,
    enabled: false,
  },
  // —— 对标 newsnow 补充的源（均已实测可直连，见 fetchers.ts 注释）——
  {
    id: "src_smzdm",
    kind: "smzdm",
    name: "什么值得买 · 今日热门",
    url: null,
    category: "consumer-exposure",
    fetchLimit: 20,
    accountId: null,
  },
  {
    id: "src_thepaper",
    kind: "thepaper",
    name: "澎湃新闻热榜",
    url: null,
    category: "industry-insights",
    fetchLimit: 20,
    accountId: null,
  },
  {
    id: "src_rss_ithome",
    kind: "rss",
    name: "IT之家 (RSS)",
    url: "https://www.ithome.com/rss/",
    category: "digital-lifestyle",
    fetchLimit: 15,
    accountId: null,
  },
  {
    id: "src_rss_wallstreetcn",
    kind: "rss",
    name: "华尔街见闻 (RSS)",
    url: "https://dedicated.wallstreetcn.com/rss.xml",
    category: "industry-insights",
    fetchLimit: 15,
    accountId: null,
  },
];

/** 补背景的区块定义（前端用来显示顺序与标题）。 */
export function radarEnrichBlocks(accountKey: AccountKey, platform?: string) {
  const profile = resolveEnrichProfile(accountKey, platform);
  return profile.blocks.map((b) => ({ id: b.id, title: b.title, required: b.required }));
}

export type SourceReportEntry = {
  id: string;
  name: string;
  kind: RadarKind;
  status: "success" | "empty" | "failure" | "skipped";
  count: number;
  error: string | null;
};

export type RunRadarResult = {
  runId: string;
  status: "success" | "partial_failure" | "failure";
  fetched: number;
  afterUrlDedup: number;
  afterTopicDedup: number;
  scored: number;
  /** 本轮新过门槛的 */
  passed: number;
  /** 含历史已过门槛的总数 */
  totalPassed: number;
  sources: SourceReportEntry[];
  threshold: number;
  /** 打分失败的条数（模型不可用时不会中断整轮，但要看得到） */
  scoreFailures: number;
  /** 补背景失败的条数 */
  enrichFailures: number;
  error: string | null;
};

const KEY_THRESHOLD = (slug: string) => `radar.threshold.${slug}`;
const KEY_ENABLED = (slug: string) => `radar.enabled.${slug}`;

/** 每个账号单独的门槛（03 §10.3「门槛：每个账号单独设置」）。 */
export function readRadarThreshold(db: Db, accountKey: AccountKey): number {
  const slug = resolveAccount(db, accountKey).slug;
  const row = db
    .select()
    .from(sqliteSettings)
    .where(eq(sqliteSettings.key, KEY_THRESHOLD(slug)))
    .get();
  const n = Number(row?.value);
  return Number.isFinite(n) ? n : 6.5;
}

export function writeRadarThreshold(db: Db, accountKey: AccountKey, value: number) {
  const slug = resolveAccount(db, accountKey).slug;
  const key = KEY_THRESHOLD(slug);
  const v = String(Math.max(0, Math.min(10, value)));
  db.insert(sqliteSettings)
    .values({ key, value: v })
    .onConflictDoUpdate({
      target: sqliteSettings.key,
      set: { value: v, updatedAt: new Date().toISOString() },
    })
    .run();
}

export function readRadarEnabled(db: Db, accountKey: AccountKey): boolean {
  const slug = resolveAccount(db, accountKey).slug;
  const row = db
    .select()
    .from(sqliteSettings)
    .where(eq(sqliteSettings.key, KEY_ENABLED(slug)))
    .get();
  return row?.value !== "0";
}

export function writeRadarEnabled(db: Db, accountKey: AccountKey, enabled: boolean) {
  const slug = resolveAccount(db, accountKey).slug;
  const key = KEY_ENABLED(slug);
  const v = enabled ? "1" : "0";
  db.insert(sqliteSettings)
    .values({ key, value: v })
    .onConflictDoUpdate({
      target: sqliteSettings.key,
      set: { value: v, updatedAt: new Date().toISOString() },
    })
    .run();
}

// settings 表在 db 包中，这里直接引用避免与 core/settings.ts 的名字冲突
import { settings as sqliteSettings } from "@ws/db";

/** 首次使用时写入默认订阅源。 */
/**
 * 补齐默认订阅源。
 *
 * 按 id 逐个补，而不是「库非空就整体跳过」——否则老库新增默认源后永远拿不到，
 * 用户只能手动加。已存在的源完全不碰（用户改过的 name/limit/enabled 要保留）。
 */
export function listRadarSources(db: Db) {
  return db
    .select()
    .from(radarSources)
    .orderBy(asc(radarSources.sortOrder), asc(radarSources.createdAt), asc(radarSources.id))
    .all()
    .map((row) => ({
      ...row,
      isBuiltin: Boolean(row.isBuiltin || isBuiltinRadarSourceId(row.id)),
    }));
}

/**
 * 补齐默认订阅源。
 *
 * 按 id 逐个补，而不是「库非空就整体跳过」——否则老库新增默认源后永远拿不到，
 * 用户只能手动加。已存在的源完全不碰（用户改过的 name/limit/enabled 要保留）。
 * 若老库所有行的 sortOrder 全为 0（刚迁移上来），则按当前默认/创建时间顺次分配初始序号。
 */
export function ensureRadarSources(db: Db) {
  const existing = db
    .select()
    .from(radarSources)
    .orderBy(asc(radarSources.sortOrder), asc(radarSources.createdAt), asc(radarSources.id))
    .all();
  const have = new Set(existing.map((s) => s.id));
  const defaultIdxMap = new Map(DEFAULT_RADAR_SOURCES.map((s, idx) => [s.id, idx]));

  // 确保所有已知内置源的 is_builtin 标志在数据库里落库一致
  for (const s of existing) {
    if (isBuiltinRadarSourceId(s.id) && !s.isBuiltin) {
      db.update(radarSources)
        .set({ isBuiltin: true })
        .where(eq(radarSources.id, s.id))
        .run();
    }
  }

  // 如果已有条目全部是迁移默认 0 且不止 1 条，先为老数据赋一轮稳定的初始 sortOrder
  const allZero = existing.length > 1 && existing.every((s) => s.sortOrder === 0);
  if (allZero) {
    const orderedExisting = [...existing].sort((a, b) => {
      const ia = defaultIdxMap.get(a.id) ?? 1000;
      const ib = defaultIdxMap.get(b.id) ?? 1000;
      if (ia !== ib) return ia - ib;
      return a.createdAt.localeCompare(b.createdAt);
    });
    orderedExisting.forEach((s, idx) => {
      db.update(radarSources)
        .set({ sortOrder: idx })
        .where(eq(radarSources.id, s.id))
        .run();
    });
  }

  let nextOrder =
    existing.length === 0
      ? 0
      : allZero
        ? existing.length
        : Math.max(...existing.map((s) => s.sortOrder)) + 1;

  for (const s of DEFAULT_RADAR_SOURCES) {
    if (have.has(s.id)) continue;
    db.insert(radarSources)
      .values({
        id: s.id,
        kind: s.kind,
        name: s.name,
        url: s.url,
        accountId: s.accountId,
        isBuiltin: true,
        enabled: s.enabled ?? true,
        sortOrder: nextOrder++,
        fetchLimit: s.fetchLimit,
        category: s.category,
      })
      .run();
  }
  return listRadarSources(db);
}

/**
 * 持久化更新采集源的展示与抓取优先级排序。
 * 传参 ids 为期望的新顺序；未包含在 ids 中的边缘项顺次追加在末尾。
 */
export function reorderRadarSources(db: Db, orderedIds: string[]) {
  const existing = listRadarSources(db);
  const byId = new Map(existing.map((s) => [s.id, s]));
  const seen = new Set<string>();
  const finalOrder: string[] = [];

  for (const id of orderedIds) {
    if (!byId.has(id) || seen.has(id)) continue;
    seen.add(id);
    finalOrder.push(id);
  }
  for (const s of existing) {
    if (!seen.has(s.id)) finalOrder.push(s.id);
  }

  const now = new Date().toISOString();
  db.transaction((tx) => {
    finalOrder.forEach((id, idx) => {
      tx.update(radarSources)
        .set({ sortOrder: idx, updatedAt: now })
        .where(eq(radarSources.id, id))
        .run();
    });
  });

  return listRadarSources(db);
}

export function upsertRadarSource(
  db: Db,
  opts: {
    id?: string;
    kind: RadarKind;
    name: string;
    url?: string | null;
    category?: string | null;
    fetchLimit?: number;
    enabled?: boolean;
    accountId?: string | null;
  },
) {
  const cleanName = opts.name.trim();
  if (!cleanName) {
    throw new Error("来源名称不能为空");
  }
  const id = opts.id ?? `src_${crypto.randomUUID().slice(0, 8)}`;
  const existing = db.select().from(radarSources).where(eq(radarSources.id, id)).get();
  if (existing) {
    const builtin = Boolean(existing.isBuiltin || isBuiltinRadarSourceId(existing.id));
    if (builtin) {
      // 系统内置源不可修改 link / rss link（url）：若显式传入了与原值不同的 url，直接拒绝
      if (opts.url !== undefined) {
        const incoming = opts.url === null ? null : opts.url.trim();
        const current = existing.url ?? null;
        if (incoming !== current) {
          throw new Error("系统内置采集源不允许修改 link 或 RSS 链接");
        }
      }
    }
    const nextUrl = builtin
      ? existing.url
      : opts.url !== undefined
        ? validateRadarSourceUrl(existing.kind as RadarKind, opts.url)
        : existing.url;

    db.update(radarSources)
      .set({
        name: cleanName,
        url: nextUrl,
        isBuiltin: builtin,
        category: opts.category ?? existing.category,
        fetchLimit: opts.fetchLimit ?? existing.fetchLimit,
        enabled: opts.enabled ?? existing.enabled,
        accountId: opts.accountId !== undefined ? opts.accountId : existing.accountId,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(radarSources.id, id))
      .run();
    const row = db.select().from(radarSources).where(eq(radarSources.id, id)).get()!;
    return { ...row, isBuiltin: Boolean(row.isBuiltin || isBuiltinRadarSourceId(row.id)) };
  }

  const validUrl = validateRadarSourceUrl(opts.kind, opts.url);
  const builtin = isBuiltinRadarSourceId(id);
  const all = listRadarSources(db);
  const nextOrder = all.length > 0 ? Math.max(...all.map((s) => s.sortOrder)) + 1 : 0;
  db.insert(radarSources)
    .values({
      id,
      kind: opts.kind,
      name: cleanName,
      url: validUrl,
      accountId: opts.accountId ?? null,
      isBuiltin: builtin,
      enabled: opts.enabled ?? true,
      sortOrder: nextOrder,
      fetchLimit: opts.fetchLimit ?? 20,
      category: opts.category ?? null,
    })
    .run();
  const row = db.select().from(radarSources).where(eq(radarSources.id, id)).get()!;
  return { ...row, isBuiltin: Boolean(row.isBuiltin || isBuiltinRadarSourceId(row.id)) };
}

export function deleteRadarSource(db: Db, id: string) {
  const existing = db.select().from(radarSources).where(eq(radarSources.id, id)).get();
  if (!existing) return;
  if (existing.isBuiltin || isBuiltinRadarSourceId(existing.id)) {
    throw new Error("系统内置采集源不允许删除，如需关闭请改为停用");
  }
  db.delete(radarSources).where(eq(radarSources.id, id)).run();
}

/** 当前账号可用的源：未限定账号的 + 限定到本账号的（按 sortOrder 升序）。 */
function sourcesForAccount(db: Db, accountId: string) {
  return listRadarSources(db).filter((s) => !s.accountId || s.accountId === accountId);
}

/**
 * 跑一轮抓取。
 * @param opts.score 是否打分（false 时只采集，用于测源）
 */
export async function runRadar(
  db: Db,
  opts: {
    accountKey: AccountKey;
    gateway: GatewayConfig;
    route: ModelRoute;
    score?: boolean;
    /** 只跑指定源，用于单个源排障 */
    onlySourceIds?: string[];
    /** 抓取上限覆盖，调试用 */
    maxItemsPerSource?: number;
    /** 并发打分数量 */
    concurrency?: number;
    /** 是否给过门槛的条目补背景（默认 true） */
    enrich?: boolean;
    /**
     * 是否遵守源级最小刷新间隔（默认 true）。
     * 全量/定时抓取走 true：冷却内的源直接跳过，避免连点打爆目标站；
     * 单卡「仅刷新该源」走 false：用户明确要求强制拉新。
     */
    respectInterval?: boolean;
  },
): Promise<RunRadarResult> {
  const acct = resolveAccount(db, opts.accountKey);
  const accountId = acct.id;
  ensureRadarSources(db);
  const threshold = readRadarThreshold(db, acct.slug);
  const runId = `run_${crypto.randomUUID().slice(0, 10)}`;
  const startedAt = new Date().toISOString();

  db.insert(radarRuns)
    .values({
      id: runId,
      accountId,
      startedAt,
      status: "running",
    })
    .run();

  const sources = sourcesForAccount(db, accountId).filter((s) =>
    opts.onlySourceIds?.length ? opts.onlySourceIds.includes(s.id) : s.enabled,
  );

  if (!sources.length) {
    const errorMsg = opts.onlySourceIds?.length ? "未找到指定的订阅源" : "没有启用的订阅源";
    db.update(radarRuns)
      .set({
        status: "failure",
        finishedAt: new Date().toISOString(),
        error: errorMsg,
      })
      .where(eq(radarRuns.id, runId))
      .run();
    return {
      runId,
      status: "failure",
      fetched: 0,
      afterUrlDedup: 0,
      afterTopicDedup: 0,
      scored: 0,
      passed: 0,
      totalPassed: 0,
      sources: [],
      threshold,
      scoreFailures: 0,
      enrichFailures: 0,
      error: errorMsg,
    };
  }

  // 1. 并发抓取；单源失败不影响其他源
  const apifyTokenRow = db
    .select()
    .from(sqliteSettings)
    .where(eq(sqliteSettings.key, "source.apify.token"))
    .get();
  const apifyToken = apifyTokenRow?.value?.trim() || process.env.APIFY_TOKEN?.trim() || "";

  const reports: SourceReportEntry[] = [];
  const tagged: TaggedItem[] = [];
  const respectInterval = opts.respectInterval !== false;
  // 老条目刷新与入库共用同一个时间戳，避免同一轮内出现两种 fetchedAt
  const nowIso = new Date().toISOString();

  // 源级冷却：距上次成功抓取不足该类型的最小间隔，就跳过（记 skipped），
  // 避免用户连点「立即抓取」把全部源并发打一遍触发反爬。
  const nowMs = Date.now();
  const skippedSources = sources.filter((s) => {
    if (!respectInterval) return false;
    if (!s.lastRunAt || s.lastStatus !== "success") return false;
    const last = Date.parse(s.lastRunAt);
    if (!Number.isFinite(last)) return false;
    return nowMs - last < radarSourceIntervalMs(s.kind);
  });
  const skippedIds = new Set(skippedSources.map((s) => s.id));
  for (const s of skippedSources) {
    reports.push({
      id: s.id,
      name: s.name,
      kind: s.kind as RadarKind,
      status: "skipped",
      count: 0,
      error: null,
    });
  }

  const results = await Promise.all(
    sources
      .filter((s) => !skippedIds.has(s.id))
      .map(async (s) => {
        const limit = opts.maxItemsPerSource ?? s.fetchLimit;
        const r = await fetchOneSource({
          kind: s.kind as RadarKind,
          name: s.name,
          url: s.url,
          limit,
          apifyToken,
        });
        return { source: s, result: r };
      }),
  );

  for (const { source, result } of results) {
    reports.push({
      id: source.id,
      name: source.name,
      kind: source.kind as RadarKind,
      status: result.status,
      count: result.items.length,
      error: result.error,
    });
    db.update(radarSources)
      .set({
        lastRunAt: new Date().toISOString(),
        lastStatus: result.status,
        lastError: result.error,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(radarSources.id, source.id))
      .run();

    for (const item of result.items) {
      tagged.push({
        ...item,
        kind: source.kind as RadarKind,
        sourceName: source.name,
        category: source.category,
      });
    }
  }

  const fetched = tagged.length;

  // 2. 两层去重合并
  const dedup = dedupeAndMerge(tagged);

  // 3. 过滤：已存在的条目（同账号同 url 或同标题）不重复入库，也不重复打分
  const existingRows = db
    .select()
    .from(radarItems)
    .where(eq(radarItems.accountId, accountId))
    .all();
  const byUrl = new Map<string, (typeof existingRows)[number]>();
  const byTitle = new Map<string, (typeof existingRows)[number]>();
  for (const r of existingRows) {
    if (r.url) byUrl.set(r.url, r);
    byTitle.set(r.title, r);
  }

  // 本轮内已经打过分但没入库的条目（例如上一轮已存在）也算重复
  const fresh = dedup.afterTitle.filter(
    (i) => !byUrl.has(i.url) && !byTitle.has(i.title),
  );

  // 3.1 老条目刷新：同一热点再次上榜时，把最新排名/热度写回去并算出排名变动。
  // 不这样做的话，老条目的 rank/heat 会永远停在第一次抓到的静态快照，
  // 榜单上看不出「正在蹿升」或「热度已退」，是热点广场最影响判断的隐性缺陷。
  let rankUpdated = 0;
  for (const item of dedup.afterTitle) {
    const hit = byUrl.get(item.url) ?? byTitle.get(item.title);
    if (!hit) continue;
    const nextRank = item.rank;
    const prevRank = hit.rank;
    const diff =
      prevRank != null && nextRank != null && prevRank !== nextRank ? prevRank - nextRank : 0;
    const rankChanged = prevRank !== nextRank;
    const heatChanged = (hit.heat ?? null) !== (item.heat ?? null);
    const excerptChanged = (hit.excerpt ?? null) !== (item.excerpt ?? null);
    if (!rankChanged && !heatChanged && !excerptChanged) continue;
    rankUpdated += 1;
    db.update(radarItems)
      .set({
        rank: nextRank,
        rankDiff: diff,
        heat: item.heat,
        excerpt: item.excerpt,
        fetchedAt: nowIso,
        updatedAt: nowIso,
      })
      .where(eq(radarItems.id, hit.id))
      .run();
  }
  // 本轮去重合并后的总事件数（含已存在、不再重复打分的）
  const eventsAfterTopicDedup = dedup.afterTitle.length;

  // 已入库条目里，本轮又出现且已过门槛的数量。
  // 不计入 passed 的话，第二轮开始永远是 0——「过门槛 1 个」会突然变「0 个」。
  const existingPassed = existingRows.filter(
    (r) => r.score != null && r.score >= threshold && r.status !== "ignored",
  ).length;

  // 4. 打分
  let scoreFailures = 0;
  const shouldScore = opts.score !== false;
  const finalItems: Array<{
    merged: (typeof fresh)[number];
    scored: Awaited<ReturnType<typeof scoreRadarItem>> | null;
  }> = [];

  if (shouldScore) {
    const concurrency = Math.max(1, Math.min(opts.concurrency ?? 4, 8));
    let cursor = 0;
    const worker = async () => {
      for (;;) {
        const idx = cursor++;
        if (idx >= fresh.length) return;
        const item = fresh[idx]!;
        try {
          const scored = await scoreRadarItem(opts.gateway, opts.route, {
            accountKey: acct.slug,
            platform: acct.platform,
            accountName: acct.name,
            accountDescription: acct.description,
            item: {
              title: item.title,
              sourceName: item.sourceName,
              rank: item.rank,
              heat: item.heat,
              excerpt: item.excerpt,
              category: item.category,
            },
          });
          finalItems[idx] = { merged: item, scored };
        } catch {
          scoreFailures += 1;
          finalItems[idx] = { merged: item, scored: null };
        }
      }
    };
    await Promise.all(Array.from({ length: concurrency }, () => worker()));

    // 评分消耗汇总：整轮一次落一条，避免 300+ 条热点逐条膨胀 agent_runs
    if (finalItems.some((f) => f.scored)) {
      let radarInput = 0;
      let radarOutput = 0;
      let radarModel = "";
      for (const fi of finalItems) {
        if (fi.scored?.usage) {
          radarInput += fi.scored.usage.inputTokens;
          radarOutput += fi.scored.usage.outputTokens;
          if (!radarModel && fi.scored.modelId) radarModel = fi.scored.modelId;
        }
      }
      recordAgentRun(db, {
        agent: "radar",
        stage: "score",
        status: "done",
        modelId: radarModel || null,
        inputTokens: radarInput || null,
        outputTokens: radarOutput || null,
        costUsd: null,
        note: `评分 ${finalItems.filter((f) => f.scored).length} 条 · 失败 ${scoreFailures} · 并发 ${concurrency}`,
        title: `热点评分 ${acct.slug}`,
      });
    }
  } else {
    fresh.forEach((merged, idx) => {
      finalItems[idx] = { merged, scored: null };
    });
  }

  // 5. 补背景：只对过门槛的条目跑，避免把模型调用撒在噪音上
  let enrichFailures = 0;
  const enrichResults = new Map<string, Awaited<ReturnType<typeof enrichRadarItem>>>();
  if (shouldScore && opts.enrich !== false) {
    const toEnrich = finalItems
      .map((e, idx) => ({ e, idx }))
      .filter(({ e }) => e?.scored && e.scored.score >= threshold);

    const enrichConcurrency = Math.max(1, Math.min(opts.concurrency ?? 4, 4));
    let eCursor = 0;
    const enrichWorker = async () => {
      for (;;) {
        const at = eCursor++;
        if (at >= toEnrich.length) return;
        const { e, idx } = toEnrich[at]!;
        if (!e?.scored) return;
        try {
          const r = await enrichRadarItem(opts.gateway, opts.route, {
            accountKey: acct.slug,
            platform: acct.platform,
            accountName: acct.name,
            accountDescription: acct.description,
            item: {
              title: e.merged.title,
              sourceName: e.merged.sourceName,
              summary: e.scored.summary,
              excerpt: e.merged.excerpt,
              angles: e.scored.angles,
              tags: e.scored.tags,
              heat: e.merged.heat,
              rank: e.merged.rank,
            },
          });
          enrichResults.set(String(idx), r);
        } catch {
          enrichFailures += 1;
        }
      }
    };
    await Promise.all(Array.from({ length: enrichConcurrency }, () => enrichWorker()));
  }

  // 6. 入库
  const now = new Date().toISOString();
  let passed = 0;
  let inserted = 0;

  for (let idx = 0; idx < finalItems.length; idx += 1) {
    const entry = finalItems[idx];
    if (!entry) continue;
    const { merged, scored } = entry;
    if (scored && scored.score >= threshold) passed += 1;
    const enriched = enrichResults.get(String(idx));

    const id = `radar_${crypto.randomUUID().slice(0, 12)}`;
    try {
      db.insert(radarItems)
        .values({
          id,
          accountId,
          sourceKind: merged.kind,
          sourceName: merged.sourceName,
          title: merged.title,
          url: merged.url,
          excerpt: merged.excerpt,
          rank: merged.rank,
          heat: merged.heat,
          category: merged.category,
          mergedSources: JSON.stringify(merged.mergedSources),
          score: scored?.score ?? null,
          scoreParts: JSON.stringify(scored?.parts ?? {}),
          scoreReason: scored?.reason ?? null,
          summary: scored?.summary ?? null,
          tags: JSON.stringify(scored?.tags ?? []),
          angles: JSON.stringify(scored?.angles ?? []),
          enrichment: JSON.stringify(enriched?.blocks ?? {}),
          risk: scored?.risk ?? "none",
          fetchedAt: now,
          publishedAt: now,
          status: "new",
        })
        .run();
      inserted += 1;
    } catch {
      // 唯一索引冲突说明已存在，跳过
    }
  }

  const anyFailure = reports.some((r) => r.status === "failure");
  const anySuccess = reports.some((r) => r.status === "success");
  const status: RunRadarResult["status"] = anyFailure
    ? anySuccess
      ? "partial_failure"
      : "failure"
    : "success";

  db.update(radarRuns)
    .set({
      status,
      finishedAt: new Date().toISOString(),
      fetched,
      afterUrlDedup: dedup.afterUrl.length,
      afterTopicDedup: eventsAfterTopicDedup,
      scored: shouldScore ? fresh.length - scoreFailures : 0,
      // 本轮新过的 + 之前已过门槛仍在列表里的，避免第二轮显示成 0
      passed: passed + existingPassed,
      sourceReport: JSON.stringify(reports),
    })
    .where(eq(radarRuns.id, runId))
    .run();

  return {
    runId,
    status,
    fetched,
    afterUrlDedup: dedup.afterUrl.length,
    afterTopicDedup: eventsAfterTopicDedup,
    scored: shouldScore ? fresh.length - scoreFailures : 0,
    /** 本轮新过门槛的 */
    passed,
    /** 加上历史已过门槛的，给简报行用 */
    totalPassed: passed + existingPassed,
    sources: reports,
    threshold,
    scoreFailures,
    enrichFailures,
    error: anyFailure && !anySuccess ? (reports.find((r) => r.error)?.error ?? null) : null,
  };
}

/**
 * 给已入库的条目补背景（列表里手动触发，或历史条目补漏）。
 * 不重新打分，只补 enrichment。
 */
export async function enrichExistingRadarItem(
  db: Db,
  opts: {
    itemId: string;
    accountKey: AccountKey;
    gateway: GatewayConfig;
    route: ModelRoute;
  },
): Promise<{ ok: boolean; blocks: Record<string, { title: string; content: string }> }> {
  const row = db.select().from(radarItems).where(eq(radarItems.id, opts.itemId)).get();
  if (!row) throw new Error("热点条目不存在");
  const acct = resolveAccount(db, opts.accountKey);

  const r = await enrichRadarItem(opts.gateway, opts.route, {
    accountKey: acct.slug,
    platform: acct.platform,
    accountName: acct.name,
    accountDescription: acct.description,
    item: {
      title: row.title,
      sourceName: row.sourceName,
      summary: row.summary,
      excerpt: row.excerpt,
      angles: parseJson<string[]>(row.angles, []),
      tags: parseJson<string[]>(row.tags, []),
      heat: row.heat,
      rank: row.rank,
    },
  });

  db.update(radarItems)
    .set({ enrichment: JSON.stringify(r.blocks), updatedAt: new Date().toISOString() })
    .where(eq(radarItems.id, opts.itemId))
    .run();

  return { ok: true, blocks: r.blocks };
}

/**
 * 按需单条打分（全量热榜 + 按需打分模式）：
 * 抓取阶段跳过全量 LLM 打分，仅在用户点击「分析选题」或主动评估时调用模型。
 */
export async function scoreExistingRadarItem(
  db: Db,
  opts: {
    itemId: string;
    accountKey: AccountKey;
    gateway: GatewayConfig;
    route: ModelRoute;
    enrich?: boolean;
  },
): Promise<{ ok: boolean; item: RadarItemDto }> {
  const row = db.select().from(radarItems).where(eq(radarItems.id, opts.itemId)).get();
  if (!row) throw new Error("热点条目不存在");
  const acct = resolveAccount(db, opts.accountKey);

  const scored = await scoreRadarItem(opts.gateway, opts.route, {
    accountKey: acct.slug,
    platform: acct.platform,
    accountName: acct.name,
    accountDescription: acct.description,
    item: {
      title: row.title,
      sourceName: row.sourceName,
      rank: row.rank,
      heat: row.heat,
      excerpt: row.excerpt,
      category: row.category,
    },
  });

  let enrichmentJson = row.enrichment;
  const threshold = readRadarThreshold(db, acct.slug);
  if (opts.enrich && scored.score >= threshold) {
    try {
      const enriched = await enrichRadarItem(opts.gateway, opts.route, {
        accountKey: acct.slug,
        platform: acct.platform,
        accountName: acct.name,
        accountDescription: acct.description,
        item: {
          title: row.title,
          sourceName: row.sourceName,
          summary: scored.summary,
          excerpt: row.excerpt,
          angles: scored.angles,
          tags: scored.tags,
          heat: row.heat,
          rank: row.rank,
        },
      });
      enrichmentJson = JSON.stringify(enriched.blocks);
    } catch {
      /* 补背景失败不阻断打分结果落库 */
    }
  }

  const now = new Date().toISOString();
  db.update(radarItems)
    .set({
      score: scored.score,
      scoreParts: JSON.stringify(scored.parts),
      scoreReason: scored.reason,
      summary: scored.summary,
      tags: JSON.stringify(scored.tags),
      angles: JSON.stringify(scored.angles),
      risk: scored.risk,
      enrichment: enrichmentJson,
      updatedAt: now,
    })
    .where(eq(radarItems.id, opts.itemId))
    .run();

  const updated = db.select().from(radarItems).where(eq(radarItems.id, opts.itemId)).get()!;
  return { ok: true, item: toRadarDto(updated) };
}

/**
 * 批量按需评估未打分热点（供「选题灵感库」主动触发，控制单次上限避免 Token 暴涨）。
 */
export async function scorePendingRadarItems(
  db: Db,
  opts: {
    accountKey: AccountKey;
    gateway: GatewayConfig;
    route: ModelRoute;
    limit?: number;
    concurrency?: number;
  },
): Promise<{
  totalPending: number;
  attempted: number;
  scored: number;
  failed: number;
  passed: number;
}> {
  const acct = resolveAccount(db, opts.accountKey);
  const accountId = acct.id;
  const threshold = readRadarThreshold(db, acct.slug);
  const pending = db
    .select()
    .from(radarItems)
    .where(and(eq(radarItems.accountId, accountId), isNull(radarItems.score)))
    .orderBy(desc(radarItems.fetchedAt))
    .all()
    .filter((r) => r.status !== "ignored");

  const totalPending = pending.length;
  const batch = pending.slice(0, Math.max(1, Math.min(opts.limit ?? 15, 30)));
  if (!batch.length) {
    return { totalPending: 0, attempted: 0, scored: 0, failed: 0, passed: 0 };
  }

  let scoredCount = 0;
  let failedCount = 0;
  let passedCount = 0;
  let cursor = 0;
  const concurrency = Math.max(1, Math.min(opts.concurrency ?? 4, 6));

  const worker = async () => {
    for (;;) {
      const idx = cursor++;
      if (idx >= batch.length) return;
      const row = batch[idx]!;
      try {
        const scored = await scoreRadarItem(opts.gateway, opts.route, {
          accountKey: acct.slug,
          platform: acct.platform,
          accountName: acct.name,
          accountDescription: acct.description,
          item: {
            title: row.title,
            sourceName: row.sourceName,
            rank: row.rank,
            heat: row.heat,
            excerpt: row.excerpt,
            category: row.category,
          },
        });
        db.update(radarItems)
          .set({
            score: scored.score,
            scoreParts: JSON.stringify(scored.parts),
            scoreReason: scored.reason,
            summary: scored.summary,
            tags: JSON.stringify(scored.tags),
            angles: JSON.stringify(scored.angles),
            risk: scored.risk,
            updatedAt: new Date().toISOString(),
          })
          .where(eq(radarItems.id, row.id))
          .run();
        scoredCount += 1;
        if (scored.score >= threshold) passedCount += 1;
      } catch {
        failedCount += 1;
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return {
    totalPending,
    attempted: batch.length,
    scored: scoredCount,
    failed: failedCount,
    passed: passedCount,
  };
}

/** 雷达列表查询参数。 */
export type RadarListFilter = {
  accountKey: AccountKey;
  /** L1：按工作空间查询。传了它就不再只查单个账号，0 账号空间返回空 */
  workspaceId?: string | null;
  /** 默认只返回过门槛的；true 时连门槛以下一起返回 */
  includeBelowThreshold?: boolean;
  /** 包含已忽略 */
  includeIgnored?: boolean;
  limit?: number;
};

export type RadarItemDto = {
  id: string;
  title: string;
  url: string | null;
  sourceKind: string;
  sourceName: string;
  rank: number | null;
  /** 排名变动：正=上升、负=下降、0/null=无变化（对标 newsnow 的 diff 浮标） */
  rankDiff: number | null;
  heat: string | null;
  excerpt: string | null;
  category: string | null;
  mergedSources: Array<{ kind: string; name: string; rank: number | null; url: string }>;
  score: number | null;
  scoreParts: { relevance?: number; freshness?: number; extendability?: number };
  scoreReason: string | null;
  summary: string | null;
  tags: string[];
  angles: string[];
  /** 补背景区块：{blockId: {title, content}}，按配置顺序（03 §10.3） */
  enrichment: Record<string, { title: string; content: string }>;
  risk: string;
  starred: boolean;
  fetchedAt: string;
  status: string;
  topicId: string | null;
  /** 新路径使用 projectId 关联项目；历史 contentId 不再读取旧表。 */
  contentId: string | null;
  projectId: string | null;
  workId: string | null;
};

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function toRadarDto(row: typeof radarItems.$inferSelect): RadarItemDto {
  return {
    id: row.id,
    title: row.title,
    url: row.url,
    sourceKind: row.sourceKind,
    sourceName: row.sourceName,
    rank: row.rank,
    rankDiff: row.rankDiff ?? null,
    heat: row.heat,
    excerpt: row.excerpt,
    category: row.category,
    mergedSources: parseJson(row.mergedSources, []),
    score: row.score,
    scoreParts: parseJson(row.scoreParts, {}),
    scoreReason: row.scoreReason,
    summary: row.summary,
    tags: parseJson<string[]>(row.tags, []),
    angles: parseJson<string[]>(row.angles, []),
    enrichment: parseJson<Record<string, { title: string; content: string }>>(
      row.enrichment,
      {},
    ),
    risk: row.risk,
    starred: row.starred,
    fetchedAt: row.fetchedAt,
    status: row.status,
    topicId: row.topicId,
    contentId: null,
    projectId: row.projectId,
    workId: null,
  };
}

export function listRadarItems(
  db: Db,
  filter: RadarListFilter,
): { items: RadarItemDto[]; threshold: number; total: number; passed: number } {
  const acct = resolveAccount(db, filter.accountKey);
  const threshold = readRadarThreshold(db, acct.slug);
  /* L1：按工作空间查询；未传 workspaceId 时沿用单账号 */
  const scopeIds = filter.workspaceId
    ? db
        .select({ id: accounts.id })
        .from(accounts)
        .where(eq(accounts.workspaceId, filter.workspaceId))
        .all()
        .map((r) => r.id)
    : [acct.id];
  if (scopeIds.length === 0) return { items: [], threshold, total: 0, passed: 0 };
  const itemsWhere =
    scopeIds.length > 1
      ? inArray(radarItems.accountId, scopeIds)
      : eq(radarItems.accountId, scopeIds[0]!);
  const today = new Date().toISOString().slice(0, 10);

  // 排序：最新批次优先，同批次内高分优先。
  //
  // 为什么不能只按 score 排：按需打分模式下新抓的条目 score 为 null，
  // SQLite 的 DESC 会把 NULL 排到最后，结果是「今天刚抓的热榜」全被
  // 三天前的旧条目压在下面，卡片头显示「3天前」——热点广场反而看不到热点。
  // 按 fetchedAt 倒序后，正在榜上的条目（含被刷新过时间的）自然排在前面，
  // 已落榜的老条目沉底。
  const rows = db
    .select()
    .from(radarItems)
    .where(itemsWhere)
    .orderBy(desc(radarItems.fetchedAt), desc(radarItems.score))
    .all()
    // 忽略的当天不再出现（03 §10.3「忽略：当天不再出现同一事件」）
    // 但收藏过的不受忽略影响：用户主动标的，就该一直能看到
    .filter((r) => {
      if (r.status === "ignored" && !r.starred) {
        if (!filter.includeIgnored) return false;
        if (r.ignoredOn === today) return false;
      }
      return true;
    })
    .filter((r) => {
      // 收藏项不受门槛过滤
      if (r.starred) return true;
      if (filter.includeBelowThreshold) return true;
      // 未打分的数据（score 为 null）视为最新待评估条目，默认直接放行展示，避免新抓取源被假死隐藏
      return r.score === null || r.score >= threshold;
    });

  const all = db.select().from(radarItems).where(itemsWhere).all();
  const passedCount = all.filter((r) => r.score != null && r.score >= threshold).length;

  const limit = Math.min(filter.limit ?? 60, 500);

  // 按源保底切片：数据源从 17 个扩到 20+ 后，单纯 `slice(0, limit)` 会让
  // 排在靠后的源整卡消失（总分高、条数多的源把额度吃满）。所以先保证每个
  // 出现过的源都有条数，再按原有「分数 + 时间」顺序填充剩余额度。
  const bySource = new Map<string, typeof rows>();
  for (const r of rows) {
    const list = bySource.get(r.sourceName);
    if (list) list.push(r);
    else bySource.set(r.sourceName, [r]);
  }
  const quota = Math.max(1, Math.floor(limit / Math.max(1, bySource.size)));
  const picked = new Set<string>();
  for (const list of bySource.values()) {
    for (const r of list.slice(0, quota)) picked.add(r.id);
  }
  const ordered: typeof rows = [];
  for (const r of rows) {
    if (ordered.length >= limit) break;
    if (picked.has(r.id)) ordered.push(r);
  }
  // 保底之后若还有剩余额度（源少条少），按原顺序补齐
  if (ordered.length < limit) {
    for (const r of rows) {
      if (ordered.length >= limit) break;
      if (!picked.has(r.id)) ordered.push(r);
    }
  }

  const workIdByProject = new Map<string, string>();
  const projectIds = Array.from(new Set(ordered.map((r) => r.projectId).filter((id): id is string => Boolean(id))));
  if (projectIds.length > 0) {
    for (const work of db.select().from(contentWorks).where(inArray(contentWorks.projectId, projectIds)).orderBy(contentWorks.createdAt).all()) {
      if (!workIdByProject.has(work.projectId)) workIdByProject.set(work.projectId, work.id);
    }
  }

  return {
    items: ordered.map((row) => ({ ...toRadarDto(row), workId: row.projectId ? (workIdByProject.get(row.projectId) ?? null) : null })),
    threshold,
    total: rows.length,
    passed: passedCount,
  };
}

/**
 * 选题分析（参照宇宙第一工作台的「选题分析」抽屉，03 §10.3）。
 *
 * 三件事，都必须是可核验的，不能编：
 * 1. 来源核验：平台、排名、采集时间、原文链接 —— 直接读库里的字段
 * 2. 重复检查：用 FTS 在本账号已有选题里找相近的 —— 找不到就说可以放心做
 * 3. 创作方向：用打分时已经产生的 angles，不再额外调模型
 *
 * 特别注意：采集时间不等于发布时间，界面上必须写清楚。
 */
export type RadarAnalysis = {
  source: {
    name: string;
    kind: string;
    rank: number | null;
    heat: string | null;
    url: string | null;
    /** 采集时间；热榜类没有可靠的发布时间 */
    fetchedAt: string;
    mergedSources: Array<{ name: string; rank: number | null; url: string }>;
  };
  /** 已写过的相近选题，最多 5 条 */
  duplicates: Array<{
    id: string;
    title: string;
    status: string;
    /** 已立项的期号，便于直接跳过去看 */
    code: string | null;
  }>;
  angles: string[];
  score: number | null;
  scoreReason: string | null;
  risk: string;
  status: string;
  topicId: string | null;
  /** 新路径使用 projectId 关联项目；历史 contentId 不再读取旧表。 */
  contentId: string | null;
  projectId: string | null;
  workId: string | null;
  contentCode: string | null;
};

/**
 * 中文里没有空格，英文式分词在这里几乎总是失效
 * （实测 FTS5 trigram + 短语匹配对「外卖打包费」这种词组查不到）。
 * 所以直接做「中英文混合关键词命中」，规则明确、结果可解释：
 * 1. 中文部分：把标题切成 2-3 字的中文片段，丢掉停用词；
 * 2. 英文部分：提取英文词元（转小写，过滤英文停用词与期号前缀），按词边界精确匹配；
 * 3. 已有选题标题里合计命中 >= 2 个片段/词元，才算可能撞题。
 * 这样既覆盖 Twitter/Reddit 英文出海热点，又坚持宁可少报、也不乱报。
 */
const STOP_FRAGMENTS = new Set([
  "今日", "昨日", "最新", "网友", "我们", "他们", "这个", "那个", "什么",
  "怎么", "为什么", "如何", "已经", "可以", "没有", "一个", "自己", "中国",
  "现在", "开始", "真的", "就是", "还是", "但是", "所以", "因为",
]);

const EN_STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "your", "have", "has", "had",
  "are", "was", "were", "will", "would", "could", "should", "can", "how", "why",
  "what", "when", "where", "who", "which", "not", "but", "you", "our", "out",
  "new", "all", "one", "two", "more", "most", "some", "such", "about", "into",
  "over", "after", "before", "just", "like", "make", "made", "using", "used",
  "use", "get", "got", "see", "say", "said", "know", "think", "want", "need",
  "good", "best", "better", "very", "much", "many", "only", "even", "also",
  "back", "well", "than", "then", "them", "they", "their", "there", "these",
  "those", "here", "been", "being", "doing", "going", "today", "now", "via",
  "rt", "http", "https", "www", "com", "org", "net", "status", "thread", "post",
  "show", "ask", "hn", "reddit", "twitter",
]);

const EN_SHORT_ALLOW = new Set(["ai", "ui", "ux", "vr", "ar", "db", "os", "js", "ts", "ml"]);

/** 提取用于比对的中文片段（2-3 字，去停用词）。 */
function titleFragments(title: string): string[] {
  const cleaned = title.replace(/[\s\p{P}\p{S}\p{N}a-zA-Z]/gu, "");
  const out = new Set<string>();
  // 滑动窗口取 2-3 字，覆盖「打包费」「外卖打包」两类命中
  for (let size = 2; size <= 3; size += 1) {
    for (let i = 0; i + size <= cleaned.length; i += 1) {
      const frag = cleaned.slice(i, i + size);
      if (frag.length < 2 || STOP_FRAGMENTS.has(frag)) continue;
      out.add(frag);
    }
  }
  return [...out];
}

/** 提取英文词元（小写，去停用词与期号前缀）。 */
function englishTokens(title: string): string[] {
  const matches = title.match(/[a-zA-Z][a-zA-Z0-9_-]*/g) ?? [];
  const out = new Set<string>();
  for (const raw of matches) {
    const tok = raw.toLowerCase();
    if (/^(ep|p)\d+$/.test(tok)) continue;
    if (EN_STOP_WORDS.has(tok)) continue;
    if (tok.length < 3 && !EN_SHORT_ALLOW.has(tok)) continue;
    out.add(tok);
  }
  return [...out];
}

/**
 * 在已有选题里找相近的（支持中文片段 + 英文词元混合匹配）。
 * 命中 >= 2 个片段/词元才报，最多 5 条。
 */
function findSimilarTopics(
  db: Db,
  accountId: string,
  title: string,
): RadarAnalysis["duplicates"] {
  const zhFrags = titleFragments(title);
  const enToks = englishTokens(title);
  if (zhFrags.length + enToks.length < 2) return [];

  const rows = db
    .select()
    .from(topics)
    .where(eq(topics.accountId, accountId))
    .all();

  type Hit = { topic: (typeof rows)[number]; score: number };
  const hits: Hit[] = [];
  for (const t of rows) {
    const targetZh = t.title.replace(/[\s\p{P}\p{S}]/gu, "");
    const targetEn = new Set(englishTokens(t.title));
    let matched = 0;
    for (const f of zhFrags) {
      if (targetZh.includes(f)) matched += 1;
    }
    for (const tok of enToks) {
      if (targetEn.has(tok)) matched += 1;
    }
    // 2 个片段/词元起步，避免长标题或单通用词误配
    if (matched >= 2) hits.push({ topic: t, score: matched });
  }

  hits.sort((a, b) => b.score - a.score);

  const out: RadarAnalysis["duplicates"] = [];
  for (const h of hits.slice(0, 5)) {
    const t = h.topic;
    // 已立项的选题挂在哪一期
    const project = db
      .select()
      .from(contentProjects)
      .where(eq(contentProjects.topicId, t.id))
      .get();
    const work = project
      ? db.select({ id: contentWorks.id }).from(contentWorks).where(eq(contentWorks.projectId, project.id)).orderBy(contentWorks.createdAt).get()
      : null;
    out.push({ id: t.id, title: t.title, status: t.status, code: work?.id ?? null });
  }
  return out;
}

/** 组装一条热点的选题分析。 */
export function analyzeRadarItem(db: Db, itemId: string): RadarAnalysis {
  const row = db.select().from(radarItems).where(eq(radarItems.id, itemId)).get();
  if (!row) throw new Error("热点条目不存在");

  const work = row.projectId
    ? db.select({ id: contentWorks.id }).from(contentWorks).where(eq(contentWorks.projectId, row.projectId)).orderBy(contentWorks.createdAt).get()
    : null;

  return {
    source: {
      name: row.sourceName,
      kind: row.sourceKind,
      rank: row.rank,
      heat: row.heat,
      url: row.url,
      fetchedAt: row.fetchedAt,
      mergedSources: parseJson<Array<{ name: string; rank: number | null; url: string }>>(
        row.mergedSources,
        [],
      ).map((m) => ({ name: m.name, rank: m.rank, url: m.url })),
    },
    duplicates: findSimilarTopics(db, row.accountId, row.title),
    angles: parseJson<string[]>(row.angles, []),
    score: row.score,
    scoreReason: row.scoreReason,
    risk: row.risk,
    status: row.status,
    topicId: row.topicId,
    contentId: null,
    projectId: row.projectId,
    workId: work?.id ?? null,
    contentCode: work?.id ?? null,
  };
}

export function latestRadarRun(db: Db, accountKey: AccountKey) {
  const accountId = resolveAccount(db, accountKey).id;
  const row = db
    .select()
    .from(radarRuns)
    .where(eq(radarRuns.accountId, accountId))
    .orderBy(desc(radarRuns.startedAt))
    .get();
  if (!row) return null;
  return {
    id: row.id,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    status: row.status,
    fetched: row.fetched,
    afterUrlDedup: row.afterUrlDedup,
    afterTopicDedup: row.afterTopicDedup,
    scored: row.scored,
    passed: row.passed,
    sources: parseJson<SourceReportEntry[]>(row.sourceReport, []),
    error: row.error,
  };
}

/**
 * 「送进选题池」（03 §10.3）：状态为「储备」，记录来源热点。
 * 不生成新内容，只回填；支持传入用户在抽屉选定的创作方向/切入点。
 */
export function sendRadarItemToTopics(
  db: Db,
  itemId: string,
  opts?: { angle?: string },
): {
  topicId: string;
  created: boolean;
} {
  const row = db.select().from(radarItems).where(eq(radarItems.id, itemId)).get();
  if (!row) throw new Error("热点条目不存在");
  const chosenAngle = opts?.angle?.trim() || null;
  if (row.topicId) {
    if (chosenAngle) {
      db.update(topics)
        .set({ angle: chosenAngle, updatedAt: new Date().toISOString() })
        .where(eq(topics.id, row.topicId))
        .run();
    }
    return { topicId: row.topicId, created: false };
  }

  const topic = createTopicFromRadar(db, {
    accountId: row.accountId,
    title: row.title,
    angle: chosenAngle ?? parseJson<string[]>(row.angles, [])[0] ?? row.summary ?? null,
    radarItemId: row.id,
  });

  // 把热点背景写进 materials，立项阶段可以直接当素材用（03 §10.3）
  // 注意：此时 row.topicId 还没写回，必须传刚建好的 topic.id
  writeRadarMaterials(db, row, topic.id);

  db.update(radarItems)
    .set({ status: "sent", topicId: topic.id, updatedAt: new Date().toISOString() })
    .where(eq(radarItems.id, itemId))
    .run();

  return { topicId: topic.id, created: true };
}

/**
 * 把一条热点整理成素材行：摘要、背景区块、标签、来源。
 * 一条热点只写一行，重复调用先删后建，避免堆积。
 */
function writeRadarMaterials(
  db: Db,
  row: typeof radarItems.$inferSelect,
  topicId: string,
) {
  const blocks = parseJson<Record<string, { title: string; content: string }>>(
    row.enrichment,
    {},
  );
  const blockText = Object.values(blocks)
    .map((b) => `【${b.title}】${b.content}`)
    .join("\n\n");
  const facts = {
    source: row.sourceName,
    url: row.url,
    rank: row.rank,
    heat: row.heat,
    score: row.score,
    scoreReason: row.scoreReason,
    summary: row.summary,
    angles: parseJson<string[]>(row.angles, []),
    tags: parseJson<string[]>(row.tags, []),
    blocks: Object.keys(blocks),
  };

  db.delete(materials).where(eq(materials.radarItemId, row.id)).run();
  db.insert(materials)
    .values({
      id: `mat_${crypto.randomUUID().slice(0, 10)}`,
      topicId,
      radarItemId: row.id,
      url: row.url,
      title: row.title,
      excerpt: [row.summary ?? "", blockText].filter(Boolean).join("\n\n").slice(0, 8000),
      facts: JSON.stringify(facts),
      credibility: row.score != null ? Math.min(1, row.score / 10) : null,
      fetchedAt: row.fetchedAt,
    })
    .run();
}

/** 「直接立项」：创建内容项目与首件作品，热点背景转入项目素材。 */
export function launchRadarItem(
  db: Db,
  itemId: string,
  accountKey: AccountKey,
  opts?: { angle?: string; direction?: string },
): { code: null; projectId: string; workId: string | null; created: boolean; notes: string[] } {
  const row = db.select().from(radarItems).where(eq(radarItems.id, itemId)).get();
  if (!row) throw new Error("热点条目不存在");
  const dir = opts?.direction?.trim();
  const rawAngle = opts?.angle?.trim();
  const resolvedAngle = dir && rawAngle ? (rawAngle.startsWith("【") ? rawAngle : `【${dir}】${rawAngle}`) : rawAngle || (dir ? `【${dir}】` : undefined);
  const topicId = row.topicId ?? sendRadarItemToTopics(db, itemId, { angle: resolvedAngle }).topicId;
  const result = launchTopic(db, { topicId, account: accountKey, angle: resolvedAngle });
  if (result.projectId) {
    const acct = resolveAccount(db, accountKey);
    db.transaction((tx) => {
      const existingMaterial = tx.select().from(contentProjectMaterials).where(and(
        eq(contentProjectMaterials.projectId, result.projectId!),
        eq(contentProjectMaterials.sourceType, "note"),
        eq(contentProjectMaterials.sourceId, row.id),
      )).get();
      if (!existingMaterial) tx.insert(contentProjectMaterials).values({
        id: `pmat_${crypto.randomUUID().slice(0, 10)}`,
        projectId: result.projectId!,
        workspaceId: workspaceIdForAccount(db, acct.id),
        sourceType: "note",
        sourceId: row.id,
        title: row.title,
        excerpt: row.summary ?? "",
        sourceUrl: row.url,
        provenance: JSON.stringify({ sourceName: row.sourceName, rank: row.rank, fetchedAt: row.fetchedAt }),
      }).run();
      tx.update(radarItems).set({ status: "launched", projectId: result.projectId, updatedAt: new Date().toISOString() }).where(eq(radarItems.id, itemId)).run();
    });
  }
  return { code: null, projectId: result.projectId!, workId: result.workId, created: result.created, notes: result.notes };
}

/** 「忽略」：当天不再出现（03 §10.3）。 */
/**
 * 收藏 / 取消收藏（对齐参考站热点广场的 ★）。
 * 收藏的条目不受「忽略当天隐藏」影响，也不受门槛过滤影响——
 * 用户主动标的，就该一直能看到。
 */
export function setRadarStarred(db: Db, itemId: string, starred: boolean) {
  const row = db.select().from(radarItems).where(eq(radarItems.id, itemId)).get();
  if (!row) throw new Error("热点条目不存在");
  db.update(radarItems)
    .set({ starred, updatedAt: new Date().toISOString() })
    .where(eq(radarItems.id, itemId))
    .run();
  return { id: itemId, starred };
}

export function ignoreRadarItem(db: Db, itemId: string) {
  const today = new Date().toISOString().slice(0, 10);
  db.update(radarItems)
    .set({ status: "ignored", ignoredOn: today, updatedAt: new Date().toISOString() })
    .where(eq(radarItems.id, itemId))
    .run();
}

/** 今日页「今日热点」卡片：当前账号前 N 条过门槛的（03 §10.5）。 */
export function topRadarForToday(db: Db, accountKey: AccountKey, limit = 3) {
  const acct = resolveAccount(db, accountKey);
  const threshold = readRadarThreshold(db, acct.slug);
  const accountId = acct.id;
  const rows = db
    .select()
    .from(radarItems)
    .where(
      and(
        eq(radarItems.accountId, accountId),
        inArray(radarItems.status, ["new", "sent"]),
        gte(radarItems.score, threshold),
      ),
    )
    .orderBy(desc(radarItems.score))
    .limit(limit)
    .all();
  return rows.map(toRadarDto);
}
