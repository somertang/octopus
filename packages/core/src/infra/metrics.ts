import crypto from "node:crypto";
import {
  accountFollowers,
  accounts,
  contentWorks,
  workMetricDaily,
  workMetricSamples,
  workPublications,
  type Db,
} from "@ws/db";
import { and, asc, desc, eq, lte } from "drizzle-orm";
import { recordWorkMetric, recordWorkMetricSample } from "../work-facts.js";
import { workspaceIdForAccount } from "../specs.js";

const DAY_MS = 86_400_000;
const BJ_OFFSET_MS = 8 * 3_600_000;

export const PLATFORM_LABELS: Record<string, string> = {
  xhs: "小红书",
  wechat_mp: "公众号",
  bilibili: "B站",
  douyin: "抖音",
  channels: "视频号",
  youtube: "YouTube",
  x: "X",
};

export function platformLabel(platform: string): string {
  return PLATFORM_LABELS[platform] ?? platform;
}

/** 将时间戳转为北京时间 YYYY-MM-DD */
export function chinaDay(ms: number = Date.now()): string {
  return new Date(ms + BJ_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * 解析平台常见数字文本："1.2万" / "578.3 萬" / "6,017" / "5.3K" / "1.5M" / "2w" → 整数。
 */
export function parseMetricNumber(raw: unknown): number | null {
  if (raw == null || raw === "") return null;
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? Math.round(raw) : null;
  }
  const s = String(raw).replace(/,/g, "").trim();
  if (!s) return null;
  const m = s.match(/^(-?[\d.]+)\s*(万|萬|亿|K|M|w)?$/i);
  if (!m || !m[1]) return null;
  const base = Number.parseFloat(m[1]);
  if (!Number.isFinite(base)) return null;
  const unit = (m[2] ?? "").toLowerCase();
  const mult =
    unit === "万" || unit === "萬" || unit === "w"
      ? 1e4
      : unit === "亿"
        ? 1e8
        : unit === "k"
          ? 1e3
          : unit === "m"
            ? 1e6
            : 1;
  return Math.round(base * mult);
}

function resolveAccount(db: Db, accountKey: string) {
  return (
    db.select().from(accounts).where(eq(accounts.slug, accountKey)).get() ??
    db.select().from(accounts).where(eq(accounts.id, accountKey)).get() ??
    null
  );
}

function resolveContent(db: Db, workId: string) {
  return db.select().from(contentWorks).where(eq(contentWorks.id, workId)).get() ?? null;
}

export type RecordMetricInput = {
  contentCode: string;
  accountId?: string | null;
  platform?: string;
  /** YYYY-MM-DD，缺省为今天（北京时间） */
  day?: string;
  views?: number | string | null;
  likes?: number | string | null;
  comments?: number | string | null;
  favorites?: number | string | null;
  shares?: number | string | null;
  extra?: Record<string, unknown>;
  source?: "manual" | "csv" | "chrome";
  /** 采样时间 ISO 字符串，缺省为当前时间 */
  collectedAt?: string;
};

export function recordContentMetric(db: Db, input: RecordMetricInput) {
  const work = resolveContent(db, input.contentCode.trim());
  if (!work) throw new Error(`未找到作品：${input.contentCode}`);
  const collectedAt = input.collectedAt ?? new Date().toISOString();
  const parsedTime = Date.parse(collectedAt);
  const effectiveMs = Number.isFinite(parsedTime) ? parsedTime : Date.now();
  const day = input.day?.trim() || chinaDay(effectiveMs);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(`日期格式必须为 YYYY-MM-DD：${day}`);
  const platform = input.platform?.trim() || work.form;
  const source = input.source ?? "manual";
  const extra = input.extra ?? {};
  const publication = db.select().from(workPublications).where(and(eq(workPublications.workId, work.id), eq(workPublications.platform, platform))).orderBy(desc(workPublications.createdAt)).get();
  const daily = recordWorkMetric(db, {
    workspaceId: work.workspaceId, workId: work.id, platform,
    accountId: publication?.accountId ?? input.accountId ?? null, publicationId: publication?.id ?? null,
    day, views: parseMetricNumber(input.views), likes: parseMetricNumber(input.likes), comments: parseMetricNumber(input.comments),
    favorites: parseMetricNumber(input.favorites), shares: parseMetricNumber(input.shares), extra, source, collectedAt,
  });
  const sample = recordWorkMetricSample(db, {
    workspaceId: work.workspaceId, workId: work.id, platform,
    accountId: publication?.accountId ?? input.accountId ?? null, publicationId: publication?.id ?? null,
    ts: new Date(effectiveMs).toISOString().slice(0, 16), views: parseMetricNumber(input.views), likes: parseMetricNumber(input.likes),
    comments: parseMetricNumber(input.comments), favorites: parseMetricNumber(input.favorites), shares: parseMetricNumber(input.shares),
  });
  return { ...daily, sampleId: sample?.id ?? null };
}

export type RecordFollowerInput = {
  accountKey: string;
  platform?: string;
  day?: string;
  total: number | string;
  gain?: number | string | null;
  loss?: number | string | null;
  source?: "live" | "backfill" | "manual";
  collectedAt?: string;
};

/**
 * 写入账号粉丝快照。
 * 规则（对齐麦田 followers.mjs）：backfill 回填绝不覆盖同日已有的 live/manual 真实记录。
 */
export function recordFollowerSnapshot(db: Db, input: RecordFollowerInput) {
  const acct = resolveAccount(db, input.accountKey);
  if (!acct) {
    throw new Error(`未找到账号：${input.accountKey}`);
  }
  const total = parseMetricNumber(input.total);
  if (total == null || total < 0) {
    throw new Error("粉丝总数必须是非负数字");
  }
  const collectedAt = input.collectedAt ?? new Date().toISOString();
  const parsedTime = Date.parse(collectedAt);
  const day = input.day?.trim() || chinaDay(Number.isFinite(parsedTime) ? parsedTime : Date.now());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    throw new Error(`日期格式必须为 YYYY-MM-DD：${day}`);
  }
  const platform = input.platform?.trim() || acct.platform;
  const source = input.source ?? "manual";
  const gain = parseMetricNumber(input.gain);
  const loss = parseMetricNumber(input.loss);
  const nowIso = new Date().toISOString();

  const existing = db
    .select()
    .from(accountFollowers)
    .where(
      and(
        eq(accountFollowers.accountId, acct.id),
        eq(accountFollowers.platform, platform),
        eq(accountFollowers.day, day),
      ),
    )
    .get();

  if (existing && source === "backfill" && existing.source !== "backfill") {
    return { saved: false, skipped: true, record: existing };
  }

  if (existing) {
    db.update(accountFollowers)
      .set({
        total,
        gain: gain ?? existing.gain,
        loss: loss ?? existing.loss,
        source,
        collectedAt,
        updatedAt: nowIso,
      })
      .where(eq(accountFollowers.id, existing.id))
      .run();
    return {
      saved: true,
      skipped: false,
      record: db
        .select()
        .from(accountFollowers)
        .where(eq(accountFollowers.id, existing.id))
        .get()!,
    };
  }

  const id = `flw_${crypto.randomUUID().slice(0, 12)}`;
  db.insert(accountFollowers)
    .values({
      id,
      accountId: acct.id,
      platform,
      day,
      total,
      gain,
      loss,
      source,
      collectedAt,
      createdAt: nowIso,
      updatedAt: nowIso,
    })
    .run();

  return {
    saved: true,
    skipped: false,
    record: db.select().from(accountFollowers).where(eq(accountFollowers.id, id)).get()!,
  };
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if ((ch === "," || ch === "\t") && !inQuotes) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

const CSV_HEADER_MAP: Record<string, string> = {
  code: "code",
  期号: "code",
  编号: "code",
  内容编号: "code",
  platform: "platform",
  平台: "platform",
  day: "day",
  date: "day",
  日期: "day",
  views: "views",
  曝光: "views",
  播放: "views",
  阅读: "views",
  曝光量: "views",
  阅读量: "views",
  播放量: "views",
  likes: "likes",
  点赞: "likes",
  赞: "likes",
  comments: "comments",
  评论: "comments",
  favorites: "favorites",
  收藏: "favorites",
  在看: "favorites",
  shares: "shares",
  转发: "shares",
  分享: "shares",
};

export function importMetricsCsv(
  db: Db,
  input: { csv: string; defaultPlatform?: string; source?: "csv" | "manual" },
) {
  const lines = input.csv
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) {
    throw new Error("CSV 至少需要 1 行表头和 1 行数据");
  }
  const rawHeaders = splitCsvLine(lines[0] ?? "").map((h) => h.replace(/^﻿/, "").toLowerCase());
  const mappedHeaders = rawHeaders.map((h) => CSV_HEADER_MAP[h] ?? h);
  if (!mappedHeaders.includes("code")) {
    throw new Error("CSV 缺少必需列：code（或「期号」）");
  }

  let imported = 0;
  const failed: Array<{ line: number; reason: string }> = [];

  for (let i = 1; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i] ?? "");
    const row: Record<string, string> = {};
    mappedHeaders.forEach((key, idx) => {
      row[key] = cols[idx] ?? "";
    });
    try {
      if (!row.code) {
        throw new Error("作品 ID 为空");
      }
      recordContentMetric(db, {
        contentCode: row.code,
        platform: row.platform || input.defaultPlatform,
        day: row.day || undefined,
        views: row.views || null,
        likes: row.likes || null,
        comments: row.comments || null,
        favorites: row.favorites || null,
        shares: row.shares || null,
        source: input.source ?? "csv",
        collectedAt: row.day ? `${row.day}T12:00:00+08:00` : undefined,
      });
      imported++;
    } catch (err) {
      failed.push({
        line: i + 1,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { imported, failed };
}

type MetricPoint = {
  views: number;
  likes: number;
  comments: number;
  favorites: number;
  shares: number;
};

function interactionsOf(m: MetricPoint | null): number {
  if (!m) return 0;
  return m.likes + m.comments + m.favorites + m.shares;
}

function getPublishAnchorMs(db: Db, work: typeof contentWorks.$inferSelect): number {
  const published = db.select({ at: workPublications.publishedAt }).from(workPublications).where(and(eq(workPublications.workId, work.id), eq(workPublications.state, "published"))).all().map((r) => r.at).filter(Boolean).sort().at(-1);
  return published ? Date.parse(published) : Date.parse(work.createdAt);
}

function metricAt(db: Db, workId: string, platform: string, tMs: number): MetricPoint | null {
  const tsIso = new Date(tMs).toISOString().slice(0, 16);
  const day = chinaDay(tMs);
  const sample = db.select().from(workMetricSamples).where(and(
    eq(workMetricSamples.workId, workId), eq(workMetricSamples.platform, platform), lte(workMetricSamples.ts, tsIso),
  )).orderBy(desc(workMetricSamples.ts)).limit(1).get();
  const daily = db.select().from(workMetricDaily).where(and(
    eq(workMetricDaily.workId, workId), eq(workMetricDaily.platform, platform), lte(workMetricDaily.day, day),
  )).orderBy(desc(workMetricDaily.day)).limit(1).get();
  const chosen = sample && (!daily || sample.ts.slice(0, 10) >= daily.day) ? sample : daily;
  if (!chosen) return null;
  return { views: chosen.views ?? 0, likes: chosen.likes ?? 0, comments: chosen.comments ?? 0, favorites: chosen.favorites ?? 0, shares: chosen.shares ?? 0 };
}

function platformsForContent(db: Db, workId: string): string[] {
  return [...new Set([
    ...db.select({ platform: workMetricDaily.platform }).from(workMetricDaily).where(eq(workMetricDaily.workId, workId)).all().map((r) => r.platform),
    ...db.select({ platform: workMetricSamples.platform }).from(workMetricSamples).where(eq(workMetricSamples.workId, workId)).all().map((r) => r.platform),
  ])];
}

function hasMetricBy(db: Db, workId: string, tMs: number): boolean {
  return Boolean(db.select({ id: workMetricDaily.id }).from(workMetricDaily).where(and(eq(workMetricDaily.workId, workId), lte(workMetricDaily.day, chinaDay(tMs)))).limit(1).get());
}

function snapshotAt(db: Db, workId: string, tMs: number) {
  const rows = platformsForContent(db, workId).map((platform) => ({ platform, metric: metricAt(db, workId, platform, tMs) })).filter((x): x is { platform: string; metric: MetricPoint } => x.metric != null);
  const views = rows.reduce((sum, r) => sum + r.metric.views, 0);
  const interactions = rows.reduce((sum, r) => sum + interactionsOf(r.metric), 0);
  return { asOfMs: tMs, rows, views, interactions, interactionRate: views > 0 ? interactions / views : null };
}

function followersGainBetween(
  db: Db,
  accountId: string,
  fromMs: number,
  toMs: number,
): { byPlatform: Record<string, number>; total: number | null } {
  const fromDay = chinaDay(fromMs);
  const toDay = chinaDay(toMs);
  const plats = [
    ...new Set(
      db
        .select({ platform: accountFollowers.platform })
        .from(accountFollowers)
        .where(eq(accountFollowers.accountId, accountId))
        .all()
        .map((r) => r.platform),
    ),
  ];

  const byPlatform: Record<string, number> = {};
  let sum = 0;
  let hasAny = false;
  for (const p of plats) {
    const start = db
      .select({ total: accountFollowers.total })
      .from(accountFollowers)
      .where(
        and(
          eq(accountFollowers.accountId, accountId),
          eq(accountFollowers.platform, p),
          lte(accountFollowers.day, fromDay),
        ),
      )
      .orderBy(desc(accountFollowers.day))
      .limit(1)
      .get();
    const end = db
      .select({ total: accountFollowers.total })
      .from(accountFollowers)
      .where(
        and(
          eq(accountFollowers.accountId, accountId),
          eq(accountFollowers.platform, p),
          lte(accountFollowers.day, toDay),
        ),
      )
      .orderBy(desc(accountFollowers.day))
      .limit(1)
      .get();
    if (start && end) {
      const diff = end.total - start.total;
      byPlatform[p] = diff;
      sum += diff;
      hasAny = true;
    }
  }
  return { byPlatform, total: hasAny ? sum : null };
}

function fmtInt(n: number | null | undefined): string {
  return n == null ? "–" : Math.round(n).toLocaleString("en-US");
}

function fmtPct(rate: number | null | undefined, digits = 1): string {
  return rate == null ? "–" : `${(rate * 100).toFixed(digits)}%`;
}

export type EpisodeReviewResult = {
  content: { id: string; code: string; title: string; platform: string; publishedAt: string };
  ageDays: number;
  partial: boolean;
  current: {
    views: number;
    interactions: number;
    interactionRate: number | null;
    hasData: boolean;
    platforms: Array<{
      platform: string;
      label: string;
      views: number;
      likes: number;
      comments: number;
      favorites: number;
      shares: number;
      interactions: number;
      interactionRate: number | null;
      shareOfViews: number | null;
      prevViews: number | null;
    }>;
  };
  previous: {
    code: string;
    title: string;
    views: number;
    interactions: number;
    viewsRatio: number | null;
  } | null;
  followersGain: { byPlatform: Record<string, number>; total: number | null };
  summaryText: string;
};

/**
 * 单期同龄对比复盘（T+1 / T+3 / T+7）。
 * 严守诚实数据原则：无历史快照时 previous 为 null，绝不虚构同龄倍数。
 */
export function buildEpisodeReview(
  db: Db,
  workId: string,
  ageDays: number = 1,
  nowMs: number = Date.now(),
): EpisodeReviewResult {
  const work = resolveContent(db, workId);
  if (!work) throw new Error(`未找到作品：${workId}`);
  const safeAge = Math.max(1, Math.min(90, Math.round(ageDays)));
  const pubMs = getPublishAnchorMs(db, work);
  const targetMs = Math.min(nowMs, pubMs + safeAge * DAY_MS);
  const partial = nowMs < pubMs + safeAge * DAY_MS;
  const cur = snapshotAt(db, work.id, targetMs);
  const peers = db.select().from(contentWorks).where(eq(contentWorks.workspaceId, work.workspaceId)).all()
    .filter((c) => c.id !== work.id)
    .map((c) => ({ c, pub: getPublishAnchorMs(db, c) }))
    .filter((x) => x.pub < pubMs && hasMetricBy(db, x.c.id, x.pub + safeAge * DAY_MS))
    .sort((a, b) => b.pub - a.pub);
  const prevEntry = peers[0] ?? null;
  const prevSnap = prevEntry ? snapshotAt(db, prevEntry.c.id, prevEntry.pub + safeAge * DAY_MS) : null;
  const account = db.select().from(workPublications).where(eq(workPublications.workId, work.id)).all().map((r) => r.accountId).find(Boolean) ?? null;
  const followersGain = account ? followersGainBetween(db, account, pubMs, targetMs) : { byPlatform: {}, total: null };
  const platforms = [...cur.rows].sort((a, b) => b.metric.views - a.metric.views).map(({ platform, metric }) => {
    const inter = interactionsOf(metric); const prevRow = prevSnap?.rows.find((r) => r.platform === platform) ?? null;
    return { platform, label: platformLabel(platform), views: metric.views, likes: metric.likes, comments: metric.comments, favorites: metric.favorites, shares: metric.shares, interactions: inter, interactionRate: metric.views > 0 ? inter / metric.views : null, shareOfViews: cur.views > 0 ? metric.views / cur.views : null, prevViews: prevRow ? prevRow.metric.views : null };
  });
  const viewsRatio = prevSnap && prevSnap.views > 0 && cur.rows.length > 0 ? cur.views / prevSnap.views : null;
  const lines = [`📈 ${work.id} 发布 ${safeAge} 天复盘｜${work.title}${partial ? "（积累中）" : ""}`];
  if (!cur.rows.length) lines.push("暂无该作品真实表现快照，请先录入数据或开启采集。");
  else {
    lines.push(`全平台曝光/阅读 ${fmtInt(cur.views)}，互动 ${fmtInt(cur.interactions)}，互动率 ${fmtPct(cur.interactionRate)}`);
    if (prevEntry && prevSnap && prevSnap.views > 0 && viewsRatio != null) lines.push(`同龄对比：上一作品「${prevEntry.c.title}」第 ${safeAge} 天是 ${fmtInt(prevSnap.views)}，本期为其 ${viewsRatio >= 1 ? `${viewsRatio.toFixed(1)} 倍` : `${Math.round(viewsRatio * 100)}%`}`);
    for (const p of platforms) lines.push(`${p.label}：曝光 ${fmtInt(p.views)}｜互动率 ${fmtPct(p.interactionRate)}`);
    if (followersGain.total != null) lines.push(`期间涨粉：${followersGain.total >= 0 ? "+" : ""}${fmtInt(followersGain.total)}`);
  }
  return {
    content: { id: work.id, code: work.id, title: work.title, platform: platforms[0]?.platform ?? "manual", publishedAt: new Date(pubMs).toISOString() },
    ageDays: safeAge, partial,
    current: { views: cur.views, interactions: cur.interactions, interactionRate: cur.interactionRate, hasData: cur.rows.length > 0, platforms },
    previous: prevEntry && prevSnap ? { code: prevEntry.c.id, title: prevEntry.c.title, views: prevSnap.views, interactions: prevSnap.interactions, viewsRatio } : null,
    followersGain, summaryText: lines.join("\n"),
  };
}

export type WeeklyReportResult = {
  periodStart: string;
  periodEnd: string;
  hasMetricData: boolean;
  publishedContents: Array<{ code: string; title: string }>;
  viewsGain: number;
  prevViewsGain: number | null;
  viewsDeltaPct: number | null;
  followersGain: number | null;
  prevFollowersGain: number | null;
  byPlatform: Array<{ platform: string; label: string; viewsGain: number; followersGain: number | null }>;
  topContent: { code: string; title: string; viewsGain: number } | null;
  summaryText: string;
};

/**
 * 周报：按北京时间计算上周一至周日 vs 上上周的增量表现。
 */
export function buildWeeklyReport(
  db: Db,
  options: { accountKey?: string; nowMs?: number } = {},
): WeeklyReportResult {
  const nowMs = options.nowMs ?? Date.now();
  const bj = new Date(nowMs + BJ_OFFSET_MS);
  const dow = (bj.getUTCDay() + 6) % 7; // 周一 = 0
  const todayMidnightBj = Date.parse(`${bj.toISOString().slice(0, 10)}T00:00:00+08:00`);
  const thisMon = todayMidnightBj - dow * DAY_MS;
  const from = thisMon - 7 * DAY_MS;
  const to = thisMon - 1;
  const pFrom = from - 7 * DAY_MS;
  const pTo = from - 1;

  const account = options.accountKey ? resolveAccount(db, options.accountKey) : null;
  const contentList = account
    ? db.select().from(contentWorks).where(eq(contentWorks.workspaceId, workspaceIdForAccount(db, account.id))).all()
    : db.select().from(contentWorks).all();

  const fromDay = chinaDay(from);
  const toDay = chinaDay(to);
  const pFromDay = chinaDay(pFrom);
  const pToDay = chinaDay(pTo);

  const calcWindow = (startMs: number, endMs: number) => {
    let sum = 0;
    const per: Record<string, number> = {};
    const byContent: Array<{ code: string; title: string; viewsGain: number }> = [];
    for (const c of contentList) {
      let cGain = 0;
      for (const p of platformsForContent(db, c.id)) {
        const endM = metricAt(db, c.id, p, endMs);
        const startM = metricAt(db, c.id, p, startMs);
        if (endM) {
          const g = Math.max(0, endM.views - (startM ? startM.views : 0));
          per[p] = (per[p] ?? 0) + g;
          cGain += g;
        }
      }
      sum += cGain;
      if (cGain > 0) {
        byContent.push({ code: c.id, title: c.title, viewsGain: cGain });
      }
    }
    byContent.sort((a, b) => b.viewsGain - a.viewsGain);
    return { sum, per, byContent };
  };

  const cur = calcWindow(from, to);
  const prev = calcWindow(pFrom, pTo);

  const workIds = new Set(contentList.map((c) => c.id));
  const allMetricRows = db.select().from(workMetricDaily).where(account ? eq(workMetricDaily.workspaceId, workspaceIdForAccount(db, account.id)) : undefined).all().filter((r) => workIds.has(r.workId));
  const hasMetricData = allMetricRows.some((r) => r.day >= fromDay && r.day <= toDay);
  const hasPrevMetricData = allMetricRows.some((r) => r.day >= pFromDay && r.day <= pToDay);

  const publishedContents = contentList
    .filter((c) => {
      const pub = getPublishAnchorMs(db, c);
      return pub >= from && pub <= to;
    })
    .map((c) => ({ code: c.id, title: c.title }));

  // 涨粉统计
  const accountIds = account
    ? [account.id]
    : db
        .select({ id: accounts.id })
        .from(accounts)
        .all()
        .map((a) => a.id);

  let curFansSum = 0;
  let hasCurFans = false;
  let prevFansSum = 0;
  let hasPrevFans = false;
  const fansPerPlat: Record<string, number> = {};
  for (const aid of accountIds) {
    const fCur = followersGainBetween(db, aid, from, to);
    if (fCur.total != null) {
      curFansSum += fCur.total;
      hasCurFans = true;
      for (const [p, v] of Object.entries(fCur.byPlatform)) {
        fansPerPlat[p] = (fansPerPlat[p] ?? 0) + v;
      }
    }
    const fPrev = followersGainBetween(db, aid, pFrom, pTo);
    if (fPrev.total != null) {
      prevFansSum += fPrev.total;
      hasPrevFans = true;
    }
  }

  const prevViewsGain = hasPrevMetricData ? prev.sum : null;
  const viewsDeltaPct =
    prevViewsGain != null && prevViewsGain > 0
      ? (cur.sum - prevViewsGain) / prevViewsGain
      : null;

  const allPlatforms = [...new Set([...Object.keys(cur.per), ...Object.keys(fansPerPlat)])];
  const byPlatform = allPlatforms
    .map((p) => ({
      platform: p,
      label: platformLabel(p),
      viewsGain: cur.per[p] ?? 0,
      followersGain: fansPerPlat[p] ?? null,
    }))
    .sort((a, b) => b.viewsGain - a.viewsGain);

  const topContent = cur.byContent[0] ?? null;

  const lines: string[] = [
    `🗓 周报｜${fromDay.slice(5)} ～ ${toDay.slice(5)}${account ? `（${account.name}）` : ""}`,
    `发布 ${publishedContents.length} 期${
      publishedContents.length
        ? `：${publishedContents.map((c) => `「${c.code} ${c.title}」`).join("、")}`
        : ""
    }`,
    hasMetricData
      ? `全平台新增曝光/阅读 ${fmtInt(cur.sum)}${
          prevViewsGain != null && viewsDeltaPct != null
            ? `（上上周 ${fmtInt(prevViewsGain)}，${viewsDeltaPct >= 0 ? "+" : ""}${Math.round(viewsDeltaPct * 100)}%）`
            : ""
        }`
      : "本周暂无真实表现数据（录入或开启采集后自动统计）",
  ];
  if (hasCurFans) {
    lines.push(`涨粉 ${curFansSum >= 0 ? "+" : ""}${fmtInt(curFansSum)}`);
  }
  for (const row of byPlatform) {
    lines.push(
      `${row.label}：新增曝光 ${fmtInt(row.viewsGain)}${
        row.followersGain != null
          ? `｜涨粉 ${row.followersGain >= 0 ? "+" : ""}${fmtInt(row.followersGain)}`
          : ""
      }`,
    );
  }
  if (topContent) {
    lines.push(`本周最能打：「${topContent.code} ${topContent.title}」新增 ${fmtInt(topContent.viewsGain)}`);
  }

  return {
    periodStart: fromDay,
    periodEnd: toDay,
    hasMetricData,
    publishedContents,
    viewsGain: cur.sum,
    prevViewsGain,
    viewsDeltaPct,
    followersGain: hasCurFans ? curFansSum : null,
    prevFollowersGain: hasPrevFans ? prevFansSum : null,
    byPlatform,
    topContent,
    summaryText: lines.join("\n"),
  };
}

export type MetricsOverviewResult = {
  account: { id: string; slug: string; name: string; platform: string };
  hasRealData: boolean;
  summary: {
    totalViews: number;
    totalInteractions: number;
    interactionRate: number | null;
    trackedEpisodes: number;
    totalEpisodes: number;
    latestFollowers: number | null;
    followersGain7d: number | null;
    /** 近 7 天新增曝光（按记录日汇总） */
    viewsGain7d: number;
    /** 前 7 天新增曝光；为 0 时不计算环比 */
    viewsGainPrev7d: number;
    /** 近 7 天较前 7 天的曝光变化比例；分母为 0 时为 null */
    viewsDelta7dPct: number | null;
  };
  dailyTrend: Array<{ day: string; views: number; interactions: number }>;
  followerTrend: Array<{ day: string; total: number; gain: number | null; source: string }>;
  episodes: Array<{
    id: string;
    code: string;
    title: string;
    platform: string;
    stage: string;
    publishedAt: string;
    latestDay: string | null;
    views: number;
    likes: number;
    comments: number;
    favorites: number;
    shares: number;
    interactions: number;
    interactionRate: number | null;
    sampleCount: number;
    /** 该期最新快照里登记的注册数（extra.registrations） */
    registrations: number;
    /** 每万播放注册；曝光为 0 时为 null */
    registrationsPer10k: number | null;
  }>;
};

/**
 * 账号级真实数据概览（供 DataPage 渲染，不造假数据）。
 */
/**
 * 从指标的 extra JSON 读注册数。
 * 旧数据没有这个键，或手填了非数字，一律按 0 处理，不猜。
 */
function readRegistrations(extra: string | null | undefined): number {
  if (!extra) return 0;
  try {
    const parsed = JSON.parse(extra) as { registrations?: unknown };
    const n = Number(parsed.registrations);
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

export function getMetricsOverview(
  db: Db,
  options: { accountKey: string; nowMs?: number },
): MetricsOverviewResult {
  const acct = resolveAccount(db, options.accountKey);
  if (!acct) throw new Error(`未找到账号：${options.accountKey}`);
  const nowMs = options.nowMs ?? Date.now();
  const workspaceId = (db.select().from(accounts).where(eq(accounts.id, acct.id)).get()?.workspaceId) ?? "ws_default";
  const workRows = db.select().from(contentWorks).where(eq(contentWorks.workspaceId, workspaceId)).all();
  const workIds = new Set(workRows.map((w) => w.id));
  const metricRows = db.select().from(workMetricDaily).where(and(
    eq(workMetricDaily.workspaceId, workspaceId), eq(workMetricDaily.accountId, acct.id),
  )).orderBy(asc(workMetricDaily.day)).all();
  const followerRows = db.select().from(accountFollowers).where(eq(accountFollowers.accountId, acct.id)).orderBy(asc(accountFollowers.day)).all();
  const byWork = new Map<string, typeof metricRows>();
  for (const row of metricRows) {
    if (!workIds.has(row.workId)) continue;
    const arr = byWork.get(row.workId) ?? []; arr.push(row); byWork.set(row.workId, arr);
  }
  let totalViews = 0, totalInteractions = 0, trackedEpisodes = 0;
  const episodes = workRows.map((work) => {
    const rows = byWork.get(work.id) ?? [];
    const latestByPlatform = new Map<string, (typeof rows)[number]>();
    for (const row of rows) if (!latestByPlatform.has(row.platform) || row.day >= latestByPlatform.get(row.platform)!.day) latestByPlatform.set(row.platform, row);
    const latest = [...latestByPlatform.values()];
    const views = latest.reduce((s, r) => s + (r.views ?? 0), 0);
    const likes = latest.reduce((s, r) => s + (r.likes ?? 0), 0);
    const comments = latest.reduce((s, r) => s + (r.comments ?? 0), 0);
    const favorites = latest.reduce((s, r) => s + (r.favorites ?? 0), 0);
    const shares = latest.reduce((s, r) => s + (r.shares ?? 0), 0);
    const interactions = likes + comments + favorites + shares;
    if (latest.length) { trackedEpisodes++; totalViews += views; totalInteractions += interactions; }
    const sampleCount = db.select({ id: workMetricSamples.id }).from(workMetricSamples).where(and(eq(workMetricSamples.workId, work.id), eq(workMetricSamples.accountId, acct.id))).all().length;
    const registrations = latest.reduce((s, r) => s + readRegistrations(r.extra), 0);
    const published = db.select({ at: workPublications.publishedAt }).from(workPublications).where(and(eq(workPublications.workId, work.id), eq(workPublications.accountId, acct.id), eq(workPublications.state, "published"))).all().map((r) => r.at).filter(Boolean).sort().at(-1);
    return {
      id: work.id, code: work.id, title: work.title,
      platform: latest[0]?.platform ?? acct.platform, stage: work.status,
      publishedAt: published ?? new Date(work.createdAt).toISOString(), latestDay: latest.map((r) => r.day).sort().at(-1) ?? null,
      views, likes, comments, favorites, shares, interactions, interactionRate: views > 0 ? interactions / views : null,
      sampleCount, registrations, registrationsPer10k: views > 0 ? Math.round((registrations / views) * 100000) / 10 : null,
    };
  });
  const cutoff30 = chinaDay(nowMs - 30 * DAY_MS);
  const dailyMap = new Map<string, { views: number; interactions: number }>();
  for (const row of metricRows) {
    if (row.day < cutoff30) continue;
    const cur = dailyMap.get(row.day) ?? { views: 0, interactions: 0 };
    cur.views += row.views ?? 0; cur.interactions += (row.likes ?? 0) + (row.comments ?? 0) + (row.favorites ?? 0) + (row.shares ?? 0); dailyMap.set(row.day, cur);
  }
  const dailyTrend = [...dailyMap.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, val]) => ({ day, ...val }));
  const followerByDay = new Map<string, { total: number; gain: number | null; source: string }>();
  for (const row of followerRows) {
    if (row.day < cutoff30) continue;
    const cur = followerByDay.get(row.day);
    followerByDay.set(row.day, { total: (cur?.total ?? 0) + row.total, gain: row.gain != null ? (cur?.gain ?? 0) + row.gain : cur?.gain ?? null, source: row.source });
  }
  const followerTrend = [...followerByDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, val]) => ({ day, ...val }));
  const latestFollowers = followerTrend.length ? followerTrend.at(-1)!.total : null;
  const fans7d = followersGainBetween(db, acct.id, nowMs - 7 * DAY_MS, nowMs).total;
  const today = chinaDay(nowMs), cur7Start = chinaDay(nowMs - 6 * DAY_MS), prev7Start = chinaDay(nowMs - 13 * DAY_MS), prev7End = chinaDay(nowMs - 7 * DAY_MS);
  let viewsGain7d = 0, viewsGainPrev7d = 0;
  for (const d of dailyTrend) { if (d.day >= cur7Start && d.day <= today) viewsGain7d += d.views; else if (d.day >= prev7Start && d.day <= prev7End) viewsGainPrev7d += d.views; }
  return {
    account: { id: acct.id, slug: acct.slug, name: acct.name, platform: acct.platform },
    hasRealData: metricRows.length > 0 || followerRows.length > 0,
    summary: { totalViews, totalInteractions, interactionRate: totalViews > 0 ? totalInteractions / totalViews : null, trackedEpisodes, totalEpisodes: workRows.length, latestFollowers, followersGain7d: fans7d, viewsGain7d, viewsGainPrev7d, viewsDelta7dPct: viewsGainPrev7d > 0 ? Math.round(((viewsGain7d - viewsGainPrev7d) / viewsGainPrev7d) * 1000) / 1000 : null },
    dailyTrend, followerTrend, episodes,
  };
}
