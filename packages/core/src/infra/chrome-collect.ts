import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  accounts,
  contentWorks,
  settings,
  workPublications,
  type Db,
} from "@ws/db";
import { and, eq } from "drizzle-orm";
import { detectLocalChromeBin } from "./doctor.js";
import {
  chinaDay,
  parseMetricNumber,
  recordFollowerSnapshot,
} from "./metrics.js";
import { recordWorkMetric, recordWorkMetricSample } from "../work-facts.js";
import { dispatchNotification } from "./notify.js";
import { acquireLease, releaseLease } from "./task-lease.js";

/**
 * M5：小红书 / 公众号只读数据自动回采（独立 Chrome Profile + 原生 CDP）。
 *
 * 严格遵循麦田风控红线：
 * 1. 只读不写，绝不做互动自动化、绝不代点发布；
 * 2. 小红书仅读取已渲染页面 DOM，绝不在页面内直调其私有接口；
 * 3. 每个账号独立 Chrome Profile 与调试端口（仅绑定 127.0.0.1），
 *    写入前强制校验页面身份与绑定身份一致，防止登错号污染历史数据；
 * 4. 采集失败绝不覆盖或清空已有历史数据；全程受 task_leases 单实例并发锁保护。
 */

export const CREATOR_LOGIN_URLS: Record<string, string> = {
  xhs: "https://creator.xiaohongshu.com/new/note-manager",
  wechat_mp: "https://mp.weixin.qq.com/",
};

export type ChromeAccountCollectConfig = {
  enabled: boolean;
  /** 独立调试端口，默认按账号分配 9340+ */
  port: number;
  /** 独立 Chrome Profile 目录 */
  profileDir: string;
  /** 绑定的账号身份（昵称或小红书号/公众号名），非空时强校验防串号 */
  expectedIdentity: string;
  /**
   * 绑定的平台稳定标识（如抖音 sec_uid / 抖音号、小红书 user_id）。
   * 昵称可随时修改，标识不可改，因此防串号优先比对标识；为空时退回昵称比较。
   * 该值来自创作者中心接口，与 accounts.platform_user_id（可能来自其它采集来源）
   * 不一定是同一种格式，所以单独存放，避免两种标识混比产生误判。
   */
  expectedPlatformId?: string;
  lastRun?: {
    ts: string;
    ok: boolean;
    identity?: string | null;
    matchedCount: number;
    unmatchedCount: number;
    followers?: number | null;
    error?: string;
  } | null;
};

const CONFIG_KEY_PREFIX = "chrome.collect.";

function configKey(accountSlug: string) {
  return `${CONFIG_KEY_PREFIX}${accountSlug}`;
}

export function defaultChromeProfileDir(dataDir: string, accountSlug: string): string {
  return path.join(dataDir, "chrome-profiles", accountSlug.replace(/[^a-zA-Z0-9_-]/g, "_"));
}

export function defaultChromePort(accountSlug: string): number {
  if (accountSlug === "xhs") return 9341;
  if (accountSlug === "gzh") return 9342;
  let hash = 0;
  for (let i = 0; i < accountSlug.length; i++) {
    hash = (hash * 31 + accountSlug.charCodeAt(i)) % 40;
  }
  return 9350 + hash;
}

export function readChromeCollectConfig(
  db: Db,
  accountSlug: string,
  dataDir: string,
): ChromeAccountCollectConfig {
  const defaults: ChromeAccountCollectConfig = {
    enabled: false,
    port: defaultChromePort(accountSlug),
    profileDir: defaultChromeProfileDir(dataDir, accountSlug),
    expectedIdentity: "",
    lastRun: null,
  };
  const raw = db
    .select()
    .from(settings)
    .where(eq(settings.key, configKey(accountSlug)))
    .get()?.value;
  if (!raw) return defaults;
  try {
    const parsed = JSON.parse(raw) as Partial<ChromeAccountCollectConfig>;
    return {
      enabled: Boolean(parsed.enabled),
      port:
        typeof parsed.port === "number" && Number.isInteger(parsed.port) && parsed.port >= 1024
          ? parsed.port
          : defaults.port,
      profileDir:
        typeof parsed.profileDir === "string" && parsed.profileDir.trim()
          ? parsed.profileDir.trim()
          : defaults.profileDir,
      expectedIdentity:
        typeof parsed.expectedIdentity === "string" ? parsed.expectedIdentity.trim() : "",
      expectedPlatformId:
        typeof parsed.expectedPlatformId === "string" ? parsed.expectedPlatformId.trim() : "",
      lastRun: parsed.lastRun ?? null,
    };
  } catch {
    return defaults;
  }
}

