import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { generateText, type ModelMessage } from "ai";
import {
  accounts,
  agentRuns,
  contentProjectMaterials,
  contentProjects,
  contentWorks,
  materials,
  referenceBloggers,
  referenceItems,
  topics,
  workPublications,
  type Db,
} from "@ws/db";
import { and, desc, eq, inArray } from "drizzle-orm";
import { listAccounts, resolveAccount, resolveAccountOrNull, type ResolvedAccount } from "../accounts.js";
import { createGatewayProvider, shouldFailover, withTimeout } from "../llm/gateway.js";
import { routeFromCatalog } from "../llm/route-from-catalog.js";
import { chinaDay, parseMetricNumber, recordFollowerSnapshot } from "../infra/metrics.js";
import { recordWorkMetric, recordWorkMetricSample } from "../work-facts.js";
import { launchTopic } from "../kernel/topics.js";
import { readAppSettings } from "../settings.js";
import { workspaceIdForAccount } from "../specs.js";

export type ReferenceKind =
  | "xhs_note"
  | "zhihu_answer"
  | "zhihu_article"
  | "wechat_article"
  | "web_article"
  | "selection";

export type ReferencePlatform = "xhs" | "zhihu" | "wechat_mp" | "web";

export interface ReferenceMediaItem {
  url: string;
  localPath?: string | null;
  width?: number | null;
  height?: number | null;
  type?: "image" | "video";
}

export interface ReferenceStats {
  views?: number | null;
  likes?: number | null;
  favorites?: number | null;
  comments?: number | null;
  shares?: number | null;
}

export interface ReferenceCommentItem {
  id?: string;
  author?: string;
  content: string;
  likes?: number | null;
  createdAt?: string | null;
  subComments?: Array<{
    author?: string;
    content: string;
    likes?: number | null;
  }>;
}

export interface ReferenceAnalysis {
  userNotes?: string;
  hook?: string;
  structure?: string;
  borrowAngle?: string;
}

export interface BloggerCapturePayload {
  platform?: ReferencePlatform | string;
  externalUserId: string;
  nickname: string;
  handle?: string | null;
  avatarUrl?: string | null;
  bio?: string | null;
  homepageUrl: string;
  followersCount?: number | string | null;
  likesCount?: number | string | null;
  notesCount?: number | string | null;
  tags?: string[];
  note?: string | null;
}

export interface ReferenceCapturePayload {
  kind?: ReferenceKind;
  platform?: ReferencePlatform;
  externalId?: string | null;
  sourceUrl: string;
  title: string;
  authorName?: string | null;
  authorHandle?: string | null;
  authorExternalId?: string | null;
  authorAvatarUrl?: string | null;
  authorHomepageUrl?: string | null;
  excerpt?: string | null;
  contentMd?: string | null;
  coverUrl?: string | null;
  media?: ReferenceMediaItem[];
  stats?: {
    views?: number | string | null;
    likes?: number | string | null;
    favorites?: number | string | null;
    comments?: number | string | null;
    shares?: number | string | null;
  };
  comments?: ReferenceCommentItem[];
  tags?: string[];
  analysis?: ReferenceAnalysis;
  publishedAt?: string | null;
  starred?: boolean;
  blogger?: BloggerCapturePayload | null;
}

export interface CreatorNoteMetricPayload {
  externalNoteId?: string | null;
  /** 人工确认的 P3b 发布实例 ID；存在时只允许关联该实例。 */
  publicationId?: string | null;
  title: string;
  url?: string | null;
  publishedAt?: string | null;
  views?: number | string | null;
  likes?: number | string | null;
  comments?: number | string | null;
  favorites?: number | string | null;
  shares?: number | string | null;
  netFollowers?: number | string | null;
  coverCtr?: number | string | null;
  avgWatchSeconds?: number | string | null;
  registrations?: number | string | null;
}

