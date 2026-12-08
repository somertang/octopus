/**
 * 「我的作品」服务层：主页绑定、作品入库、文件夹管理。
 *
 * 数据模型（决策 8）：主页 URL 是 accounts 的绑定属性，不另设独立档案实体。
 * 账号关联（决策 7）：已有同平台活跃账号则绑定，否则裸建账号（不触发 LLM 定位画像）。
 */

import { accounts, legacyContentLinks, platformAdaptations, workComments, workFolders, workMedia, workPublications, works, type Db } from "@ws/db";
import type { Platform } from "@ws/shared";
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { createAccount } from "./accounts.js";
import { readMpToolsConfig } from "./mp-tools-config.js";
import {
  detectDouyinUrl,
  getDouyinUser,
  listBilibiliVideos,
  listDouyinVideos,
  listXhsNotesMore,
  parseBilibiliHomepage,
  parseXhsHomepage,
  request,
  type MpToolsClientConfig,
  type NormalizedWork,
} from "./integrations/mp-tools/index.js";

/** 从链接（或含链接的分享文案）识别平台并提取 URL */
export function detectHomepagePlatform(
  raw: string,
): { platform: Platform; url: string } | null {
  const text = raw.trim();
  const m = text.match(/https?:\/\/[^\s，。；！？、]+/);
  const link = m ? m[0] : text;
  const lower = link.toLowerCase();
  if (/xiaohongshu\.com\/user\/profile\//.test(lower) || /xhslink\.com/.test(lower)) {
    return { platform: "xhs", url: link };
  }
  if (/douyin\.com\/user\//.test(lower) || /v\.douyin\.com/.test(lower)) {
    return { platform: "douyin", url: link };
  }
  if (/space\.bilibili\.com/.test(lower) || /bilibili\.com\/space\//.test(lower)) {
    return { platform: "bilibili", url: link };
  }
  return null;
}

type HomepageUser = {
  userId: string;
  nickname: string;
  avatar: string;
  desc: string;
  fans: string;
};

async function resolveHomepage(
  clientCfg: MpToolsClientConfig,
  platform: Platform,
  url: string,
): Promise<
  | { ok: true; user: HomepageUser; works: NormalizedWork[]; warning?: string }
  | { ok: false; reason: string }
> {
  if (platform === "xhs") {
    const r = await parseXhsHomepage(clientCfg, url);
    if (!r.ok) return { ok: false, reason: r.reason };
    return {
      ok: true,
      user: {
        userId: r.data.user.userId,
        nickname: r.data.user.nickname,
        avatar: r.data.user.avatar,
        desc: r.data.user.desc,
        fans: r.data.user.fans,
      },
      works: r.data.notes,
      warning: r.data.warning,
    };
  }
  if (platform === "douyin") {
    const det = await detectDouyinUrl(clientCfg, url);
    if (!det.ok) return { ok: false, reason: det.reason };
    const u = await getDouyinUser(clientCfg, det.secUid);
    if (!u.ok) return { ok: false, reason: u.reason };
    const v = await listDouyinVideos(clientCfg, det.secUid, 0, 20);
    if (!v.ok) return { ok: false, reason: v.reason };
    return {
      ok: true,
      user: {
        userId: det.secUid,
        nickname: u.user.nickname || u.user.uniqueId || "抖音账号",
        avatar: u.user.avatar,
        desc: u.user.signature,
        fans: u.user.followerCount ? String(u.user.followerCount) : "",
      },
      works: v.works,
    };
  }
  // bilibili
  const r = await parseBilibiliHomepage(clientCfg, url);
  if (!r.ok) return { ok: false, reason: r.reason };
  const v = await listBilibiliVideos(clientCfg, r.data.mid, 1, 20);
  if (!v.ok) return { ok: false, reason: v.reason };
  return {
    ok: true,
    user: {
      userId: r.data.mid,
      nickname: r.data.nickname || "B站UP主",
      avatar: r.data.avatar,
      desc: r.data.desc,
      fans: "",
    },
    works: v.works,
  };
}