export function writeChromeCollectConfig(
  db: Db,
  accountSlug: string,
  dataDir: string,
  patch: Partial<ChromeAccountCollectConfig>,
): ChromeAccountCollectConfig {
  const cur = readChromeCollectConfig(db, accountSlug, dataDir);
  const next: ChromeAccountCollectConfig = {
    enabled: patch.enabled ?? cur.enabled,
    port: patch.port ?? cur.port,
    profileDir: patch.profileDir?.trim() || cur.profileDir,
    expectedIdentity:
      patch.expectedIdentity !== undefined
        ? patch.expectedIdentity.trim()
        : cur.expectedIdentity,
    expectedPlatformId:
      patch.expectedPlatformId !== undefined
        ? patch.expectedPlatformId.trim()
        : (cur.expectedPlatformId ?? ""),
    lastRun: patch.lastRun !== undefined ? patch.lastRun : cur.lastRun,
  };
  db.insert(settings)
    .values({ key: configKey(accountSlug), value: JSON.stringify(next) })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: JSON.stringify(next), updatedAt: new Date().toISOString() },
    })
    .run();
  return next;
}

export type ScrapedWorkItem = {
  title: string;
  url?: string | null;
  /** 平台侧稳定作品 ID；仅用于精确关联既有发布实例。 */
  externalId?: string | null;
  /** 人工确认的发布实例 ID；显式关联时优先于平台字段。 */
  publicationId?: string | null;
  views?: number | null;
  likes?: number | null;
  comments?: number | null;
  favorites?: number | null;
  shares?: number | null;
};

export type ScrapedAccountPayload = {
  platform: string;
  identity: string | null;
  followers: number | null;
  works: ScrapedWorkItem[];
};

/**
 * 解析小红书创作者中心已渲染作品卡片数组（纯只读 DOM 数据归一化）。
 */
export function parseXhsCreatorCards(
  rawCards: Array<{
    title?: unknown;
    url?: unknown;
    externalId?: unknown;
    noteId?: unknown;
    views?: unknown;
    likes?: unknown;
    comments?: unknown;
    favorites?: unknown;
    shares?: unknown;
  }>,
): ScrapedWorkItem[] {
  const out: ScrapedWorkItem[] = [];
  for (const card of rawCards) {
    const title = String(card.title ?? "").replace(/\s+/g, " ").trim();
    if (!title) continue;
    out.push({
      title,
      url: typeof card.url === "string" && card.url.trim() ? card.url.trim() : null,
      externalId:
        typeof card.externalId === "string" && card.externalId.trim()
          ? card.externalId.trim()
          : typeof card.noteId === "string" && card.noteId.trim()
            ? card.noteId.trim()
            : null,
      views: parseMetricNumber(card.views),
      likes: parseMetricNumber(card.likes),
      comments: parseMetricNumber(card.comments),
      favorites: parseMetricNumber(card.favorites),
      shares: parseMetricNumber(card.shares),
    });
  }
  return out;
}

/**
 * 解析公众号后台图文数据行（阅读、点赞、在看/收藏、评论、转发）。
 */
export function parseWechatMpStatsRows(
  rawRows: Array<{
    title?: unknown;
    url?: unknown;
    readCount?: unknown;
    likeCount?: unknown;
    commentCount?: unknown;
    wowCount?: unknown;
    shareCount?: unknown;
  }>,
): ScrapedWorkItem[] {
  const out: ScrapedWorkItem[] = [];
  for (const row of rawRows) {
    const title = String(row.title ?? "").replace(/\s+/g, " ").trim();
    if (!title) continue;
    out.push({
      title,
      url: typeof row.url === "string" && row.url.trim() ? row.url.trim() : null,
      views: parseMetricNumber(row.readCount),
      likes: parseMetricNumber(row.likeCount),
      comments: parseMetricNumber(row.commentCount),
      favorites: parseMetricNumber(row.wowCount),
      shares: parseMetricNumber(row.shareCount),
    });
  }
  return out;
}