export interface ReferenceItemDto {
  id: string;
  accountId: string;
  bloggerId: string | null;
  bloggerName: string | null;
  kind: ReferenceKind;
  platform: ReferencePlatform;
  externalId: string | null;
  sourceUrl: string;
  dedupKey: string;
  title: string;
  authorName: string | null;
  authorHandle: string | null;
  authorAvatarUrl: string | null;
  authorHomepageUrl: string | null;
  excerpt: string | null;
  contentMd: string;
  coverUrl: string | null;
  localCoverPath: string | null;
  media: ReferenceMediaItem[];
  stats: ReferenceStats;
  comments: ReferenceCommentItem[];
  tags: string[];
  analysis: ReferenceAnalysis;
  starred: boolean;
  publishedAt: string | null;
  capturedAt: string;
  launchedTopicId: string | null;
  launchedContentId: string | null;
  launchedProjectId: string | null;
  launchedContentCode: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReferenceBloggerDto {
  id: string;
  accountId: string;
  platform: string;
  externalUserId: string;
  nickname: string;
  handle: string | null;
  avatarUrl: string | null;
  localAvatarPath: string | null;
  bio: string | null;
  homepageUrl: string;
  followersCount: number | null;
  likesCount: number | null;
  notesCount: number | null;
  tags: string[];
  note: string | null;
  lastCollectedAt: string | null;
  capturedNotesCount: number;
  avgLikes: number;
  topNoteTitle: string | null;
  createdAt: string;
  updatedAt: string;
}

function newId(prefix: string) {
  return `${prefix}_${crypto.randomUUID().slice(0, 10)}`;
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/**
 * 解析目标工作区账号：
 * 1. 显式传入的 accountKey（slug 或 id）
 * 2. settings.lastAccount
 * 3. 若指定了 preferPlatform，优先取该平台下的第一个活跃账号
 * 4. 任意第一个活跃账号
 */
export function resolveReferenceAccount(
  db: Db,
  accountKey?: string | null,
  preferPlatform?: "xhs" | "wechat_mp",
): ResolvedAccount {
  if (accountKey && accountKey.trim()) {
    const found = resolveAccountOrNull(db, accountKey.trim());
    if (found) return found;
  }
  const allActive = db
    .select()
    .from(accounts)
    .where(eq(accounts.status, "active"))
    .all();
  if (preferPlatform) {
    const matchPlat = allActive.find((a) => a.platform === preferPlatform);
    if (matchPlat) return resolveAccount(db, matchPlat.id);
  }
  try {
    const last = readAppSettings(db).lastAccount;
    const foundLast = resolveAccountOrNull(db, last);
    if (foundLast) return foundLast;
  } catch {
    /* ignore */
  }
  if (allActive[0]) {
    return resolveAccount(db, allActive[0].id);
  }
  throw new Error("当前工作台还没有任何账号工作区，请先在工作台创建一个账号");
}

/**
 * 从 URL 自动推断平台与条目类型
 */
export function inferPlatformAndKind(
  url: string,
  hintPlatform?: string | null,
  hintKind?: string | null,
): { platform: ReferencePlatform; kind: ReferenceKind; extractedId: string | null } {
  let u: URL | null = null;
  try {
    u = new URL(url);
  } catch {
    /* 非标准 URL */
  }
  const host = u?.hostname.toLowerCase() ?? "";
  const pathname = u?.pathname ?? "";

  if (
    hintPlatform === "xhs" ||
    host.includes("xiaohongshu.com") ||
    host.includes("rednote.com") ||
    host.includes("xhslink.com")
  ) {
    const m =
      pathname.match(/\/(?:explore|discovery\/item)\/([a-zA-Z0-9_-]{12,36})/) ??
      pathname.match(/\/user\/profile\/[^/]+\/([a-zA-Z0-9_-]{12,36})/);
    return {
      platform: "xhs",
      kind: (hintKind as ReferenceKind) || "xhs_note",
      extractedId: m?.[1] ?? null,
    };
  }

  if (hintPlatform === "zhihu" || host.includes("zhihu.com")) {
    const answerMatch = pathname.match(/\/answer\/(\d+)/);
    const articleMatch = pathname.match(/\/p\/(\d+)/);
    const isArticle = host.startsWith("zhuanlan.") || Boolean(articleMatch);
    return {
      platform: "zhihu",
      kind:
        (hintKind as ReferenceKind) ||
        (isArticle ? "zhihu_article" : "zhihu_answer"),
      extractedId: answerMatch?.[1] ?? articleMatch?.[1] ?? null,
    };
  }

  if (hintPlatform === "wechat_mp" || host.includes("mp.weixin.qq.com")) {
    const mid = u?.searchParams.get("mid") || u?.searchParams.get("__biz");
    const sn = u?.searchParams.get("sn");
    const shortMatch = pathname.match(/\/s\/([A-Za-z0-9_-]{8,40})/);
    return {
      platform: "wechat_mp",
      kind: (hintKind as ReferenceKind) || "wechat_article",
      extractedId: shortMatch?.[1] ?? (sn ? `${mid ?? "wx"}_${sn}` : null),
    };
  }

  return {
    platform: (hintPlatform as ReferencePlatform) || "web",
    kind: (hintKind as ReferenceKind) || "web_article",
    extractedId: null,
  };
}

/**
 * 计算归一化去重键：
 * - 优先 `<platform>:<externalId>`
 * - 否则去掉 URL hash 和常见追踪参数（注意：sourceUrl 本身原样保留 xsec_token！）
 */
export function buildReferenceDedupKey(input: {
  sourceUrl: string;
  platform?: string | null;
  kind?: string | null;
  externalId?: string | null;
}): {
  dedupKey: string;
  platform: ReferencePlatform;
  kind: ReferenceKind;
  externalId: string | null;
} {
  const inferred = inferPlatformAndKind(input.sourceUrl, input.platform, input.kind);
  const extId = (input.externalId?.trim() || inferred.extractedId || "").trim() || null;
  if (extId) {
    return {
      dedupKey: `${inferred.platform}:${extId}`,
      platform: inferred.platform,
      kind: inferred.kind,
      externalId: extId,
    };
  }
  try {
    const u = new URL(input.sourceUrl.trim());
    u.hash = "";
    for (const k of [
      "utm_source",
      "utm_medium",
      "utm_campaign",
      "utm_term",
      "utm_content",
      "spm",
      "from",
      "isappinstalled",
      "xsec_token",
      "xsec_source",
    ]) {
      u.searchParams.delete(k);
    }
    return {
      dedupKey: `${inferred.platform}:url:${u.toString()}`,
      platform: inferred.platform,
      kind: inferred.kind,
      externalId: null,
    };
  } catch {
    return {
      dedupKey: `${inferred.platform}:raw:${input.sourceUrl.trim().slice(0, 240)}`,
      platform: inferred.platform,
      kind: inferred.kind,
      externalId: null,
    };
  }
}

function buildExcerpt(contentMd: string, explicitExcerpt?: string | null): string {
  if (explicitExcerpt && explicitExcerpt.trim()) {
    return explicitExcerpt.trim().slice(0, 220);
  }
  const plain = contentMd
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[#>*`~_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return plain.slice(0, 200);
}

function normalizeStats(
  raw?: ReferenceCapturePayload["stats"],
  prev?: ReferenceStats,
): ReferenceStats {
  const views = parseMetricNumber(raw?.views) ?? prev?.views ?? null;
  const likes = parseMetricNumber(raw?.likes) ?? prev?.likes ?? null;
  const favorites = parseMetricNumber(raw?.favorites) ?? prev?.favorites ?? null;
  const comments = parseMetricNumber(raw?.comments) ?? prev?.comments ?? null;
  const shares = parseMetricNumber(raw?.shares) ?? prev?.shares ?? null;
  return { views, likes, favorites, comments, shares };
}

/**
 * 尝试将远程封面缓存至 data/assets/references/<accountSlug>/ 下，失败时静默降级返回 null
 */
async function tryDownloadCoverToAssets(opts: {
  coverUrl: string;
  dataDir: string;
  accountSlug: string;
  entryId: string;
}): Promise<string | null> {
  const { coverUrl, dataDir, accountSlug, entryId } = opts;
  if (!coverUrl || !/^https?:\/\//i.test(coverUrl)) return null;
  try {
    const res = await fetch(coverUrl, {
      signal: AbortSignal.timeout(6000),
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Referer: coverUrl.includes("xhscdn.com") ? "https://www.xiaohongshu.com/" : "",
      },
    });
    if (!res.ok) return null;
    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
    const ext = contentType.includes("webp")
      ? "webp"
      : contentType.includes("png")
        ? "png"
        : "jpg";
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength < 200 || buf.byteLength > 15 * 1024 * 1024) return null;

    const relPath = path.join("references", accountSlug, `${entryId}_cover.${ext}`);
    const absPath = path.join(dataDir, "assets", relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, buf);
    return relPath.replace(/\\/g, "/");
  } catch {
    return null;
  }
}

/**
 * 幂等收录或更新对标博主
 */
export function upsertReferenceBlogger(
  db: Db,
  input: {
    account?: string | null;
    blogger: BloggerCapturePayload;
  },
): { blogger: typeof referenceBloggers.$inferSelect; created: boolean } {
  const acct = resolveReferenceAccount(db, input.account);
  const b = input.blogger;
  const platform = (b.platform?.trim() || "xhs") as ReferencePlatform;
  const externalUserId = b.externalUserId.trim();
  if (!externalUserId) {
    throw new Error("对标博主缺少 externalUserId");
  }
  const nowIso = new Date().toISOString();
  const followersCount = parseMetricNumber(b.followersCount);
  const likesCount = parseMetricNumber(b.likesCount);
  const notesCount = parseMetricNumber(b.notesCount);

  const existing = db
    .select()
    .from(referenceBloggers)
    .where(
      and(
        eq(referenceBloggers.accountId, acct.id),
        eq(referenceBloggers.platform, platform),
        eq(referenceBloggers.externalUserId, externalUserId),
      ),
    )
    .get();

  if (existing) {
    const prevTags = safeJsonParse<string[]>(existing.tags, []);
    const mergedTags = Array.from(new Set([...prevTags, ...(b.tags ?? [])])).filter(Boolean);
    db.update(referenceBloggers)
      .set({
        nickname: b.nickname.trim() || existing.nickname,
        handle: b.handle?.trim() || existing.handle,
        avatarUrl: b.avatarUrl?.trim() || existing.avatarUrl,
        bio: b.bio?.trim() || existing.bio,
        homepageUrl: b.homepageUrl.trim() || existing.homepageUrl,
        followersCount: followersCount ?? existing.followersCount,
        likesCount: likesCount ?? existing.likesCount,
        notesCount: notesCount ?? existing.notesCount,
        tags: JSON.stringify(mergedTags),
        note: b.note !== undefined ? b.note : existing.note,
        lastCollectedAt: nowIso,
        updatedAt: nowIso,
      })
      .where(eq(referenceBloggers.id, existing.id))
      .run();

    return {
      blogger: db
        .select()
        .from(referenceBloggers)
        .where(eq(referenceBloggers.id, existing.id))
        .get()!,
      created: false,
    };
  }

  const id = newId("refb");
  db.insert(referenceBloggers)
    .values({
      id,
      accountId: acct.id,
      platform,
      externalUserId,
      nickname: b.nickname.trim() || "未命名博主",
      handle: b.handle?.trim() || null,
      avatarUrl: b.avatarUrl?.trim() || null,
      localAvatarPath: null,
      bio: b.bio?.trim() || null,
      homepageUrl: b.homepageUrl.trim(),
      followersCount,
      likesCount,
      notesCount,
      tags: JSON.stringify(Array.from(new Set(b.tags ?? [])).filter(Boolean)),
      note: b.note ?? null,
      lastCollectedAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    })
    .run();

  return {
    blogger: db
      .select()
      .from(referenceBloggers)
      .where(eq(referenceBloggers.id, id))
      .get()!,
    created: true,
  };
}

/**
 * 幂等收录或增量更新参考库条目
 */
export async function captureReferenceItem(
  db: Db,
  input: {
    account?: string | null;
    item: ReferenceCapturePayload;
    bloggerId?: string | null;
    downloadCover?: boolean;
    dataDir?: string;
  },
): Promise<{
  entry: ReferenceItemDto;
  duplicate: boolean;
  updated: boolean;
  bloggerId: string | null;
}> {
  const acct = resolveReferenceAccount(db, input.account);
  const raw = input.item;
  const sourceUrl = raw.sourceUrl?.trim();
  if (!sourceUrl) {
    throw new Error("参考条目缺少 sourceUrl");
  }
  const title = (raw.title ?? "").trim() || "未命名参考内容";
  const dedup = buildReferenceDedupKey({
    sourceUrl,
    platform: raw.platform,
    kind: raw.kind,
    externalId: raw.externalId,
  });

  // 如果附带了博主信息或小红书作者 ID，自动建立/关联对标博主
  let bloggerId: string | null = input.bloggerId ?? null;
  if (!bloggerId && raw.blogger && raw.blogger.externalUserId) {
    const res = upsertReferenceBlogger(db, {
      account: acct.id,
      blogger: raw.blogger,
    });
    bloggerId = res.blogger.id;
  } else if (
    !bloggerId &&
    dedup.platform === "xhs" &&
    raw.authorExternalId &&
    raw.authorName
  ) {
    const res = upsertReferenceBlogger(db, {
      account: acct.id,
      blogger: {
        platform: "xhs",
        externalUserId: raw.authorExternalId,
        nickname: raw.authorName,
        handle: raw.authorHandle ?? null,
        avatarUrl: raw.authorAvatarUrl ?? null,
        homepageUrl:
          raw.authorHomepageUrl ||
          `https://www.xiaohongshu.com/user/profile/${raw.authorExternalId}`,
      },
    });
    bloggerId = res.blogger.id;
  }

  const nowIso = new Date().toISOString();
  const existing = db
    .select()
    .from(referenceItems)
    .where(
      and(
        eq(referenceItems.accountId, acct.id),
        eq(referenceItems.dedupKey, dedup.dedupKey),
      ),
    )
    .get();

  if (existing) {
    const prevStats = safeJsonParse<ReferenceStats>(existing.statsJson, {});
    const nextStats = normalizeStats(raw.stats, prevStats);

    const prevMedia = safeJsonParse<ReferenceMediaItem[]>(existing.mediaJson, []);
    const nextMedia =
      raw.media && raw.media.length >= prevMedia.length ? raw.media : prevMedia;

    const prevComments = safeJsonParse<ReferenceCommentItem[]>(
      existing.commentsJson,
      [],
    );
    const nextComments =
      raw.comments && raw.comments.length > 0 ? raw.comments : prevComments;

    const prevTags = safeJsonParse<string[]>(existing.tags, []);
    const nextTags = Array.from(new Set([...prevTags, ...(raw.tags ?? [])])).filter(
      Boolean,
    );

    const prevAnalysis = safeJsonParse<ReferenceAnalysis>(existing.analysisJson, {});
    const nextAnalysis: ReferenceAnalysis = {
      ...prevAnalysis,
      ...(raw.analysis ?? {}),
    };

    const incomingMd = (raw.contentMd ?? "").trim();
    const nextContentMd =
      incomingMd.length >= existing.contentMd.length
        ? incomingMd || existing.contentMd
        : existing.contentMd;
    const nextExcerpt = buildExcerpt(
      nextContentMd,
      raw.excerpt || existing.excerpt,
    );

    // 若新链接带有 xsec_token，优先用新链接更新以防原帖 404
    const nextSourceUrl =
      sourceUrl.includes("xsec_token=") || !existing.sourceUrl.includes("xsec_token=")
        ? sourceUrl
        : existing.sourceUrl;

    const nextCoverUrl =
      raw.coverUrl?.trim() ||
      existing.coverUrl ||
      nextMedia[0]?.url ||
      null;

    let localCoverPath = existing.localCoverPath;
    if (
      !localCoverPath &&
      input.downloadCover !== false &&
      input.dataDir &&
      nextCoverUrl
    ) {
      localCoverPath = await tryDownloadCoverToAssets({
        coverUrl: nextCoverUrl,
        dataDir: input.dataDir,
        accountSlug: acct.slug,
        entryId: existing.id,
      });
    }

    db.update(referenceItems)
      .set({
        bloggerId: bloggerId ?? existing.bloggerId,
        title: title !== "未命名参考内容" ? title : existing.title,
        sourceUrl: nextSourceUrl,
        authorName: raw.authorName?.trim() || existing.authorName,
        authorHandle: raw.authorHandle?.trim() || existing.authorHandle,
        authorAvatarUrl: raw.authorAvatarUrl?.trim() || existing.authorAvatarUrl,
        authorHomepageUrl: raw.authorHomepageUrl?.trim() || existing.authorHomepageUrl,
        excerpt: nextExcerpt,
        contentMd: nextContentMd,
        coverUrl: nextCoverUrl,
        localCoverPath,
        mediaJson: JSON.stringify(nextMedia),
        statsJson: JSON.stringify(nextStats),
        commentsJson: JSON.stringify(nextComments),
        tags: JSON.stringify(nextTags),
        analysisJson: JSON.stringify(nextAnalysis),
        starred:
          raw.starred !== undefined ? Boolean(raw.starred) : Boolean(existing.starred),
        publishedAt: raw.publishedAt || existing.publishedAt,
        capturedAt: nowIso,
        updatedAt: nowIso,
      })
      .where(eq(referenceItems.id, existing.id))
      .run();

    const dto = getReferenceItemDetail(db, existing.id)!;
    return {
      entry: dto,
      duplicate: true,
      updated: true,
      bloggerId: dto.bloggerId,
    };
  }

  const id = newId("refi");
  const contentMd = (raw.contentMd ?? "").trim();
  const excerpt = buildExcerpt(contentMd, raw.excerpt);
  const media = raw.media ?? [];
  const coverUrl = raw.coverUrl?.trim() || media[0]?.url || null;
  const stats = normalizeStats(raw.stats);
  const comments = raw.comments ?? [];
  const tags = Array.from(new Set(raw.tags ?? [])).filter(Boolean);
  const analysis = raw.analysis ?? {};

  let localCoverPath: string | null = null;
  if (input.downloadCover !== false && input.dataDir && coverUrl) {
    localCoverPath = await tryDownloadCoverToAssets({
      coverUrl,
      dataDir: input.dataDir,
      accountSlug: acct.slug,
      entryId: id,
    });
  }

  db.insert(referenceItems)
    .values({
      id,
      accountId: acct.id,
      bloggerId,
      kind: dedup.kind,
      platform: dedup.platform,
      externalId: dedup.externalId,
      sourceUrl,
      dedupKey: dedup.dedupKey,
      title,
      authorName: raw.authorName?.trim() || null,
      authorHandle: raw.authorHandle?.trim() || null,
      authorAvatarUrl: raw.authorAvatarUrl?.trim() || null,
      authorHomepageUrl: raw.authorHomepageUrl?.trim() || null,
      excerpt,
      contentMd,
      coverUrl,
      localCoverPath,
      mediaJson: JSON.stringify(media),
      statsJson: JSON.stringify(stats),
      commentsJson: JSON.stringify(comments),
      tags: JSON.stringify(tags),
      analysisJson: JSON.stringify(analysis),
      starred: Boolean(raw.starred),
      publishedAt: raw.publishedAt || null,
      capturedAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    })
    .run();

  const dto = getReferenceItemDetail(db, id)!;
  return {
    entry: dto,
    duplicate: false,
    updated: false,
    bloggerId: dto.bloggerId,
  };
}

/**
 * 批量收录对标博主及其近期作品列表
 */
export async function captureBloggerWithNotes(
  db: Db,
  input: {
    account?: string | null;
    blogger: BloggerCapturePayload;
    notes?: ReferenceCapturePayload[];
    downloadCover?: boolean;
    dataDir?: string;
  },
): Promise<{
  blogger: ReferenceBloggerDto;
  created: boolean;
  notesImported: number;
  notesUpdated: number;
}> {
  const acct = resolveReferenceAccount(db, input.account);
  const { blogger, created } = upsertReferenceBlogger(db, {
    account: acct.id,
    blogger: input.blogger,
  });

  let notesImported = 0;
  let notesUpdated = 0;
  for (const note of input.notes ?? []) {
    const res = await captureReferenceItem(db, {
      account: acct.id,
      bloggerId: blogger.id,
      downloadCover: input.downloadCover,
      dataDir: input.dataDir,
      item: {
        ...note,
        platform: (note.platform ?? blogger.platform) as ReferencePlatform,
        authorName: note.authorName || blogger.nickname,
        authorHandle: note.authorHandle || blogger.handle,
        authorAvatarUrl: note.authorAvatarUrl || blogger.avatarUrl,
        authorHomepageUrl: note.authorHomepageUrl || blogger.homepageUrl,
      },
    });
    if (res.duplicate) {
      notesUpdated += 1;
    } else {
      notesImported += 1;
    }
  }

  const allBloggers = listReferenceBloggers(db, acct.id);
  const dto = allBloggers.find((b) => b.id === blogger.id)!;
  return {
    blogger: dto,
    created,
    notesImported,
    notesUpdated,
  };
}

function rowToItemDto(
  row: typeof referenceItems.$inferSelect,
  bloggerMap: Map<string, string>,
  workIdByProject: Map<string, string> = new Map(),
): ReferenceItemDto {
  return {
    id: row.id,
    accountId: row.accountId,
    bloggerId: row.bloggerId,
    bloggerName: row.bloggerId ? (bloggerMap.get(row.bloggerId) ?? null) : null,
    kind: row.kind as ReferenceKind,
    platform: row.platform as ReferencePlatform,
    externalId: row.externalId,
    sourceUrl: row.sourceUrl,
    dedupKey: row.dedupKey,
    title: row.title,
    authorName: row.authorName,
    authorHandle: row.authorHandle,
    authorAvatarUrl: row.authorAvatarUrl,
    authorHomepageUrl: row.authorHomepageUrl,
    excerpt: row.excerpt,
    contentMd: row.contentMd,
    coverUrl: row.coverUrl,
    localCoverPath: row.localCoverPath,
    media: safeJsonParse<ReferenceMediaItem[]>(row.mediaJson, []),
    stats: safeJsonParse<ReferenceStats>(row.statsJson, {}),
    comments: safeJsonParse<ReferenceCommentItem[]>(row.commentsJson, []),
    tags: safeJsonParse<string[]>(row.tags, []),
    analysis: safeJsonParse<ReferenceAnalysis>(row.analysisJson, {}),
    starred: Boolean(row.starred),
    publishedAt: row.publishedAt,
    capturedAt: row.capturedAt,
    launchedTopicId: row.launchedTopicId,
    // 旧 launchedContentId 无法可靠映射到 P3b 作品，保留空态且不查询旧表。
    launchedContentId: null,
    launchedProjectId: row.launchedProjectId,
    launchedContentCode: row.launchedProjectId ? (workIdByProject.get(row.launchedProjectId) ?? null) : null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * 查询参考库列表 + 分类计数（供 R2 带数量筛选 Pill 直接使用）
 */
/**
 * 参考库的可见范围：同空间所有账号（空间级共享）。
 * 采集归属仍记在各自的 account_id 上，这里只影响「谁能看到」，不改变归属。
 */
function referenceScopeAccountIds(db: Db, accountId: string): string[] {
  const row = db
    .select({ workspaceId: accounts.workspaceId })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .get();
  const wsId = row?.workspaceId;
  if (!wsId) return [accountId];
  const rows = db
    .select({ id: accounts.id })
    .from(accounts)
    .where(eq(accounts.workspaceId, wsId))
    .all();
  return rows.length > 1 ? rows.map((r) => r.id) : [accountId];
}

export function listReferenceItems(
  db: Db,
  query: {
    account?: string | null;
    /** L1：按工作空间查询。传了它就不再靠 account 反推空间，0 账号空间返回空 */
    workspaceId?: string | null;
    platform?: string | null;
    kind?: string | null;
    bloggerId?: string | null;
    tag?: string | null;
    starred?: boolean;
    q?: string | null;
    sort?: "captured_desc" | "likes_desc" | "favorites_desc" | "published_desc";
  } = {},
): {
  items: ReferenceItemDto[];
  counts: {
    total: number;
    xhs: number;
    zhihu: number;
    wechat_mp: number;
    web: number;
    starred: number;
    bloggers: number;
  };
  allTags: Array<{ tag: string; count: number }>;
} {
  const acct = resolveReferenceAccount(db, query.account);
  /* L1：按工作空间查询；0 账号空间直接返回空，避免回退到其他空间的账号 */
  const scopeIds = query.workspaceId
    ? db
        .select({ id: accounts.id })
        .from(accounts)
        .where(eq(accounts.workspaceId, query.workspaceId))
        .all()
        .map((r) => r.id)
    : referenceScopeAccountIds(db, acct.id);
  if (scopeIds.length === 0) {
    return {
      items: [],
      counts: { total: 0, xhs: 0, zhihu: 0, wechat_mp: 0, web: 0, starred: 0, bloggers: 0 },
      allTags: [],
    };
  }
  const scopeId = scopeIds[0] ?? acct.id;
  const itemsWhere =
    scopeIds.length > 1
      ? inArray(referenceItems.accountId, scopeIds)
      : eq(referenceItems.accountId, scopeId);
  const bloggersWhere =
    scopeIds.length > 1
      ? inArray(referenceBloggers.accountId, scopeIds)
      : eq(referenceBloggers.accountId, scopeId);
  const allRows = db
    .select()
    .from(referenceItems)
    .where(itemsWhere)
    .orderBy(desc(referenceItems.capturedAt))
    .all();

  const bloggerRows = db
    .select()
    .from(referenceBloggers)
    .where(bloggersWhere)
    .all();
  const bloggerMap = new Map(bloggerRows.map((b) => [b.id, b.nickname]));

  const projectIds = Array.from(new Set(allRows.map((r) => r.launchedProjectId).filter((id): id is string => Boolean(id))));
  const workIdByProject = new Map<string, string>();
  if (projectIds.length > 0) {
    for (const work of db.select().from(contentWorks).where(inArray(contentWorks.projectId, projectIds)).orderBy(contentWorks.createdAt).all()) {
      if (!workIdByProject.has(work.projectId)) workIdByProject.set(work.projectId, work.id);
    }
  }
  const allDtos = allRows.map((r) => rowToItemDto(r, bloggerMap, workIdByProject));

  const counts = {
    total: allDtos.length,
    xhs: allDtos.filter((i) => i.platform === "xhs").length,
    zhihu: allDtos.filter((i) => i.platform === "zhihu").length,
    wechat_mp: allDtos.filter((i) => i.platform === "wechat_mp").length,
    web: allDtos.filter((i) => i.platform === "web").length,
    starred: allDtos.filter((i) => i.starred).length,
    bloggers: bloggerRows.length,
  };

  const tagCounter = new Map<string, number>();
  for (const item of allDtos) {
    for (const t of item.tags) {
      tagCounter.set(t, (tagCounter.get(t) ?? 0) + 1);
    }
  }
  const allTags = [...tagCounter.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 30)
    .map(([tag, count]) => ({ tag, count }));

  let filtered = allDtos;
  if (query.platform && query.platform !== "all") {
    filtered = filtered.filter((i) => i.platform === query.platform);
  }
  if (query.kind) {
    filtered = filtered.filter((i) => i.kind === query.kind);
  }
  if (query.bloggerId) {
    filtered = filtered.filter((i) => i.bloggerId === query.bloggerId);
  }
  if (query.starred) {
    filtered = filtered.filter((i) => i.starred);
  }
  if (query.tag) {
    filtered = filtered.filter((i) => i.tags.includes(query.tag!));
  }
  if (query.q && query.q.trim()) {
    const kw = query.q.trim().toLowerCase();
    filtered = filtered.filter(
      (i) =>
        i.title.toLowerCase().includes(kw) ||
        (i.authorName ?? "").toLowerCase().includes(kw) ||
        i.contentMd.toLowerCase().includes(kw) ||
        i.tags.some((t) => t.toLowerCase().includes(kw)) ||
        (i.analysis.userNotes ?? "").toLowerCase().includes(kw),
    );
  }

  const sort = query.sort ?? "captured_desc";
  if (sort === "likes_desc") {
    filtered = [...filtered].sort(
      (a, b) => (b.stats.likes ?? 0) - (a.stats.likes ?? 0),
    );
  } else if (sort === "favorites_desc") {
    filtered = [...filtered].sort(
      (a, b) => (b.stats.favorites ?? 0) - (a.stats.favorites ?? 0),
    );
  } else if (sort === "published_desc") {
    filtered = [...filtered].sort((a, b) =>
      (b.publishedAt ?? b.capturedAt).localeCompare(a.publishedAt ?? a.capturedAt),
    );
  } else {
    filtered = [...filtered].sort((a, b) =>
      b.capturedAt.localeCompare(a.capturedAt),
    );
  }

  return { items: filtered, counts, allTags };
}

export function getReferenceItemDetail(db: Db, id: string, workspaceId?: string | null): ReferenceItemDto | null {
  const row = db
    .select()
    .from(referenceItems)
    .innerJoin(accounts, eq(referenceItems.accountId, accounts.id))
    .where(workspaceId
      ? and(eq(referenceItems.id, id), eq(accounts.workspaceId, workspaceId))
      : eq(referenceItems.id, id))
    .get()?.reference_items;
  if (!row) return null;

  const blogger = row.bloggerId
    ? db
        .select()
        .from(referenceBloggers)
        .where(eq(referenceBloggers.id, row.bloggerId))
        .get()
    : null;
  const work = row.launchedProjectId
    ? db.select({ id: contentWorks.id }).from(contentWorks).where(eq(contentWorks.projectId, row.launchedProjectId)).orderBy(contentWorks.createdAt).get()
    : null;
  return rowToItemDto(
    row,
    new Map(blogger ? [[blogger.id, blogger.nickname]] : []),
    new Map(work ? [[row.launchedProjectId!, work.id]] : []),
  );
}

export function updateReferenceItem(
  db: Db,
  id: string,
  patch: {
    title?: string;
    contentMd?: string;
    tags?: string[];
    starred?: boolean;
    analysis?: Partial<ReferenceAnalysis>;
  },
  workspaceId?: string | null,
): ReferenceItemDto {
  const owned = getReferenceItemDetail(db, id, workspaceId);
  if (!owned) throw new Error("未找到该参考条目");
  const existing = db
    .select()
    .from(referenceItems)
    .where(eq(referenceItems.id, id))
    .get();
  if (!existing) {
    throw new Error("未找到该参考条目");
  }
  const nowIso = new Date().toISOString();
  const prevAnalysis = safeJsonParse<ReferenceAnalysis>(existing.analysisJson, {});
  const nextAnalysis = patch.analysis
    ? { ...prevAnalysis, ...patch.analysis }
    : prevAnalysis;
  const nextMd =
    patch.contentMd !== undefined ? patch.contentMd : existing.contentMd;

  db.update(referenceItems)
    .set({
      title: patch.title?.trim() || existing.title,
      contentMd: nextMd,
      excerpt:
        patch.contentMd !== undefined
          ? buildExcerpt(nextMd)
          : existing.excerpt,
      tags:
        patch.tags !== undefined
          ? JSON.stringify(Array.from(new Set(patch.tags)).filter(Boolean))
          : existing.tags,
      starred:
        patch.starred !== undefined ? Boolean(patch.starred) : existing.starred,
      analysisJson: JSON.stringify(nextAnalysis),
      updatedAt: nowIso,
    })
    .where(eq(referenceItems.id, id))
    .run();

  return getReferenceItemDetail(db, id, workspaceId)!;
}

export function deleteReferenceItem(db: Db, id: string, dataDir?: string, workspaceId?: string | null): void {
  const existing = getReferenceItemDetail(db, id, workspaceId);
  if (!existing) return;

  if (dataDir && existing.localCoverPath) {
    try {
      const abs = path.join(dataDir, "assets", existing.localCoverPath);
      if (fs.existsSync(abs)) fs.unlinkSync(abs);
    } catch {
      /* ignore */
    }
  }
  db.delete(referenceItems).where(eq(referenceItems.id, id)).run();
}

export function listReferenceBloggers(
  db: Db,
  accountKey?: string | null,
  workspaceId?: string | null,
): ReferenceBloggerDto[] {
  const acct = resolveReferenceAccount(db, accountKey);
  // 博主视图同样按空间共享，与参考条目保持一致；0 账号空间返回空。
  const scopeIds = workspaceId
    ? db
        .select({ id: accounts.id })
        .from(accounts)
        .where(eq(accounts.workspaceId, workspaceId))
        .all()
        .map((r) => r.id)
    : referenceScopeAccountIds(db, acct.id);
  if (scopeIds.length === 0) return [];
  const scopeId = scopeIds[0] ?? acct.id;
  const bloggersWhere =
    scopeIds.length > 1
      ? inArray(referenceBloggers.accountId, scopeIds)
      : eq(referenceBloggers.accountId, scopeId);
  const itemsWhere =
    scopeIds.length > 1
      ? inArray(referenceItems.accountId, scopeIds)
      : eq(referenceItems.accountId, scopeId);
  const bloggers = db
    .select()
    .from(referenceBloggers)
    .where(bloggersWhere)
    .orderBy(desc(referenceBloggers.updatedAt))
    .all();

  const items = db
    .select()
    .from(referenceItems)
    .where(itemsWhere)
    .all();

  return bloggers.map((b) => {
    const bNotes = items.filter((i) => i.bloggerId === b.id);
    let totalLikes = 0;
    let topLikes = -1;
    let topNoteTitle: string | null = null;
    for (const n of bNotes) {
      const st = safeJsonParse<ReferenceStats>(n.statsJson, {});
      const lk = st.likes ?? 0;
      totalLikes += lk;
      if (lk > topLikes) {
        topLikes = lk;
        topNoteTitle = n.title;
      }
    }
    return {
      id: b.id,
      accountId: b.accountId,
      platform: b.platform,
      externalUserId: b.externalUserId,
      nickname: b.nickname,
      handle: b.handle,
      avatarUrl: b.avatarUrl,
      localAvatarPath: b.localAvatarPath,
      bio: b.bio,
      homepageUrl: b.homepageUrl,
      followersCount: b.followersCount,
      likesCount: b.likesCount,
      notesCount: b.notesCount,
      tags: safeJsonParse<string[]>(b.tags, []),
      note: b.note,
      lastCollectedAt: b.lastCollectedAt,
      capturedNotesCount: bNotes.length,
      avgLikes: bNotes.length > 0 ? Math.round(totalLikes / bNotes.length) : 0,
      topNoteTitle,
      createdAt: b.createdAt,
      updatedAt: b.updatedAt,
    };
  });
}

export function deleteReferenceBlogger(
  db: Db,
  id: string,
  opts: { deleteNotes?: boolean; dataDir?: string; workspaceId?: string | null } = {},
): void {
  const blogger = db.select().from(referenceBloggers).innerJoin(accounts, eq(referenceBloggers.accountId, accounts.id))
    .where(opts.workspaceId
      ? and(eq(referenceBloggers.id, id), eq(accounts.workspaceId, opts.workspaceId))
      : eq(referenceBloggers.id, id)).get()?.reference_bloggers;
  if (!blogger) throw new Error("未找到该博主");
  if (opts.deleteNotes) {
    const related = db
      .select({ id: referenceItems.id })
      .from(referenceItems)
      .where(eq(referenceItems.bloggerId, id))
      .all();
    for (const r of related) {
      deleteReferenceItem(db, r.id, opts.dataDir, opts.workspaceId);
    }
  }
  db.delete(referenceBloggers).where(eq(referenceBloggers.id, id)).run();
}

/**
 * 插件心跳与当前 URL 状态查询
 */
export function getExtensionStatus(
  db: Db,
  opts: { account?: string | null; url?: string | null } = {},
) {
  const allAccounts = listAccounts(db);
  if (allAccounts.length === 0) {
    return {
      ok: true,
      version: "0.1.0",
      activeAccount: null,
      accounts: [],
      existingEntry: null,
    };
  }
  const active = resolveReferenceAccount(db, opts.account);
  let existingEntry: {
    id: string;
    title: string;
    capturedAt: string;
    starred: boolean;
    tags: string[];
    userNotes: string;
  } | null = null;

  if (opts.url && opts.url.trim()) {
    const dedup = buildReferenceDedupKey({ sourceUrl: opts.url.trim() });
    const row = db
      .select()
      .from(referenceItems)
      .where(
        and(
          eq(referenceItems.accountId, active.id),
          eq(referenceItems.dedupKey, dedup.dedupKey),
        ),
      )
      .get();
    if (row) {
      const analysis = safeJsonParse<ReferenceAnalysis>(row.analysisJson, {});
      existingEntry = {
        id: row.id,
        title: row.title,
        capturedAt: row.capturedAt,
        starred: Boolean(row.starred),
        tags: safeJsonParse<string[]>(row.tags, []),
        userNotes: analysis.userNotes ?? "",
      };
    }
  }

  return {
    ok: true,
    version: "0.4.3",
    activeAccount: active.slug,
    activeAccountId: active.id,
    activeAccountName: active.name,
    activePlatform: active.platform,
    accounts: allAccounts.map((a) => ({
      id: a.id,
      slug: a.slug,
      name: a.name,
      platform: a.platform,
    })),
    existingEntry,
  };
}

function buildMaterialPayloadFromReference(item: ReferenceItemDto) {
  const topComments = item.comments
    .slice(0, 10)
    .map(
      (c, idx) =>
        `${idx + 1}. [${c.author || "读者"}${c.likes ? ` · 👍${c.likes}` : ""}]: ${c.content}`,
    );
  const excerptParts = [
    item.excerpt || item.contentMd.slice(0, 260),
    topComments.length > 0
      ? `【读者高频评论】\n${topComments.slice(0, 3).join("\n")}`
      : null,
  ].filter(Boolean);

  return {
    url: item.sourceUrl,
    title: `[参考·${item.platform === "xhs" ? "小红书" : item.platform === "zhihu" ? "知乎" : item.platform === "wechat_mp" ? "公众号" : "网页"}] ${item.title}`,
    excerpt: excerptParts.join("\n\n").slice(0, 800),
    facts: JSON.stringify({
      referenceId: item.id,
      platform: item.platform,
      kind: item.kind,
      authorName: item.authorName,
      stats: item.stats,
      tags: item.tags,
      analysis: item.analysis,
      contentMd: item.contentMd.slice(0, 6000),
      topComments,
    }),
    credibility: 0.85,
  };
}

/**
 * 从参考库一键转入选题池（同时写入关联 materials）
 */
export function convertReferenceToTopic(
  db: Db,
  referenceId: string,
  opts: {
    title?: string;
    angle?: string;
    plannedDate?: string | null;
    forceNew?: boolean;
  } = {},
): {
  topic: typeof topics.$inferSelect;
  created: boolean;
} {
  const item = getReferenceItemDetail(db, referenceId);
  if (!item) {
    throw new Error("未找到该参考条目");
  }

  if (!opts.forceNew && item.launchedTopicId) {
    const existingTopic = db
      .select()
      .from(topics)
      .where(eq(topics.id, item.launchedTopicId))
      .get();
    if (existingTopic) {
      return { topic: existingTopic, created: false };
    }
  }

  const nowIso = new Date().toISOString();
  const topicId = newId("topic");
  const title = (opts.title?.trim() || item.title).trim();
  const defaultAngle =
    opts.angle?.trim() ||
    item.analysis.borrowAngle?.trim() ||
    item.analysis.userNotes?.trim() ||
    `【情感共鸣】参考对标《${item.title}》（${item.authorName || item.platform}）拆解痛点与切入视角`;

  db.insert(topics)
    .values({
      id: topicId,
      accountId: item.accountId,
      title,
      angle: defaultAngle,
      score: JSON.stringify({
        source: "reference_library",
        referenceId: item.id,
        likes: item.stats.likes ?? null,
        favorites: item.stats.favorites ?? null,
      }),
      status: "inbox",
      plannedDate: opts.plannedDate ?? null,
      sourceInspirationIds: JSON.stringify([`ref:${item.id}`]),
      strategy: "single",
      createdAt: nowIso,
      updatedAt: nowIso,
    })
    .run();

  const mat = buildMaterialPayloadFromReference(item);
  db.insert(materials)
    .values({
      id: newId("mat"),
      topicId,
      url: mat.url,
      title: mat.title,
      excerpt: mat.excerpt,
      facts: mat.facts,
      credibility: mat.credibility,
      fetchedAt: item.capturedAt,
      createdAt: nowIso,
      updatedAt: nowIso,
    })
    .run();

  db.update(referenceItems)
    .set({ launchedTopicId: topicId, updatedAt: nowIso })
    .where(eq(referenceItems.id, item.id))
    .run();

  return {
    topic: db.select().from(topics).where(eq(topics.id, topicId)).get()!,
    created: true,
  };
}

/** 从参考库启动创作：创建内容项目、首件作品与项目选材。 */
export function launchContentFromReference(
  db: Db,
  referenceId: string,
  opts: { title?: string; angle?: string } = {},
) {
  const item = getReferenceItemDetail(db, referenceId);
  if (!item) throw new Error("未找到该参考条目");
  const existingProject = item.launchedProjectId
    ? db.select().from(contentProjects).where(eq(contentProjects.id, item.launchedProjectId)).get()
    : null;
  if (existingProject) {
    const work = db.select().from(contentWorks).where(eq(contentWorks.projectId, existingProject.id)).orderBy(contentWorks.createdAt).get();
    return { created: false, code: null, projectId: existingProject.id, workId: work?.id ?? null, content: null, notes: ["该参考条目已创建项目，直接打开对应项目"] };
  }
  const { topic } = convertReferenceToTopic(db, referenceId, { title: opts.title, angle: opts.angle });
  const launched = launchTopic(db, {
    topicId: topic.id,
    account: item.accountId,
    title: opts.title?.trim() || topic.title,
    angle: opts.angle?.trim() || topic.angle || undefined,
  });
  if (launched.projectId) {
    const mat = buildMaterialPayloadFromReference(item);
    db.transaction((tx) => {
      tx.insert(contentProjectMaterials).values({
        id: newId("pmat"),
        projectId: launched.projectId!,
        workspaceId: workspaceIdForAccount(db, item.accountId),
        sourceType: "reference",
        sourceId: item.id,
        title: item.title,
        excerpt: mat.excerpt,
        sourceUrl: item.sourceUrl,
        provenance: JSON.stringify({ authorName: item.authorName, capturedAt: item.capturedAt, userNotes: item.analysis.userNotes }),
      }).run();
      tx.update(referenceItems)
        .set({ launchedProjectId: launched.projectId, launchedTopicId: topic.id, updatedAt: new Date().toISOString() })
        .where(eq(referenceItems.id, item.id))
        .run();
    });
  }
  return launched;
}

function normalizeCreatorMetricUrl(raw: string | null | undefined): string | null {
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

function normalizeCreatorExternalId(raw: string | null | undefined): string | null {
  return raw?.trim().replace(/^\/+|\/+$/g, "") || null;
}

/**
 * 小红书创作者后台粉丝与作品表现数据回流。
 * 只按 external_id、精确 URL 或人工确认的 publicationId 关联发布实例；标题不参与匹配。
 */
export function syncCreatorMetricsFromExtension(
  db: Db,
  input: {
    account?: string | null;
    day?: string;
    followers?: {
      total: number | string;
      gain?: number | string | null;
      loss?: number | string | null;
    } | null;
    notes: CreatorNoteMetricPayload[];
    autoCreateMissingEpisodes?: boolean;
  },
): {
  ok: true;
  day: string;
  accountSlug: string;
  followerSaved: boolean;
  matchedCount: number;
  createdCount: number;
  updatedCodes: string[];
  matchedDetails: Array<{
    code: string;
    workId: string;
    publicationId: string;
    title: string;
    matchedBy: "external_id" | "url" | "manual";
  }>;
  unmatchedNotes: Array<{
    externalNoteId: string | null;
    title: string;
    views: number | null;
    likes: number | null;
    reason: string;
  }>;
} {
  const acct = resolveReferenceAccount(db, input.account, "xhs");
  const day = input.day?.trim() || chinaDay();
  let followerSaved = false;

  if (input.followers && input.followers.total != null && input.followers.total !== "") {
    const fRes = recordFollowerSnapshot(db, {
      accountKey: acct.id,
      platform: acct.platform,
      day,
      total: input.followers.total,
      gain: input.followers.gain,
      loss: input.followers.loss,
      source: "live",
    });
    followerSaved = fRes.saved;
  }

  const workspaceId = workspaceIdForAccount(db, acct.id);
  const publications = db
    .select()
    .from(workPublications)
    .where(and(eq(workPublications.accountId, acct.id), eq(workPublications.workspaceId, workspaceId)))
    .all();
  const workIds = Array.from(new Set(publications.map((p) => p.workId)));
  const works = workIds.length > 0
    ? db.select().from(contentWorks).where(and(
        eq(contentWorks.workspaceId, workspaceId),
        inArray(contentWorks.id, workIds),
      )).all()
    : [];
  const workById = new Map(works.map((w) => [w.id, w]));

  const matchedDetails: Array<{
    code: string;
    workId: string;
    publicationId: string;
    title: string;
    matchedBy: "external_id" | "url" | "manual";
  }> = [];
  const unmatchedNotes: Array<{
    externalNoteId: string | null;
    title: string;
    views: number | null;
    likes: number | null;
    reason: string;
  }> = [];
  let createdCount = 0;

  const collectedAt = new Date().toISOString();
  for (const note of input.notes) {
    const extId = normalizeCreatorExternalId(note.externalNoteId);
    const noteUrl = normalizeCreatorMetricUrl(note.url);
    const publicationId = note.publicationId?.trim() || null;
    let publication: (typeof publications)[number] | null = null;
    let matchedBy: "external_id" | "url" | "manual" = "external_id";

    if (publicationId) {
      publication = publications.find((p) => p.id === publicationId && p.platform === acct.platform) ?? null;
      matchedBy = "manual";
    } else if (extId) {
      const candidates = publications.filter((p) =>
        p.platform === acct.platform &&
        (normalizeCreatorExternalId(p.externalId) === extId || normalizeCreatorExternalId(p.platformMediaId) === extId),
      );
      publication = candidates.length === 1 ? candidates[0]! : null;
    } else if (noteUrl) {
      const candidates = publications.filter((p) =>
        p.platform === acct.platform && normalizeCreatorMetricUrl(p.url) === noteUrl,
      );
      publication = candidates.length === 1 ? candidates[0]! : null;
      matchedBy = "url";
    }

    const work = publication ? workById.get(publication.workId) : null;
    if (!publication || !work) {
      unmatchedNotes.push({
        externalNoteId: extId,
        title: note.title,
        views: parseMetricNumber(note.views),
        likes: parseMetricNumber(note.likes),
        reason: "未找到唯一可靠的发布实例；请先确认 external_id、URL 或人工指定 publicationId",
      });
      continue;
    }

    const extra: Record<string, unknown> = {};
    const netFollowers = parseMetricNumber(note.netFollowers);
    const registrations = parseMetricNumber(note.registrations);
    if (netFollowers != null) extra.netFollowers = netFollowers;
    if (registrations != null) extra.registrations = registrations;
    if (note.coverCtr != null && note.coverCtr !== "") extra.coverCtr = note.coverCtr;
    if (note.avgWatchSeconds != null && note.avgWatchSeconds !== "") {
      extra.avgWatchSeconds = note.avgWatchSeconds;
    }
    if (extId) extra.externalNoteId = extId;

    const metricInput = {
      workspaceId,
      workId: work.id,
      publicationId: publication.id,
      platform: acct.platform,
      day,
      views: parseMetricNumber(note.views),
      likes: parseMetricNumber(note.likes),
      comments: parseMetricNumber(note.comments),
      favorites: parseMetricNumber(note.favorites),
      shares: parseMetricNumber(note.shares),
      extra,
      source: "chrome",
    };
    db.transaction((tx) => {
      recordWorkMetric(tx as unknown as Db, { ...metricInput, collectedAt });
      recordWorkMetricSample(tx as unknown as Db, { ...metricInput, ts: collectedAt.slice(0, 16) });
    });

    matchedDetails.push({
      code: work.id,
      workId: work.id,
      publicationId: publication.id,
      title: note.title,
      matchedBy,
    });
  }

  return {
    ok: true,
    day,
    accountSlug: acct.slug,
    followerSaved,
    matchedCount: matchedDetails.length,
    createdCount,
    updatedCodes: Array.from(new Set(matchedDetails.map((m) => m.code))),
    matchedDetails,
    unmatchedNotes,
  };
}

// ---------------- 对标 YouMind：文章 AI 总览 + 三层树状结构 & 页内 AI 对话 ----------------

export interface ArticleOverviewNode {
  title: string;
  points: string[];
}

export interface ArticleOverviewSection {
  title: string;
  children: ArticleOverviewNode[];
}

export interface ArticleOverviewResult {
  ok: true;
  summary: string;
  sections: ArticleOverviewSection[];
  modelId: string;
  cached?: boolean;
  fallbackStructure?: boolean;
}

const overviewCache = new Map<
  string,
  { summary: string; sections: ArticleOverviewSection[]; modelId: string; at: number }
>();

function stripMarkdownImages(md: string): string {
  return md
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function buildFallbackOverview(title: string, contentMd: string): {
  summary: string;
  sections: ArticleOverviewSection[];
} {
  const plain = stripMarkdownImages(contentMd);
  const lines = plain
    .split(/\n+/)
    .map((l) => l.replace(/^#+\s*/, "").replace(/^>\s*/, "").trim())
    .filter((l) => l.length >= 6);
  const summary =
    lines.slice(0, 2).join(" ").slice(0, 140) ||
    `围绕《${title}》的核心观点与关键论据结构梳理。`;

  const chunks: string[][] = [];
  const step = Math.max(2, Math.ceil(lines.length / 2));
  for (let i = 0; i < lines.length && chunks.length < 2; i += step) {
    chunks.push(lines.slice(i, i + step));
  }
  const sections: ArticleOverviewSection[] = (chunks.length ? chunks : [lines]).map(
    (group, idx) => ({
      title: idx === 0 ? "核心观点与突破" : "关键路径与落地实践",
      children: [
        {
          title: (group[0] || title).slice(0, 18),
          points:
            group.slice(1, 4).map((p) => p.slice(0, 46)).length > 0
              ? group.slice(1, 4).map((p) => p.slice(0, 46))
              : [`**${(group[0] || title).slice(0, 38)}**`],
        },
      ],
    }),
  );
  return { summary, sections };
}

function parseOverviewJson(rawText: string): {
  summary: string;
  sections: ArticleOverviewSection[];
} | null {
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/, "")
    .trim();
  const tryParse = (s: string) => {
    try {
      const obj = JSON.parse(s) as {
        summary?: unknown;
        sections?: Array<{
          title?: unknown;
          children?: Array<{ title?: unknown; points?: unknown[] }>;
        }>;
      };
      if (!obj || typeof obj.summary !== "string" || !Array.isArray(obj.sections)) {
        return null;
      }
      const sections: ArticleOverviewSection[] = obj.sections
        .map((sec) => ({
          title: String(sec?.title ?? "").trim(),
          children: Array.isArray(sec?.children)
            ? sec.children
                .map((ch) => ({
                  title: String(ch?.title ?? "").trim(),
                  points: Array.isArray(ch?.points)
                    ? ch.points.map((p) => String(p ?? "").trim()).filter(Boolean)
                    : [],
                }))
                .filter((ch) => ch.title)
            : [],
        }))
        .filter((sec) => sec.title && sec.children.length > 0);
      if (sections.length === 0) return null;
      return { summary: obj.summary.trim(), sections };
    } catch {
      return null;
    }
  };
  const direct = tryParse(cleaned);
  if (direct) return direct;
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start >= 0 && end > start) {
    return tryParse(cleaned.slice(start, end + 1));
  }
  return null;
}

function recordExtensionRun(
  db: Db,
  args: {
    endpoint: "extension/overview" | "extension/chat";
    status: "done" | "failed";
    modelId: string | null;
    note?: string;
    usage?: { inputTokens?: number; outputTokens?: number } | null;
    title?: string;
  },
): void {
  try {
    db.insert(agentRuns)
      .values({
        id: newId("run"),
        agent: "extension",
        stage: args.endpoint,
        model: args.modelId,
        messages: JSON.stringify(
          args.title
            ? [{ role: "user", content: `[${args.endpoint}] ${args.title}` }]
            : [],
        ),
        status: args.status,
        usage: JSON.stringify({
          endpoint: args.endpoint,
          note: args.note ?? null,
          inputTokens: args.usage?.inputTokens ?? null,
          outputTokens: args.usage?.outputTokens ?? null,
        }),
        cost: 0,
      })
      .run();
  } catch {
    /* 记录失败不影响主流程 */
  }
}

export async function generateArticleOverview(
  db: Db,
  input: {
    title: string;
    contentMd: string;
    authorName?: string | null;
    sourceUrl?: string | null;
    forceRefresh?: boolean;
  },
): Promise<ArticleOverviewResult> {
  const title = (input.title || "未命名文章").trim();
  const contentMd = stripMarkdownImages(input.contentMd || "");
  const cacheKey = `${input.sourceUrl?.trim() || title}::${contentMd.length}`;

  if (!input.forceRefresh) {
    const cached = overviewCache.get(cacheKey);
    if (cached && Date.now() - cached.at < 30 * 60 * 1000) {
      return {
        ok: true,
        summary: cached.summary,
        sections: cached.sections,
        modelId: cached.modelId,
        cached: true,
      };
    }
  }

  const settings = readAppSettings(db);
  const baseRoute = routeFromCatalog(db, "text", {
    legacyModelId: settings.gateway.routes.writing.primary,
    timeoutMs: settings.gateway.routes.writing.timeoutMs,
  });
  const provider = createGatewayProvider(baseRoute.gateway);
  const timeoutMs = baseRoute.route.timeoutMs ?? 90_000;

  const prompt = [
    "你是一位顶级内容结构拆解专家。请将下方网页文章提炼为一份层次分明的「总览 + 三层逻辑结构树」（对标 YouMind AI Overview 风格）。",
    "",
    `文章标题：${title}`,
    input.authorName ? `作者：${input.authorName}` : "",
    "",
    "文章正文：",
    "```",
    contentMd.slice(0, 8500) || title,
    "```",
    "",
    "严格输出 JSON 对象（不要输出代码块围栏、不要任何多余解释），格式如下：",
    '{',
    '  "summary": "用 2~3 句流畅中文概括全文核心背景、核心突破与关键结论（70~130字）。",',
    '  "sections": [',
    '    {',
    '      "title": "一级主题模块标题（4~10字，如：模型技术突破 / 平台工作流创新）",',
    '      "children": [',
    '        {',
    '          "title": "二级核心观点标题（6~14字，如：生成速度实现质的飞跃）",',
    '          "points": [',
    '            "**最关键的一条数据或核心论断用双星号加粗（15~32字）**",',
    '            "补充论据或具体落地效果说明（15~32字）"',
    '          ]',
    '        }',
    '      ]',
    '    }',
    '  ]',
    '}',
    "",
    "要求：",
    "1. sections 包含 2~3 个一级主题模块；",
    "2. 每个一级模块包含 2~3 个二级核心观点（children）；",
    "3. 每个二级观点包含 2~3 条三级具体论据（points），其中最重要的一条可用 **加粗** 强调；",
    "4. 紧扣文章真实事实与数据，绝不编造文中没有的内容。",
  ]
    .filter(Boolean)
    .join("\n");

  const runModel = async (modelId: string) => {
    const res = await withTimeout(
      generateText({
        model: provider.chatModel(modelId),
        messages: [{ role: "user", content: prompt }] as ModelMessage[],
        maxOutputTokens: 8000,
      }),
      timeoutMs,
      "生成文章结构总览",
    );
    return {
      text: res.text.trim(),
      usage: {
        inputTokens: res.usage?.inputTokens,
        outputTokens: res.usage?.outputTokens,
      },
    };
  };

  let usedModel = baseRoute.modelId;
  let usedFallback = false;
  let failNote: string | null = null;
  let lastUsage: { inputTokens?: number; outputTokens?: number } | null = null;
  try {
    let text: string;
    try {
      const r = await runModel(baseRoute.modelId);
      text = r.text;
      lastUsage = r.usage;
    } catch (err) {
      if (baseRoute.route.fallback && shouldFailover(err)) {
        usedModel = baseRoute.route.fallback;
        usedFallback = true;
        const r = await runModel(usedModel);
        text = r.text;
        lastUsage = r.usage;
      } else {
        throw err;
      }
    }
    const parsed = parseOverviewJson(text);
    if (parsed) {
      overviewCache.set(cacheKey, {
        summary: parsed.summary,
        sections: parsed.sections,
        modelId: usedModel,
        at: Date.now(),
      });
      recordExtensionRun(db, {
        endpoint: "extension/overview",
        status: "done",
        modelId: usedModel,
        usage: lastUsage,
        note: usedFallback ? "主模型失败，已切换备用模型" : undefined,
        title,
      });
      return {
        ok: true,
        summary: parsed.summary,
        sections: parsed.sections,
        modelId: usedModel,
      };
    }
    failNote = "模型返回内容无法解析为 JSON";
  } catch (err) {
    failNote = failNote ?? String(err instanceof Error ? err.message : err).slice(0, 300);
  }

  recordExtensionRun(db, {
    endpoint: "extension/overview",
    status: "failed",
    modelId: usedModel,
    usage: lastUsage,
    note: failNote
      ? `模型调用失败，已降级为本地结构提取：${failNote}`
      : "模型调用失败，已降级为本地结构提取",
    title,
  });

  const fb = buildFallbackOverview(title, contentMd);
  return {
    ok: true,
    summary: fb.summary,
    sections: fb.sections,
    modelId: usedModel,
    fallbackStructure: true,
  };
}

const CHAT_FALLBACK_REPLY =
  "抱歉，AI 助手暂时无法响应（服务繁忙或网络波动），请稍后重试。文章内容已保留，你随时可以重新提问。";

export async function chatWithArticle(
  db: Db,
  input: {
    title: string;
    contentMd: string;
    sourceUrl?: string | null;
    messages: Array<{ role: "user" | "assistant"; content: string }>;
  },
): Promise<{ ok: true; reply: string; modelId: string; degraded?: boolean }> {
  const settings = readAppSettings(db);
  const baseRoute = routeFromCatalog(db, "text", {
    legacyModelId: settings.gateway.routes.writing.primary,
    timeoutMs: settings.gateway.routes.writing.timeoutMs,
  });
  const provider = createGatewayProvider(baseRoute.gateway);
  const timeoutMs = baseRoute.route.timeoutMs ?? 90_000;

  const system = [
    "你是 Octopus 创作助手，正在协助自媒体创作者阅读、拆解并改写当前网页文章。",
    `当前文章标题：《${input.title || "未命名文章"}》`,
    input.sourceUrl ? `来源链接：${input.sourceUrl}` : "",
    "",
    "当前文章正文内容：",
    "```",
    (input.contentMd || "").slice(0, 8000),
    "```",
    "",
    "请严格基于上述文章内容用中文简洁作答（支持分点、提炼开头钩子、改写选题角度或回答文中细节，不要编造文章之外的事实）。",
  ]
    .filter(Boolean)
    .join("\n");

  const history: ModelMessage[] = input.messages
    .slice(-10)
    .map((m) => ({ role: m.role, content: m.content }));

  const runChat = async (modelId: string) => {
    const res = await withTimeout(
      generateText({
        model: provider.chatModel(modelId),
        system,
        messages: history,
        maxOutputTokens: 4000,
      }),
      timeoutMs,
      "文章页内对话",
    );
    return {
      text: res.text.trim(),
      usage: {
        inputTokens: res.usage?.inputTokens,
        outputTokens: res.usage?.outputTokens,
      },
    };
  };

  let usedModel = baseRoute.modelId;
  try {
    const r = await runChat(baseRoute.modelId);
    recordExtensionRun(db, {
      endpoint: "extension/chat",
      status: "done",
      modelId: baseRoute.modelId,
      usage: r.usage,
      title: input.title,
    });
    return { ok: true, reply: r.text, modelId: baseRoute.modelId };
  } catch (err) {
    // 主模型失败：尝试备用模型；备用也失败则降级为友好回复，不再向用户抛错
    if (baseRoute.route.fallback && shouldFailover(err)) {
      usedModel = baseRoute.route.fallback;
      try {
        const r = await runChat(usedModel);
        recordExtensionRun(db, {
          endpoint: "extension/chat",
          status: "done",
          modelId: usedModel,
          usage: r.usage,
          note: "主模型失败，已切换备用模型",
          title: input.title,
        });
        return { ok: true, reply: r.text, modelId: usedModel };
      } catch (fallbackErr) {
        recordExtensionRun(db, {
          endpoint: "extension/chat",
          status: "failed",
          modelId: usedModel,
          note: String(fallbackErr instanceof Error ? fallbackErr.message : fallbackErr).slice(0, 300),
          title: input.title,
        });
        return { ok: true, reply: CHAT_FALLBACK_REPLY, modelId: usedModel, degraded: true };
      }
    }
    recordExtensionRun(db, {
      endpoint: "extension/chat",
      status: "failed",
      modelId: baseRoute.modelId,
      note: String(err instanceof Error ? err.message : err).slice(0, 300),
      title: input.title,
    });
    return { ok: true, reply: CHAT_FALLBACK_REPLY, modelId: baseRoute.modelId, degraded: true };
  }
}