/** 作品入库（按 accountId + platformWorkId 去重） */
function upsertWorks(
  db: Db,
  accountId: string,
  workspaceId: string,
  platform: Platform,
  list: NormalizedWork[],
): number {
  const now = new Date().toISOString();
  let n = 0;
  for (const w of list) {
    if (!w.platformWorkId) continue;
    /* 媒体写入：一条作品可多图/视频，按 (workId,url) 唯一索引去重 */
    const writeMedia = (workId: string) => {
      const media = [...(w.media ?? [])];
      // 采集服务常只返回 cover 而无 images（如小红书主页解析实测只给 cover），
      // 此时 media 为空但 coverUrl 有值：补一条封面媒体，避免「媒体」视图空白。
      // 三平台已有 cover 条目时不重复（同 workId+url 走唯一索引去重）。
      if (media.length === 0 && w.coverUrl) {
        media.push({ kind: "cover", url: w.coverUrl, index: 0 });
      }
      for (const m of media) {
        if (!m.url) continue;
        db.insert(workMedia)
          .values({
            id: `wm_${crypto.randomUUID().slice(0, 10)}`,
            workId,
            accountId,
            platform,
            kind: m.kind,
            url: m.url,
            idx: m.index,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoNothing()
          .run();
      }
    };

    const dup = db
      .select()
      .from(works)
      .where(and(eq(works.accountId, accountId), eq(works.platformWorkId, w.platformWorkId)))
      .get();
    if (dup) {
      /*
       * 重复采集：作品是已发布的，但互动指标会持续变化。
       * 之前这里是 `continue`，导致刷新/「采集更多」永远拿不到新的点赞、评论数。
       * 只更新可变字段，保留 id / folderId / firstSeenAt / linkedPublicationId / linkedAdaptationId / linkMethod，
       * 避免打断用户已做的归类与「我创作的 ↔ 已发布」关联。
       */
      db.update(works)
        .set({
          title: w.title,
          coverUrl: w.coverUrl ?? dup.coverUrl,
          workUrl: w.workUrl ?? dup.workUrl,
          publishedAt: w.publishedAt ?? dup.publishedAt,
          likeCount: w.likeCount ?? dup.likeCount,
          commentCount: w.commentCount ?? dup.commentCount,
          collectCount: w.collectCount ?? dup.collectCount,
          shareCount: w.shareCount ?? dup.shareCount,
          playCount: w.playCount ?? dup.playCount,
          rawJson: JSON.stringify(w),
          lastSyncedAt: now,
          updatedAt: now,
        })
        .where(eq(works.id, dup.id))
        .run();
      writeMedia(dup.id);
      continue;
    }
    const workId = `work_${crypto.randomUUID().slice(0, 10)}`;
    db.insert(works)
      .values({
        id: workId,
        accountId,
        workspaceId,
        platform,
        platformWorkId: w.platformWorkId,
        title: w.title,
        coverUrl: w.coverUrl,
        workUrl: w.workUrl,
        publishedAt: w.publishedAt,
        likeCount: w.likeCount,
        commentCount: w.commentCount,
        collectCount: w.collectCount,
        shareCount: w.shareCount,
        playCount: w.playCount,
        rawJson: JSON.stringify(w),
        firstSeenAt: now,
        lastSyncedAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .run();
    writeMedia(workId);
    n++;
  }
  return n;
}

export type BindHomepageResult =
  | { ok: true; accountId: string; accountName: string; worksCount: number; warning?: string }
  | { ok: false; reason: string };

/** 绑定主页：解析 → 关联/裸建账号 → 写主页字段 → 拉首批 20 条作品入库 */
export async function bindHomepage(
  db: Db,
  opts: { workspaceId: string; url: string },
): Promise<BindHomepageResult> {
  const det = detectHomepagePlatform(opts.url);
  if (!det) return { ok: false, reason: "暂不支持该平台链接（支持小红书 / 抖音 / B站主页）" };

  const cfg = readMpToolsConfig(db);
  if (!cfg.enabled) return { ok: false, reason: "本地采集服务已停用" };
  const clientCfg: MpToolsClientConfig = { baseUrl: cfg.baseUrl, timeoutMs: 20_000 };

  const resolved = await resolveHomepage(clientCfg, det.platform, det.url);
  if (!resolved.ok) return { ok: false, reason: resolved.reason };

  // 已绑定同主页 → 提示（避免重复）
  const bound = db
    .select()
    .from(accounts)
    .where(and(eq(accounts.workspaceId, opts.workspaceId), eq(accounts.homepageUrl, det.url)))
    .get();
  if (bound) return { ok: false, reason: `该主页已绑定到账号「${bound.name}」` };

  const { user } = resolved;
  const accountName = user.nickname.trim() || user.userId || "平台账号";

  // 关联已有同平台活跃账号，否则裸建
  let accountId: string;
  const reusable = db
    .select()
    .from(accounts)
    .where(
      and(
        eq(accounts.workspaceId, opts.workspaceId),
        eq(accounts.platform, det.platform),
        eq(accounts.status, "active"),
        isNull(accounts.homepageUrl),
      ),
    )
    .get();
  if (reusable) {
    accountId = reusable.id;
  } else {
    accountId = createAccount(db, {
      name: accountName,
      platform: det.platform,
      workspaceId: opts.workspaceId,
    }).account.id;
  }

  const now = new Date().toISOString();
  db.update(accounts)
    .set({
      homepageUrl: det.url,
      platformUserId: user.userId || null,
      avatarUrl: user.avatar || null,
      followerCount: user.fans || null,
      workCount: resolved.works.length ? String(resolved.works.length) : null,
      lastSyncedAt: now,
      syncStatus: resolved.warning ? "degraded" : "ok",
      syncWarning: resolved.warning ?? null,
      updatedAt: now,
    })
    .where(eq(accounts.id, accountId))
    .run();

  const worksCount = upsertWorks(db, accountId, opts.workspaceId, det.platform, resolved.works);
  return { ok: true, accountId, accountName, worksCount, warning: resolved.warning };
}

export type SyncMoreResult =
  | { ok: true; worksCount: number; hasMore: boolean; cursor: number | string | null }
  | { ok: false; reason: string };

/** 翻页采集更多作品（xhs 按 loaded / douyin 按 max_cursor / bilibili 按 page） */
export async function syncMoreWorks(
  db: Db,
  accountId: string,
  cursor?: number,
): Promise<SyncMoreResult> {
  const acct = db.select().from(accounts).where(eq(accounts.id, accountId)).get();
  if (!acct) return { ok: false, reason: "账号不存在" };
  if (!acct.homepageUrl || !acct.platformUserId) return { ok: false, reason: "该账号未绑定主页" };

  const cfg = readMpToolsConfig(db);
  if (!cfg.enabled) return { ok: false, reason: "本地采集服务已停用" };
  const clientCfg: MpToolsClientConfig = { baseUrl: cfg.baseUrl, timeoutMs: 20_000 };

  const loadedCount = db
    .select()
    .from(works)
    .where(eq(works.accountId, accountId))
    .all().length;

  if (acct.platform === "xhs") {
    const loaded = cursor ?? loadedCount;
    const r = await listXhsNotesMore(clientCfg, acct.platformUserId, loaded);
    if (!r.ok) return { ok: false, reason: r.reason };
    const n = upsertWorks(db, accountId, acct.workspaceId ?? "", "xhs", r.notes);
    return { ok: true, worksCount: n, hasMore: r.hasMore, cursor: loaded + r.notes.length };
  }
  if (acct.platform === "douyin") {
    const maxCursor = cursor ?? 0;
    const r = await listDouyinVideos(clientCfg, acct.platformUserId, maxCursor, 20);
    if (!r.ok) return { ok: false, reason: r.reason };
    const n = upsertWorks(db, accountId, acct.workspaceId ?? "", "douyin", r.works);
    return { ok: true, worksCount: n, hasMore: r.hasMore, cursor: r.maxCursor };
  }
  // bilibili
  const page = cursor ?? Math.ceil(loadedCount / 20) + 1;
  const r = await listBilibiliVideos(clientCfg, acct.platformUserId, page, 20);
  if (!r.ok) return { ok: false, reason: r.reason };
  const n = upsertWorks(db, accountId, acct.workspaceId ?? "", "bilibili", r.works);
  return { ok: true, worksCount: n, hasMore: page * 20 < r.total, cursor: page + 1 };
}

/** 平台作品 → 新模型关联：必须同空间，账号/平台一致，且发布与适配同作品。 */
export function assertWorkLinkScope(
  db: Db,
  input: {
    workspaceId: string;
    accountId?: string | null;
    platform?: string | null;
    publicationId?: string | null;
    adaptationId?: string | null;
    linkMethod?: string | null;
  },
) {
  const publicationId = input.publicationId ?? null;
  const adaptationId = input.adaptationId ?? null;
  if (!publicationId && !adaptationId) {
    if (input.linkMethod) throw new Error("未关联发布或适配时不能指定链接方式");
    return { publicationId, adaptationId, linkMethod: null };
  }
  if (input.linkMethod != null && input.linkMethod !== "manual" && input.linkMethod !== "external_id") {
    throw new Error("链接方式仅支持 manual 或 external_id");
  }
  if (publicationId) {
    const publication = db.select().from(workPublications).where(eq(workPublications.id, publicationId)).get();
    if (!publication || publication.workspaceId !== input.workspaceId) throw new Error("发布实例与工作空间不匹配");
    if (input.accountId && publication.accountId !== input.accountId) throw new Error("发布实例与来源账号不匹配");
    if (input.platform && publication.platform !== input.platform) throw new Error("发布实例与作品平台不匹配");
    if (adaptationId && publication.adaptationId && publication.adaptationId !== adaptationId) throw new Error("发布实例与适配不匹配");
  }
  if (adaptationId) {
    const adaptation = db.select().from(platformAdaptations).where(eq(platformAdaptations.id, adaptationId)).get();
    if (!adaptation || adaptation.workspaceId !== input.workspaceId) throw new Error("适配与工作空间不匹配");
    if (publicationId) {
      const publication = db.select().from(workPublications).where(eq(workPublications.id, publicationId)).get();
      if (!publication || publication.workId !== adaptation.workId) throw new Error("发布实例与适配不属于同一作品");
    }
    if (input.accountId && adaptation.accountId && adaptation.accountId !== input.accountId) throw new Error("适配与来源账号不匹配");
    if (input.platform && adaptation.platform !== input.platform) throw new Error("适配与作品平台不匹配");
  }
  return { publicationId, adaptationId, linkMethod: input.linkMethod ?? "manual" };
}

/** 兼容旧 contentId：唯一显式桥接才解析到 publication/adaptation，不猜标题或平台 ID。 */
export function resolveLegacyWorkLinks(db: Db, contentId: string) {
  const links = db.select().from(legacyContentLinks).where(eq(legacyContentLinks.legacyContentId, contentId)).all();
  if (links.length !== 1 || !links[0]!.workId) return { publicationId: null, adaptationId: null };
  const publication = db.select().from(workPublications).where(eq(workPublications.workId, links[0]!.workId)).all();
  const adaptation = db.select().from(platformAdaptations).where(eq(platformAdaptations.workId, links[0]!.workId)).all();
  return {
    publicationId: publication.length === 1 ? publication[0]!.id : null,
    adaptationId: adaptation.length === 1 ? adaptation[0]!.id : null,
  };
}

export function linkWorkToContent(
  db: Db,
  workId: string,
  contentId: string | null,
  linkMethod: "manual" | "external_id" = "manual",
) {
  const work = db.select().from(works).where(eq(works.id, workId)).get();
  if (!work || !work.workspaceId) throw new Error("作品或工作空间不存在");
  const scope = assertWorkLinkScope(db, {
    workspaceId: work.workspaceId,
    accountId: work.accountId,
    platform: work.platform,
    ...(contentId ? resolveLegacyWorkLinks(db, contentId) : {}),
    linkMethod: contentId ? linkMethod : null,
  });
  if (contentId && !scope.publicationId && !scope.adaptationId) throw new Error("旧内容无法唯一关联到发布或适配");
  db.update(works).set({ ...scope, updatedAt: new Date().toISOString() }).where(eq(works.id, workId)).run();
  return db.select().from(works).where(eq(works.id, workId)).get()!;
}

export function listWorks(
  db: Db,
  opts: { workspaceId: string; accountId?: string; folderId?: string | null; limit?: number; offset?: number },
) {
  const conds = [eq(works.workspaceId, opts.workspaceId)];
  if (opts.accountId) conds.push(eq(works.accountId, opts.accountId));
  if (opts.folderId !== undefined) {
    conds.push(opts.folderId === null ? isNull(works.folderId) : eq(works.folderId, opts.folderId));
  }
  const rows = db
    .select()
    .from(works)
    .where(and(...conds))
    .orderBy(desc(works.publishedAt))
    .limit(opts.limit ?? 100)
    .offset(opts.offset ?? 0)
    .all();
  const total = db.select({ id: works.id }).from(works).where(and(...conds)).all().length;
  const items = rows.map((row) => {
    let linkedContentId: string | null = null;
    if (row.linkMethod === "manual" && (row.linkedPublicationId || row.linkedAdaptationId)) {
      const linkedWorkId = row.linkedPublicationId
        ? db.select({ workId: workPublications.workId }).from(workPublications).where(eq(workPublications.id, row.linkedPublicationId)).get()?.workId
        : db.select({ workId: platformAdaptations.workId }).from(platformAdaptations).where(eq(platformAdaptations.id, row.linkedAdaptationId!)).get()?.workId;
      if (linkedWorkId) {
        const links = db.select().from(legacyContentLinks).where(eq(legacyContentLinks.workId, linkedWorkId)).all();
        linkedContentId = links.length === 1 && links[0]!.matchMethod !== "unresolved" ? links[0]!.legacyContentId : null;
      }
    }
    return {
      ...row,
      linkedPublicationId: row.linkedPublicationId,
      linkedAdaptationId: row.linkedAdaptationId,
      linkMethod: row.linkMethod,
      linkedContentId,
    };
  });
  return { items, total };
}

export function listWorkFolders(db: Db, workspaceId: string) {
  return db
    .select()
    .from(workFolders)
    .where(eq(workFolders.workspaceId, workspaceId))
    .orderBy(asc(workFolders.sortOrder))
    .all();
}

export function createWorkFolder(db: Db, workspaceId: string, name: string) {
  const id = `wf_${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  db.insert(workFolders)
    .values({ id, workspaceId, name: name.trim(), sortOrder: 0, createdAt: now, updatedAt: now })
    .run();
  return db.select().from(workFolders).where(eq(workFolders.id, id)).get()!;
}

export function renameWorkFolder(db: Db, id: string, name: string, workspaceId: string) {
  const now = new Date().toISOString();
  const changed = db.update(workFolders).set({ name: name.trim(), updatedAt: now })
    .where(and(eq(workFolders.id, id), eq(workFolders.workspaceId, workspaceId))).run();
  if (!changed.changes) throw new Error("文件夹不存在");
  return db.select().from(workFolders).where(eq(workFolders.id, id)).get()!;
}

export function deleteWorkFolder(db: Db, id: string, workspaceId: string) {
  const changed = db.delete(workFolders).where(and(eq(workFolders.id, id), eq(workFolders.workspaceId, workspaceId))).run();
  if (!changed.changes) throw new Error("文件夹不存在");
}

/* ---------------- 作品媒体 / 评论 ---------------- */

function requireWorkInWorkspace(db: Db, workId: string, workspaceId: string) {
  const work = db.select({ id: works.id }).from(works)
    .where(and(eq(works.id, workId), eq(works.workspaceId, workspaceId))).get();
  if (!work) throw new Error("作品不存在");
  return work;
}

export function listWorkMedia(db: Db, workId: string, workspaceId: string) {
  requireWorkInWorkspace(db, workId, workspaceId);
  return db
    .select()
    .from(workMedia)
    .where(eq(workMedia.workId, workId))
    .orderBy(asc(workMedia.idx))
    .all();
}

export function listWorkComments(db: Db, workId: string, workspaceId: string) {
  requireWorkInWorkspace(db, workId, workspaceId);
  return db
    .select()
    .from(workComments)
    .where(eq(workComments.workId, workId))
    .orderBy(desc(workComments.likeCount))
    .all();
}

/**
 * 按需拉取作品评论。
 * 当前 mp-tools 只有抖音提供评论接口；小红书 / B站 返回明确的「暂不支持」而不是静默空结果。
 */
export async function syncWorkComments(
  db: Db,
  workId: string,
  workspaceId: string,
): Promise<{ ok: boolean; added: number; error?: string }> {
  requireWorkInWorkspace(db, workId, workspaceId);
  const work = db.select().from(works).where(eq(works.id, workId)).get();
  if (!work) return { ok: false, added: 0, error: "作品不存在" };
  if (work.platform !== "douyin") {
    return { ok: false, added: 0, error: "当前仅抖音支持评论采集" };
  }
  const cfg = readMpToolsConfig(db);
  if (!cfg.enabled) return { ok: false, added: 0, error: "本地采集服务未启用" };

  const res = await request<{
    comments?: Array<Record<string, unknown>>;
    error?: string;
  }>(
    { baseUrl: cfg.baseUrl, timeoutMs: 20_000 },
    `/api/douyin/comments?aweme_id=${encodeURIComponent(work.platformWorkId)}&count=20`,
  );
  if (!res.ok) return { ok: false, added: 0, error: res.reason };
  if (!res.data.comments) {
    return { ok: false, added: 0, error: res.data.error ?? "评论接口未返回数据" };
  }

  const now = new Date().toISOString();
  let added = 0;
  for (const c of res.data.comments) {
    const cid = c.cid ?? c.comment_id;
    const text = typeof c.text === "string" ? c.text.trim() : "";
    if (cid == null || !text) continue;
    const user = c.user as Record<string, unknown> | undefined;
    db.insert(workComments)
      .values({
        id: `wc_${crypto.randomUUID().slice(0, 10)}`,
        workId,
        accountId: work.accountId,
        platform: work.platform,
        platformCommentId: String(cid),
        author: typeof user?.nickname === "string" ? user.nickname : null,
        text,
        likeCount: Number(c.digg_count ?? 0) || 0,
        parentId: c.reply_id != null ? String(c.reply_id) : null,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .run();
    added += 1;
  }
  return { ok: true, added };
}