function normalizeTitle(s: string): string {
  return s
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .trim();
}

/**
 * 校验采集到的账号身份与绑定身份一致（防登错号串库）。
 * 若首次未绑定且本次采到了有效身份，自动返回新绑定身份供持久化。
 */
export function assertAccountIdentity(
  expectedIdentity: string,
  actualIdentity: string | null,
): { ok: true; nextBoundIdentity: string } {
  const expected = expectedIdentity.trim();
  const actual = (actualIdentity ?? "").trim();
  if (!expected) {
    return { ok: true, nextBoundIdentity: actual };
  }
  if (!actual) {
    throw new Error(`未能从后台识别当前登录账号，期望「${expected}」，原数据未改动`);
  }
  if (normalizeTitle(expected) !== normalizeTitle(actual)) {
    throw new Error(
      `后台登录账号不匹配：当前登录「${actual}」，期望「${expected}」，已中止写入以防串号`,
    );
  }
  return { ok: true, nextBoundIdentity: expected };
}

/**
 * 平台标识的归一化比较：抖音的 sec_uid、小红书的 user_id 这类标识区分大小写与前导零，
 * 直接字符串相等会误判。这里只去掉空白与首尾斜杠，其余保持严格。
 */
function normalizePlatformId(s: string): string {
  return s.trim().replace(/^\/+|\/+$/g, "");
}

/**
 * 防串号校验的「稳定标识优先」版本。
 *
 * 为什么需要：昵称可以随时改，用昵称作唯一依据会同时产生两类错误——
 * 用户改了昵称却被判成串号；两个账号昵称相同则真的串了号却查不出来。
 * 平台账号 ID（抖音 sec_uid / 抖音号、小红书 user_id）没有这个问题，因此优先用它。
 *
 * 判定顺序：
 * 1. 期望侧与实际侧存在任一对相等 → 通过（标识匹配优先于昵称）。
 * 2. 两侧都有标识但全部不相等 → 中止（这才是真的登错号）。
 * 3. 缺可比对的标识 → 退回昵称比较（沿用 assertAccountIdentity）。
 * 4. 期望侧完全没绑定 → 首次绑定，放行并返回本次读到的身份供持久化。
 */
export function assertPlatformIdentityMatch(input: {
  /** 已绑定的昵称（账号名 / 配置里的 expectedIdentity）。 */
  expectedName?: string | null;
  /** 账号记录里已绑定的平台标识（accounts.platform_user_id 等）。 */
  expectedPlatformIds?: Array<string | null | undefined>;
  /** 本次从后台读到的昵称。 */
  actualName?: string | null;
  /** 本次从后台读到的平台标识。 */
  actualPlatformIds?: Array<string | null | undefined>;
}): { ok: true; nextBoundIdentity: string } {
  const expectedName = (input.expectedName ?? "").trim();
  const actualName = (input.actualName ?? "").trim();
  const expectedIds = (input.expectedPlatformIds ?? [])
    .map((v) => normalizePlatformId(v ?? ""))
    .filter(Boolean);
  const actualIds = (input.actualPlatformIds ?? [])
    .map((v) => normalizePlatformId(v ?? ""))
    .filter(Boolean);

  if (expectedIds.length > 0 && actualIds.length > 0) {
    const matched = expectedIds.some((e) => actualIds.includes(e));
    if (!matched) {
      throw new Error(
        `后台登录账号不匹配：当前平台 ID「${actualIds.join(" / ")}」` +
          `${actualName ? `（昵称「${actualName}」）` : ""}，` +
          `与已绑定账号「${expectedIds.join(" / ")}」` +
          `${expectedName ? `（昵称「${expectedName}」）` : ""}不是同一个，` +
          `已中止写入以防串号`,
      );
    }
    return { ok: true, nextBoundIdentity: expectedName || actualName };
  }

  return assertAccountIdentity(expectedName, actualName);
}

function normalizePublicationUrl(raw: string | null | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    url.hash = "";
    url.hostname = url.hostname.toLowerCase();
    for (const key of ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "spm", "from", "isappinstalled", "xsec_token", "xsec_source"]) {
      url.searchParams.delete(key);
    }
    return url.toString();
  } catch {
    return null;
  }
}

function normalizedExternalId(raw: string | null | undefined): string | null {
  const value = raw?.trim().replace(/^\/+|\/+$/g, "");
  return value || null;
}

type ScrapedPublicationMatch = {
  publication: typeof workPublications.$inferSelect;
  work: typeof contentWorks.$inferSelect;
};

/**
 * 只按平台稳定 ID、精确 URL 或显式人工确认的发布实例关联。
 * 标题仅用于展示，绝不参与自动认领；无法可靠映射的旧数据进入 unmatched。
 */
function findScrapedPublication(
  db: Db,
  input: {
    accountId: string;
    workspaceId: string;
    platform: string;
    externalId?: string | null;
    url?: string | null;
    publicationId?: string | null;
  },
): ScrapedPublicationMatch | null {
  const publicationId = input.publicationId?.trim();
  const externalId = normalizedExternalId(input.externalId);
  const normalizedUrl = normalizePublicationUrl(input.url);

  // 显式 publicationId 是人工确认关联，优先于平台字段。
  if (publicationId) {
    const publication = db.select().from(workPublications).where(and(
      eq(workPublications.id, publicationId),
      eq(workPublications.accountId, input.accountId),
    )).get();
    if (!publication || publication.workspaceId !== input.workspaceId || publication.platform !== input.platform) return null;
    const work = db.select().from(contentWorks).where(and(
      eq(contentWorks.id, publication.workId),
      eq(contentWorks.workspaceId, input.workspaceId),
    )).get();
    return work ? { publication, work } : null;
  }

  if (!externalId && !normalizedUrl) return null;
  // 没有可靠标识时不做任何标题回退；多个候选同样视为不可靠关联。
  const rows = db.select().from(workPublications).where(and(
    eq(workPublications.accountId, input.accountId),
    eq(workPublications.platform, input.platform),
  )).all();
  const candidates = rows.filter((row) => {
    if (row.workspaceId !== input.workspaceId) return false;
    if (externalId && (normalizedExternalId(row.externalId) === externalId || normalizedExternalId(row.platformMediaId) === externalId)) return true;
    return Boolean(normalizedUrl && normalizePublicationUrl(row.url) === normalizedUrl);
  });
  const publication = candidates.length === 1 ? candidates[0] : null;
  if (!publication) return null;
  const work = db.select().from(contentWorks).where(and(
    eq(contentWorks.id, publication.workId),
    eq(contentWorks.workspaceId, input.workspaceId),
  )).get();
  return work ? { publication, work } : null;
}

/**
 * 将抓取到的只读作品快照匹配回 P3b 发布实例并落库。
 * 未匹配到既有发布实例的只记入 unmatched，不擅自创建发布实例。
 */
export function ingestScrapedAccountData(
  db: Db,
  input: {
    accountSlug: string;
    dataDir: string;
    payload: ScrapedAccountPayload;
    day?: string;
    collectedAt?: string;
  },
) {
  const acct =
    db.select().from(accounts).where(eq(accounts.slug, input.accountSlug)).get() ??
    db.select().from(accounts).where(eq(accounts.id, input.accountSlug)).get();
  if (!acct) {
    throw new Error(`未找到账号：${input.accountSlug}`);
  }

  const cfg = readChromeCollectConfig(db, acct.slug, input.dataDir);
  const idCheck = assertAccountIdentity(cfg.expectedIdentity, input.payload.identity);

  const collectedAt = input.collectedAt ?? new Date().toISOString();
  const day = input.day ?? chinaDay(Date.parse(collectedAt) || Date.now());

  const workspaceId = acct.workspaceId;
  if (!workspaceId) {
    throw new Error(`账号未归属工作空间，无法写入 P3b 指标：${acct.slug}`);
  }
  const platform = input.payload.platform || acct.platform;
  const parsedCollectedAt = Date.parse(collectedAt);
  const effectiveMs = Number.isFinite(parsedCollectedAt) ? parsedCollectedAt : Date.now();

  const matched: Array<{
    code: string;
    workId: string;
    publicationId: string;
    title: string;
    views: number | null;
  }> = [];
  const unmatched: Array<{ title: string; url: string | null; reason: string }> = [];

  for (const work of input.payload.works) {
    const hit = findScrapedPublication(db, {
      accountId: acct.id,
      workspaceId,
      platform,
      externalId: work.externalId,
      url: work.url,
      publicationId: work.publicationId,
    });
    if (!hit) {
      unmatched.push({
        title: work.title,
        url: work.url ?? null,
        reason: "未找到可靠关联的发布实例；请先确认 external_id、URL 或 publicationId",
      });
      continue;
    }

    const metricInput = {
      workspaceId,
      workId: hit.work.id,
      publicationId: hit.publication.id,
      platform,
      day,
      views: work.views ?? null,
      likes: work.likes ?? null,
      comments: work.comments ?? null,
      favorites: work.favorites ?? null,
      shares: work.shares ?? null,
      source: "chrome",
    };
    db.transaction((tx) => {
      recordWorkMetric(tx as unknown as Db, { ...metricInput, collectedAt });
      recordWorkMetricSample(tx as unknown as Db, {
        ...metricInput,
        ts: new Date(effectiveMs).toISOString().slice(0, 16),
      });
    });
    matched.push({
      code: hit.work.id,
      workId: hit.work.id,
      publicationId: hit.publication.id,
      title: work.title,
      views: work.views ?? null,
    });
  }

  if (input.payload.followers != null && input.payload.followers >= 0) {
    recordFollowerSnapshot(db, {
      accountKey: acct.slug,
      platform: input.payload.platform || acct.platform,
      day,
      total: input.payload.followers,
      source: "live",
      collectedAt,
    });
  }

  writeChromeCollectConfig(db, acct.slug, input.dataDir, {
    expectedIdentity: idCheck.nextBoundIdentity || cfg.expectedIdentity,
    lastRun: {
      ts: collectedAt,
      ok: true,
      identity: input.payload.identity,
      matchedCount: matched.length,
      unmatchedCount: unmatched.length,
      followers: input.payload.followers,
    },
  });

  return {
    accountSlug: acct.slug,
    identity: input.payload.identity,
    matched,
    unmatched,
    followers: input.payload.followers,
  };
}

/** 启动独立 Profile 的专用 Chrome（仅绑定 127.0.0.1，用于扫码登录或只读采集）。 */
export async function launchDedicatedChrome(opts: {
  profileDir: string;
  port: number;
  openUrl?: string;
  chromeBin?: string;
}): Promise<{ pid: number | null; port: number; profileDir: string; alreadyRunning: boolean }> {
  const versionUrl = `http://127.0.0.1:${opts.port}/json/version`;
  try {
    const res = await fetch(versionUrl, { signal: AbortSignal.timeout(1200) });
    if (res.ok) {
      if (opts.openUrl) {
        await fetch(
          `http://127.0.0.1:${opts.port}/json/new?${encodeURIComponent(opts.openUrl)}`,
          { method: "PUT", signal: AbortSignal.timeout(2000) },
        ).catch(() => {});
      }
      return { pid: null, port: opts.port, profileDir: opts.profileDir, alreadyRunning: true };
    }
  } catch {
    // 尚未启动，走下面拉起逻辑
  }

  const bin = detectLocalChromeBin(opts.chromeBin);
  if (!bin) {
    throw new Error("未检测到本机 Chrome/Edge，请安装 Google Chrome 或设置 CHROME_BIN");
  }
  fs.mkdirSync(opts.profileDir, { recursive: true });
  const args = [
    `--user-data-dir=${opts.profileDir}`,
    `--remote-debugging-port=${opts.port}`,
    "--remote-debugging-address=127.0.0.1",
    "--no-first-run",
    "--no-default-browser-check",
    "--window-size=1440,960",
    ...(opts.openUrl ? [opts.openUrl] : []),
  ];
  const proc = spawn(bin, args, { detached: true, stdio: "ignore" });
  proc.unref();

  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 400));
    try {
      const res = await fetch(versionUrl, { signal: AbortSignal.timeout(1000) });
      if (res.ok) {
        return {
          pid: proc.pid ?? null,
          port: opts.port,
          profileDir: opts.profileDir,
          alreadyRunning: false,
        };
      }
    } catch {
      // 等待启动
    }
  }
  throw new Error(`专用 Chrome（端口 ${opts.port}）启动超时`);
}

/**
 * 原生 Node 22 WebSocket CDP 单页只读求值器（仅接受本地 127.0.0.1 调试地址）。
 */
export async function evaluateReadOnlyCdpPage<T>(opts: {
  port: number;
  url: string;
  expression: string;
  waitMs?: number;
}): Promise<T> {
  const vRes = await fetch(`http://127.0.0.1:${opts.port}/json/version`, {
    signal: AbortSignal.timeout(2000),
    redirect: "error",
  });
  if (!vRes.ok) {
    throw new Error(`专用 Chrome（端口 ${opts.port}）未运行`);
  }
  const vJson = (await vRes.json()) as { webSocketDebuggerUrl?: string };
  const endpoint = new URL(vJson.webSocketDebuggerUrl ?? "");
  if (
    endpoint.protocol !== "ws:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname) ||
    Number(endpoint.port) !== opts.port ||
    !endpoint.pathname.startsWith("/devtools/browser/")
  ) {
    throw new Error("专用 Chrome 返回了非法本地调试地址");
  }

  const ws = new WebSocket(endpoint);
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error("无法连接专用 Chrome CDP 端口"));
  });

  let seq = 0;
  const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data)) as {
      id?: number;
      result?: unknown;
      error?: { message?: string };
    };
    if (msg.id && waiting.has(msg.id)) {
      const w = waiting.get(msg.id)!;
      waiting.delete(msg.id);
      if (msg.error) w.reject(new Error(msg.error.message ?? "CDP 错误"));
      else w.resolve(msg.result);
    }
  };

  const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const id = ++seq;
      waiting.set(id, {
        resolve: (v) => resolve((v ?? {}) as Record<string, unknown>),
        reject,
      });
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });

  let targetId = "";
  try {
    const created = await send("Target.createTarget", { url: opts.url, background: true });
    targetId = String(created.targetId ?? "");
    const attached = await send("Target.attachToTarget", { targetId, flatten: true });
    const sessionId = String(attached.sessionId ?? "");
    await new Promise((r) => setTimeout(r, opts.waitMs ?? 6000));
    const evalRes = await send(
      "Runtime.evaluate",
      { expression: opts.expression, returnByValue: true, awaitPromise: true },
      sessionId,
    );
    const result = (evalRes.result as { value?: T } | undefined)?.value;
    return result as T;
  } finally {
    if (targetId) {
      await send("Target.closeTarget", { targetId }).catch(() => {});
    }
    ws.close();
  }
}

/**
 * 带网络抓包的只读 CDP 求值器：页面加载期间监听 Network.responseReceived，
 * 抓取匹配 sniffUrlKeywords 的接口响应 body，与 DOM 求值结果一并返回。
 * 用于小红书创作者后台「带 X-s 签名头、页面内 fetch 会 406」的 galaxy 图表接口。
 */
export async function evaluateReadOnlyCdpPageWithSniff<T>(opts: {
  port: number;
  url: string;
  expression: string;
  sniffUrlKeywords: string[];
  waitMs?: number;
}): Promise<{ evalResult: T; sniffed: Array<{ url: string; data: unknown }> }> {
  const vRes = await fetch(`http://127.0.0.1:${opts.port}/json/version`, {
    signal: AbortSignal.timeout(2000),
    redirect: "error",
  });
  if (!vRes.ok) {
    throw new Error(`专用 Chrome（端口 ${opts.port}）未运行`);
  }
  const vJson = (await vRes.json()) as { webSocketDebuggerUrl?: string };
  const endpoint = new URL(vJson.webSocketDebuggerUrl ?? "");
  if (
    endpoint.protocol !== "ws:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname) ||
    Number(endpoint.port) !== opts.port ||
    !endpoint.pathname.startsWith("/devtools/browser/")
  ) {
    throw new Error("专用 Chrome 返回了非法本地调试地址");
  }

  const ws = new WebSocket(endpoint);
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error("无法连接专用 Chrome CDP 端口"));
  });

  let seq = 0;
  const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  const captured: Array<{ url: string; requestId: string }> = [];
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data)) as {
      id?: number;
      method?: string;
      params?: { requestId?: string; response?: { url?: string } };
      result?: unknown;
      error?: { message?: string };
    };
    if (msg.id && waiting.has(msg.id)) {
      const w = waiting.get(msg.id)!;
      waiting.delete(msg.id);
      if (msg.error) w.reject(new Error(msg.error.message ?? "CDP 错误"));
      else w.resolve(msg.result);
    } else if (
      msg.method === "Network.responseReceived" &&
      msg.params?.requestId &&
      msg.params?.response?.url &&
      opts.sniffUrlKeywords.some((k) => msg.params!.response!.url!.includes(k))
    ) {
      captured.push({ url: msg.params.response.url, requestId: msg.params.requestId });
    }
  };

  const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const id = ++seq;
      waiting.set(id, {
        resolve: (v) => resolve((v ?? {}) as Record<string, unknown>),
        reject,
      });
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });

  let targetId = "";
  try {
    // 先开 about:blank，attach + enable Network 后再导航，确保页面加载期的接口全被抓到
    const created = await send("Target.createTarget", { url: "about:blank", background: true });
    targetId = String(created.targetId ?? "");
    const attached = await send("Target.attachToTarget", { targetId, flatten: true });
    const sessionId = String(attached.sessionId ?? "");
    await send("Network.enable", {}, sessionId);
    await send("Page.enable", {}, sessionId);
    await send("Page.navigate", { url: opts.url }, sessionId);
    await new Promise((r) => setTimeout(r, opts.waitMs ?? 8000));

    const sniffed: Array<{ url: string; data: unknown }> = [];
    for (const c of captured) {
      try {
        const body = await send("Network.getResponseBody", { requestId: c.requestId }, sessionId);
        let data: unknown = body.body;
        try {
          data = JSON.parse(String(body.body));
        } catch {
          // 非 JSON，保留原文
        }
        sniffed.push({ url: c.url, data });
      } catch {
        // 单条抓取失败不影响其余
      }
    }

    const evalRes = await send(
      "Runtime.evaluate",
      { expression: opts.expression, returnByValue: true, awaitPromise: true },
      sessionId,
    );
    const evalResult = (evalRes.result as { value?: T } | undefined)?.value as T;
    return { evalResult, sniffed };
  } finally {
    if (targetId) {
      await send("Target.closeTarget", { targetId }).catch(() => {});
    }
    ws.close();
  }
}

const XHS_READONLY_DOM_SCRIPT = `(() => {
  const text = document.body.innerText || '';
  if (/\\/login(?:[/?#]|$)/.test(location.href) || /扫码登录|手机号登录|验证码登录/.test(text)) {
    return { error: '小红书创作者后台未登录，请先在专用 Chrome 扫码登录' };
  }
  // 2026-11-30 真机校准：新版后台账号名元素是 span.name-box
  const nameEl = document.querySelector('.name-box, .account-name, .user-name, [class*="nick"]');
  const identity = nameEl ? nameEl.textContent.trim() : null;
  const cards = [...document.querySelectorAll('.note-card, [class*="note-item"]')].map(el => {
    const titleEl = el.querySelector('.note-card__title, .title, [class*="title"]');
    const a = el.querySelector('a[href]');
    // 新版卡片指标在 .note-card__stat，顺序固定为 观看/评论/点赞/收藏/分享
    const stats = [...el.querySelectorAll('.note-card__stat')].map(n => n.textContent.trim());
    return {
      title: titleEl ? titleEl.textContent.trim() : '',
      url: a ? a.href : null,
      views: stats[0] || null,
      comments: stats[1] || null,
      likes: stats[2] || null,
      favorites: stats[3] || null,
      shares: stats[4] || null,
    };
  }).filter(x => x.title);
  return { identity, followers: null, cards };
})()`;

const WECHAT_READONLY_DOM_SCRIPT = `(() => {
  const text = document.body.innerText || '';
  if (/登录|扫码|请使用微信扫描二维码/.test(text) && !/草稿箱|内容管理|数据统计/.test(text)) {
    return { error: '公众号后台未登录，请先在专用 Chrome 扫码登录' };
  }
  const nameEl = document.querySelector('.weui-desktop-account__nickname, .account_name');
  const identity = nameEl ? nameEl.textContent.trim() : null;
  const fansMatch = text.match(/总用户数[\\s\\n]*([\\d,]+)|累计关注[\\s\\n]*([\\d,]+)/);
  const followers = fansMatch ? (fansMatch[1] || fansMatch[2]) : null;
  return { identity, followers, rows: [] };
})()`;

export type ChromeCollectFetcher = (opts: {
  accountSlug: string;
  platform: string;
  port: number;
  profileDir: string;
}) => Promise<ScrapedAccountPayload>;

async function defaultCdpFetcher(opts: {
  accountSlug: string;
  platform: string;
  port: number;
  profileDir: string;
}): Promise<ScrapedAccountPayload> {
  await launchDedicatedChrome({
    profileDir: opts.profileDir,
    port: opts.port,
  });

  if (opts.platform === "xhs") {
    const raw = await evaluateReadOnlyCdpPage<{
      error?: string;
      identity?: string | null;
      followers?: string | number | null;
      cards?: Array<Record<string, unknown>>;
    }>({
      port: opts.port,
      url: CREATOR_LOGIN_URLS.xhs!,
      expression: XHS_READONLY_DOM_SCRIPT,
      waitMs: 8000,
    });
    if (!raw || raw.error) {
      throw new Error(raw?.error ?? "未能读取小红书后台页面");
    }
    return {
      platform: "xhs",
      identity: raw.identity ?? null,
      followers: parseMetricNumber(raw.followers),
      works: parseXhsCreatorCards(raw.cards ?? []),
    };
  }

  const raw = await evaluateReadOnlyCdpPage<{
    error?: string;
    identity?: string | null;
    followers?: string | number | null;
    rows?: Array<Record<string, unknown>>;
  }>({
    port: opts.port,
    url: CREATOR_LOGIN_URLS.wechat_mp!,
    expression: WECHAT_READONLY_DOM_SCRIPT,
    waitMs: 8000,
  });
  if (!raw || raw.error) {
    throw new Error(raw?.error ?? "未能读取公众号后台页面");
  }
  return {
    platform: opts.platform,
    identity: raw.identity ?? null,
    followers: parseMetricNumber(raw.followers),
    works: parseWechatMpStatsRows(raw.rows ?? []),
  };
}

/**
 * 执行账号只读数据回采（带 task_leases 并发锁 + 失败保底 + 登录过期告警）。
 */
export async function runChromeReadOnlyCollect(
  db: Db,
  opts: {
    accountSlug: string;
    dataDir: string;
    owner?: string;
    fetcher?: ChromeCollectFetcher;
  },
) {
  const acct =
    db.select().from(accounts).where(eq(accounts.slug, opts.accountSlug)).get() ??
    db.select().from(accounts).where(eq(accounts.id, opts.accountSlug)).get();
  if (!acct) {
    throw new Error(`未找到账号：${opts.accountSlug}`);
  }

  const taskKey = `chrome-collect:${acct.slug}`;
  const owner = opts.owner ?? `pid-${process.pid}`;
  const lease = acquireLease(db, {
    taskKey,
    owner,
    ttlMs: 3 * 60_000,
  });
  if (!lease.acquired) {
    throw new Error(`账号「${acct.name}」正在采集中（租约持有者：${lease.lease.owner}），请稍后再试`);
  }

  const cfg = readChromeCollectConfig(db, acct.slug, opts.dataDir);
  const fetcher = opts.fetcher ?? defaultCdpFetcher;

  try {
    const payload = await fetcher({
      accountSlug: acct.slug,
      platform: acct.platform,
      port: cfg.port,
      profileDir: cfg.profileDir,
    });
    return ingestScrapedAccountData(db, {
      accountSlug: acct.slug,
      dataDir: opts.dataDir,
      payload,
    });
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    // 失败保底：绝不改动已有 metrics / followers 数据，只记录诊断错误
    writeChromeCollectConfig(db, acct.slug, opts.dataDir, {
      lastRun: {
        ts: new Date().toISOString(),
        ok: false,
        matchedCount: 0,
        unmatchedCount: 0,
        error: errorMsg.slice(0, 220),
      },
    });
    if (/未登录|过期|扫码/.test(errorMsg)) {
      void dispatchNotification(
        db,
        `🔑 ${acct.name} 只读采数提醒\n${errorMsg}\n请在「数据与复盘」页打开专用 Chrome 重新扫码。`,
        { eventKind: "error", dedupKey: `chrome-login:${acct.slug}` },
      );
    }
    throw err;
  } finally {
    releaseLease(db, taskKey, owner);
  }
}
