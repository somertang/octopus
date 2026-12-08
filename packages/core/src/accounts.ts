import {
  accountRelations,
  accounts,
  assets,
  chatSessions,
  contentProjects,
  contentWorkPackages,
  contentWorks,
  pluginRuns,
  importLedger,
  inspirations,
  ipCharacters,
  materials,
  platformAdaptations,
  radarItems,
  radarRuns,
  radarSources,
  series,
  settings,
  specs,
  topicTargets,
  topics,
  workspaceTabs,
  workCampaigns,
  workMetricDaily,
  workMetricSamples,
  workPublications,
  works,
  workspaces,
  type Db,
} from "@ws/db";
import {
  ACCOUNTS,
  CreateAccountInputSchema,
  getPlatformSpec,
  UpdateAccountInputSchema,
  type AccountDto,
  type CreateAccountInput,
  type Platform,
  type UpdateAccountInput,
} from "@ws/shared";
import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import fs from "node:fs";
import path from "node:path";

export type ResolvedAccount = {
  id: string;
  slug: string;
  name: string;
  platform: Platform;
  status: "active" | "inactive";
  ch: string;
  description: string | null;
  color: string | null;
};

const LAST_ACCOUNT_SETTING_KEY = "lastAccount";

function normalizePlatform(raw: string | null | undefined): Platform {
  if (raw === "wechat_mp") return "wechat_mp";
  // 「待定」必须原样保留：归一化成 xhs 会让用户以为自己选错了平台
  if (raw === "undecided") return "undecided";
  if (raw === "douyin") return "douyin";
  if (raw === "bilibili") return "bilibili";
  if (raw === "toutiao") return "toutiao";
  return "xhs";
}

function builtinFallback(keyOrId: string): ResolvedAccount | null {
  if (keyOrId === "xhs" || keyOrId === ACCOUNTS.xhs.id) {
    return {
      id: ACCOUNTS.xhs.id,
      slug: "xhs",
      name: ACCOUNTS.xhs.name,
      platform: "xhs",
      status: "active",
      ch: ACCOUNTS.xhs.ch,
      description: null,
      color: null,
    };
  }
  if (keyOrId === "gzh" || keyOrId === ACCOUNTS.gzh.id) {
    return {
      id: ACCOUNTS.gzh.id,
      slug: "gzh",
      name: ACCOUNTS.gzh.name,
      platform: "wechat_mp",
      status: "active",
      ch: ACCOUNTS.gzh.ch,
      description: null,
      color: null,
    };
  }
  return null;
}

function rowToResolved(row: typeof accounts.$inferSelect): ResolvedAccount {
  const fallbackCh =
    row.slug === "gzh"
      ? ACCOUNTS.gzh.ch
      : row.slug === "xhs"
        ? ACCOUNTS.xhs.ch
        : row.name.trim().slice(0, 1) || "账";
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    platform: normalizePlatform(row.platform),
    status: row.status === "inactive" ? "inactive" : "active",
    ch: row.ch?.trim() || fallbackCh,
    description: row.description ?? null,
    color: row.color ?? null,
  };
}

function getSetting(db: Db, key: string): string | null {
  return db.select().from(settings).where(eq(settings.key, key)).get()?.value ?? null;
}

function setSetting(db: Db, key: string, value: string) {
  db.insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value, updatedAt: new Date().toISOString() },
    })
    .run();
}

/**
 * 按 slug 或 id 解析账号；未传时取 lastAccount 或第一个活跃账号。
 * 对内置 "xhs" / "gzh" 在未 seed 的极简测试库中提供兜底。
 */
export function resolveAccountOrNull(
  db: Db,
  keyOrId?: string | null,
): ResolvedAccount | null {
  const trimmed = keyOrId?.trim();
  if (trimmed) {
    const row = db
      .select()
      .from(accounts)
      .where(or(eq(accounts.slug, trimmed), eq(accounts.id, trimmed)))
      .get();
    if (row) return rowToResolved(row);
    return builtinFallback(trimmed);
  }

  const last = getSetting(db, LAST_ACCOUNT_SETTING_KEY);
  if (last) {
    const row = db
      .select()
      .from(accounts)
      .where(or(eq(accounts.slug, last), eq(accounts.id, last)))
      .get();
    if (row && row.status !== "inactive") return rowToResolved(row);
  }

  const firstActive = db
    .select()
    .from(accounts)
    .where(eq(accounts.status, "active"))
    .all()[0];
  if (firstActive) return rowToResolved(firstActive);

  const anyRow = db.select().from(accounts).all()[0];
  if (anyRow) return rowToResolved(anyRow);

  return builtinFallback("xhs");
}

export function resolveAccount(db: Db, keyOrId?: string | null): ResolvedAccount {
  const resolved = resolveAccountOrNull(db, keyOrId);
  if (!resolved) {
    throw new Error(`账号不存在：${keyOrId ?? ""}`);
  }
  return resolved;
}

export function resolveAccountById(db: Db, accountId: string): ResolvedAccount | null {
  const row = db.select().from(accounts).where(eq(accounts.id, accountId)).get();
  if (row) return rowToResolved(row);
  return builtinFallback(accountId);
}

function defaultPrefixForPlatform(platform: Platform): string {
  if (platform === "wechat_mp") return "P";
  if (platform === "douyin") return "DY";
  if (platform === "bilibili") return "B";
  if (platform === "toutiao") return "TT";
  return "EP";
}

/** 账号未绑定空间时的兜底：排序最靠前的工作空间 */
function defaultWorkspaceId(db: Db): string {
  const ws = db
    .select({ id: workspaces.id })
    .from(workspaces)
    .orderBy(asc(workspaces.sortOrder))
    .get();
  if (!ws) throw new Error("没有可用的工作空间");
  return ws.id;
}

function pickUniqueCodePrefix(db: Db, platform: Platform): string {
  const existing = new Set(
    db
      .select({ codePrefix: series.codePrefix })
      .from(series)
      .all()
      .map((s) => s.codePrefix.toUpperCase()),
  );
  const base = defaultPrefixForPlatform(platform);
  if (!existing.has(base)) return base;
  // 冲突后缀用**字母**而不是数字：前缀与序号是拼接的，数字后缀会和序号粘连
  // （EP2 + 01 = EP201，看起来像"第 201 期"）。字母后缀（EPB / EPC）不会有这个问题。
  const LETTERS = "BCDFGHJKLMNPQRSTVWXYZ";
  for (let i = 0; i < LETTERS.length; i++) {
    const candidate = `${base}${LETTERS[i]}`;
    if (!existing.has(candidate.toUpperCase())) return candidate;
  }
  return `${base}${Date.now().toString(36).slice(-3).toUpperCase()}`;
}

function toAccountDto(
  db: Db,
  row: typeof accounts.$inferSelect,
): AccountDto {
  const resolved = rowToResolved(row);
  /* 期号与配置已归属工作空间：同空间账号共享同一条序列与同一套配置计数 */
  const workspaceId = row.workspaceId ?? null;
  const ser = workspaceId
    ? db.select().from(series).where(eq(series.workspaceId, workspaceId)).get()
    : undefined;
  const specsCount = workspaceId
    ? db
        .select({ id: specs.id, archived: specs.archived })
        .from(specs)
        .where(and(eq(specs.workspaceId, workspaceId), eq(specs.active, true)))
        .all()
        .filter((s) => !s.archived).length
    : 0;
  // 作品不直接归属账号：只统计明确关联该账号的适配与发布，并按 workId 去重。
  const contentsCount = new Set([
    ...db.select({ workId: platformAdaptations.workId }).from(platformAdaptations)
      .where(and(eq(platformAdaptations.workspaceId, workspaceId ?? ""), eq(platformAdaptations.accountId, row.id)))
      .all().map((r) => r.workId),
    ...db.select({ workId: workPublications.workId }).from(workPublications)
      .where(eq(workPublications.accountId, row.id))
      .all().map((r) => r.workId),
  ]).size;
  const pendingCount = workspaceId ? pendingCountForAccounts(db, [row.id], workspaceId) : 0;

  return {
    id: resolved.id,
    slug: resolved.slug,
    name: resolved.name,
    platform: resolved.platform,
    platformLabel: getPlatformSpec(resolved.platform).label,
    status: resolved.status,
    workspaceId: row.workspaceId ?? null,
    ch: resolved.ch,
    description: resolved.description,
    color: resolved.color,
    codePrefix: ser?.codePrefix ?? defaultPrefixForPlatform(resolved.platform),
    nextNo: ser?.nextNo ?? 1,
    specsCount,
    contentsCount,
    pendingCount,
    homepageUrl: row.homepageUrl ?? null,
    platformUserId: row.platformUserId ?? null,
    avatarUrl: row.avatarUrl ?? null,
    followerCount: row.followerCount ?? null,
    likeCount: row.likeCount ?? null,
    workCount: row.workCount ?? null,
    lastSyncedAt: row.lastSyncedAt ?? null,
    syncStatus: row.syncStatus ?? null,
    syncWarning: row.syncWarning ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * 新模型待确认口径：账号适配草稿 + 插件待处理任务 + 已确认且包成功、尚未发布的适配。
 * 插件运行属于空间，不按账号拆分；空间汇总时整批查询以对共享运行去重。
 */
export function pendingCountForAccounts(
  db: Db,
  accountIds: string[],
  workspaceId: string,
): number {
  if (accountIds.length === 0) return 0;
  const draftAdaptations = db.select({ workId: platformAdaptations.workId, status: platformAdaptations.status })
    .from(platformAdaptations)
    .where(and(eq(platformAdaptations.workspaceId, workspaceId), inArray(platformAdaptations.accountId, accountIds)))
    .all();
  const confirmed = draftAdaptations.filter((r) => r.status === "confirmed");
  const packageWorkIds = confirmed.length === 0 ? new Set<string>() : new Set(
    db.select({ workId: contentWorkPackages.workId }).from(contentWorkPackages)
      .innerJoin(contentWorks, eq(contentWorks.id, contentWorkPackages.workId))
      .where(and(eq(contentWorks.workspaceId, workspaceId), eq(contentWorkPackages.status, "success"), inArray(contentWorkPackages.workId, confirmed.map((r) => r.workId))))
      .all().map((r) => r.workId),
  );
  const publishedWorkIds = new Set(
    db.select({ workId: workPublications.workId }).from(workPublications)
      .where(and(eq(workPublications.workspaceId, workspaceId), inArray(workPublications.accountId, accountIds), eq(workPublications.state, "published")))
      .all().map((r) => r.workId),
  );
  const pendingRuns = db.select({ id: pluginRuns.id }).from(pluginRuns)
    .where(and(eq(pluginRuns.workspaceId, workspaceId), inArray(pluginRuns.status, ["queued", "running", "awaiting_confirm", "partial", "needs_review"])))
    .all();
  return draftAdaptations.filter((r) => r.status === "draft").length
    + confirmed.filter((r) => packageWorkIds.has(r.workId) && !publishedWorkIds.has(r.workId)).length
    + pendingRuns.length;
}

export function listAccounts(
  db: Db,
  opts?: { includeInactive?: boolean },
): AccountDto[] {
  const rows = db.select().from(accounts).all();
  const filtered = opts?.includeInactive
    ? rows
    : rows.filter((r) => r.status !== "inactive");
  return filtered
    .sort((a, b) => {
      const sa = a.status === "inactive" ? 1 : 0;
      const sb = b.status === "inactive" ? 1 : 0;
      if (sa !== sb) return sa - sb;
      if (a.slug === "xhs" && b.slug !== "xhs") return -1;
      if (b.slug === "xhs" && a.slug !== "xhs") return 1;
      if (a.slug === "gzh" && b.slug !== "gzh") return -1;
      if (b.slug === "gzh" && a.slug !== "gzh") return 1;
      return a.createdAt.localeCompare(b.createdAt);
    })
    .map((r) => toAccountDto(db, r));
}

export function createAccount(
  db: Db,
  rawInput: CreateAccountInput,
): { account: AccountDto } {
  const input = CreateAccountInputSchema.parse(rawInput);
  const now = new Date().toISOString();
  const id = `acct_${crypto.randomUUID().slice(0, 8)}`;

  let slug = input.slug?.trim();
  if (slug) {
    const dup = db.select().from(accounts).where(eq(accounts.slug, slug)).get();
    if (dup) throw new Error(`账号标识 ${slug} 已存在`);
  } else {
    const prefix =
      input.platform === "wechat_mp"
        ? "gzh"
        : input.platform === "undecided"
          ? "wf"
          : input.platform === "bilibili"
            ? "bili"
            : input.platform === "douyin"
              ? "dy"
              : input.platform === "toutiao"
                ? "tt"
                : "xhs";
    slug = `${prefix}_${crypto.randomUUID().slice(0, 6)}`;
  }

  /* L1：账号必须落到空间；期号序列按空间唯一，同空间新账号复用已有前缀 */
  const workspaceId = input.workspaceId?.trim() || defaultWorkspaceId(db);
  const existingSeries = db
    .select()
    .from(series)
    .where(eq(series.workspaceId, workspaceId))
    .get();
  const requestedPrefix = input.codePrefix?.trim().toUpperCase();
  const codePrefix =
    existingSeries?.codePrefix || requestedPrefix || pickUniqueCodePrefix(db, input.platform);
  const dupPrefix = db
    .select()
    .from(series)
    .all()
    .find(
      (s) =>
        s.workspaceId !== workspaceId &&
        s.codePrefix.toUpperCase() === codePrefix.toUpperCase(),
    );
  if (dupPrefix) {
    throw new Error(`期号前缀 ${codePrefix} 已被其他空间使用，请换一个前缀`);
  }

  const ch = input.ch?.trim() || input.name.trim().slice(0, 1) || "账";

  db.insert(accounts)
    .values({
      id,
      slug,
      name: input.name.trim(),
      platform: input.platform,
      status: "active",
      ch,
      description: input.description?.trim() || null,
      color: input.color?.trim() || null,
      workspaceId,
      createdAt: now,
      updatedAt: now,
    })
    .run();

  /* 同空间只保留一个期号序列；后续账号复用，不再各自建序列 */
  if (!existingSeries) {
    db.insert(series)
      .values({
        id: `series_${workspaceId}`,
        workspaceId,
        accountId: id,
        name: input.name.trim(),
        codePrefix,
        nextNo: 1,
        createdAt: now,
        updatedAt: now,
      })
      .run();
  }

  if (input.copySpecsFromAccountId) {
    /* 配置已按空间共享：只有跨空间复制才有意义，同空间直接复用 */
    const sourceAccount = db
      .select()
      .from(accounts)
      .where(eq(accounts.id, input.copySpecsFromAccountId))
      .get();
    const sourceWorkspaceId = sourceAccount?.workspaceId ?? null;
    if (sourceWorkspaceId && sourceWorkspaceId !== workspaceId) {
      const sourceSpecs = db
        .select()
        .from(specs)
        .where(
          and(
            eq(specs.workspaceId, sourceWorkspaceId),
            eq(specs.active, true),
          ),
        )
        .all()
        .filter((sp) => !sp.archived);
      for (const sp of sourceSpecs) {
        db.insert(specs)
          .values({
            id: `spec_${crypto.randomUUID().slice(0, 10)}`,
            workspaceId,
            accountId: id,
            kind: sp.kind,
            title: sp.title ?? null,
            specGroup: sp.specGroup ?? null,
            version: 1,
            body: sp.body,
            active: true,
            archived: false,
            sortOrder: sp.sortOrder ?? 0,
            createdAt: now,
            updatedAt: now,
          })
          .run();
      }
    }
  }

  const acctRow = db.select().from(accounts).where(eq(accounts.id, id)).get()!;
  return { account: toAccountDto(db, acctRow) };
}

export function updateAccount(
  db: Db,
  id: string,
  rawInput: UpdateAccountInput,
): AccountDto {
  const input = UpdateAccountInputSchema.parse(rawInput);
  const existing = db.select().from(accounts).where(eq(accounts.id, id)).get();
  if (!existing) throw new Error("账号不存在");

  const now = new Date().toISOString();
  const nextName = input.name?.trim() ?? existing.name;
  const nextCh =
    input.ch === undefined
      ? existing.ch
      : input.ch?.trim() || nextName.slice(0, 1) || "账";

  if (input.codePrefix !== undefined) {
    const nextPrefix = input.codePrefix.trim().toUpperCase();
    const workspaceId = existing.workspaceId ?? defaultWorkspaceId(db);
    const conflict = db
      .select()
      .from(series)
      .all()
      .find(
        (s) =>
          s.workspaceId !== workspaceId &&
          s.codePrefix.toUpperCase() === nextPrefix.toUpperCase(),
      );
    if (conflict) {
      throw new Error(`期号前缀 ${nextPrefix} 已被其他空间使用`);
    }
    const ser = db.select().from(series).where(eq(series.workspaceId, workspaceId)).get();
    if (ser) {
      db.update(series)
        .set({ codePrefix: nextPrefix, name: nextName, updatedAt: now })
        .where(eq(series.id, ser.id))
        .run();
    } else {
      db.insert(series)
        .values({
          id: `series_${workspaceId}`,
          workspaceId,
          accountId: id,
          name: nextName,
          codePrefix: nextPrefix,
          nextNo: 1,
          createdAt: now,
          updatedAt: now,
        })
        .run();
    }
  }

  const nextWorkspaceId = input.workspaceId === undefined
    ? existing.workspaceId
    : input.workspaceId?.trim() || null;
  if (nextWorkspaceId !== existing.workspaceId) {
    const collected = db.select({ id: works.id }).from(works).where(eq(works.accountId, id)).get();
    if (collected) throw new Error("该账号已有采集作品，暂不支持跨空间迁移；请先处理作品数据，避免账号与作品分属不同空间。");
  }

  db.update(accounts)
    .set({
      platform: input.platform ?? existing.platform,
      name: nextName,
      ch: nextCh,
      description:
        input.description === undefined
          ? existing.description
          : input.description?.trim() || null,
      color:
        input.color === undefined ? existing.color : input.color?.trim() || null,
      workspaceId: nextWorkspaceId,
      updatedAt: now,
    })
    .where(eq(accounts.id, id))
    .run();

  const updated = db.select().from(accounts).where(eq(accounts.id, id)).get()!;
  return toAccountDto(db, updated);
}

export function setAccountStatus(
  db: Db,
  id: string,
  status: "active" | "inactive",
): { account: AccountDto } {
  const existing = db.select().from(accounts).where(eq(accounts.id, id)).get();
  if (!existing) throw new Error("账号不存在");

  const now = new Date().toISOString();
  if (status === "inactive") {
    const activeCount = db
      .select()
      .from(accounts)
      .where(eq(accounts.status, "active"))
      .all().length;
    if (existing.status === "active" && activeCount <= 1) {
      throw new Error("至少保留一个启用中的工作区账号");
    }
    db.update(accounts)
      .set({ status: "inactive", updatedAt: now })
      .where(eq(accounts.id, id))
      .run();
  } else {
    db.update(accounts)
      .set({ status: "active", updatedAt: now })
      .where(eq(accounts.id, id))
      .run();
  }

  const updated = db.select().from(accounts).where(eq(accounts.id, id)).get()!;
  return { account: toAccountDto(db, updated) };
}


/**
 * 彻底删除一个账号及其全部关联数据（不可逆）。
 *
 * 数据库 `foreign_keys = ON`，必须严格按「子表 → 父表」顺序删除，
 * 否则外键约束会拒绝删除父表行。删除前由服务端负责 SQL 快照备份；
 * 本函数只做数据清理、磁盘图片文件移除与 lastAccount 迁移。
 */
export function deleteAccount(
  db: Db,
  id: string,
  opts: { dataDir?: string } = {},
): {
  deletedId: string;
  fallbackAccountSlug: string | null;
  deletedCounts: Record<string, number>;
} {
  const existing = db.select().from(accounts).where(eq(accounts.id, id)).get();
  if (!existing) throw new Error("账号不存在");

  // 保护：沿用停用逻辑，至少保留 1 个启用账号
  if (existing.status === "active") {
    const activeCount = db
      .select()
      .from(accounts)
      .where(eq(accounts.status, "active"))
      .all().length;
    if (activeCount <= 1) throw new Error("至少保留一个启用中的工作区账号");
  }

  const counts: Record<string, number> = {};
  const topicIds = db
    .select({ id: topics.id })
    .from(topics)
    .where(eq(topics.accountId, id))
    .all()
    .map((r) => r.id);
  // 新项目继续引用选题时不能连带删除，先于任何写入检查。
  const linkedProjects = topicIds.length
    ? db.select({ id: contentProjects.id }).from(contentProjects).where(inArray(contentProjects.topicId, topicIds)).all()
    : [];
  if (linkedProjects.length > 0) {
    throw new Error(`账号选题仍被 ${linkedProjects.length} 个内容项目引用，请先解除引用再删除账号`);
  }

  // 收集账号独占资产的磁盘路径；空间共享资产不随账号删除。
  const assetPaths = db
    .select({ path: assets.path })
    .from(assets)
    .where(eq(assets.accountId, id))
    .all()
    .map((r) => r.path);

  db.transaction(() => {
  const publicationIds = db.select({ id: workPublications.id }).from(workPublications)
    .where(eq(workPublications.accountId, id)).all().map((r) => r.id);
  const adaptationIds = db.select({ id: platformAdaptations.id }).from(platformAdaptations)
    .where(eq(platformAdaptations.accountId, id)).all().map((r) => r.id);

  // 1. 新模型账号引用：母稿、版本和通用包属于空间，保留。
  // 包路径是未登记外键的历史引用，删除适配前显式清空。
  if (adaptationIds.length) {
    db.update(workPublications).set({ adaptationId: null })
      .where(inArray(workPublications.adaptationId, adaptationIds)).run();
    db.update(assets).set({ adaptationId: null })
      .where(inArray(assets.adaptationId, adaptationIds)).run();
  }
  const publicationRef = publicationIds.length ? inArray(workMetricDaily.publicationId, publicationIds) : sql`0`;
  const adaptationRef = adaptationIds.length ? inArray(workMetricDaily.adaptationId, adaptationIds) : sql`0`;
  db.update(workMetricDaily).set({ publicationId: null, adaptationId: null })
    .where(or(publicationRef, adaptationRef)).run();
  counts.work_metric_daily = db.delete(workMetricDaily)
    .where(or(eq(workMetricDaily.accountId, id), publicationIds.length ? inArray(workMetricDaily.publicationId, publicationIds) : sql`0`))
    .run().changes;
  db.update(workMetricSamples).set({ publicationId: null, adaptationId: null })
    .where(or(
      publicationIds.length ? inArray(workMetricSamples.publicationId, publicationIds) : sql`0`,
      adaptationIds.length ? inArray(workMetricSamples.adaptationId, adaptationIds) : sql`0`,
    )).run();
  counts.work_metric_samples = db.delete(workMetricSamples)
    .where(or(eq(workMetricSamples.accountId, id), publicationIds.length ? inArray(workMetricSamples.publicationId, publicationIds) : sql`0`))
    .run().changes;
  counts.work_campaigns = db.delete(workCampaigns).where(eq(workCampaigns.accountId, id)).run().changes;
  db.update(works).set({ linkedPublicationId: null, linkedAdaptationId: null })
    .where(or(
      publicationIds.length ? inArray(works.linkedPublicationId, publicationIds) : sql`0`,
      adaptationIds.length ? inArray(works.linkedAdaptationId, adaptationIds) : sql`0`,
    )).run();
  counts.work_publications = db.delete(workPublications).where(eq(workPublications.accountId, id)).run().changes;
  counts.platform_adaptations = db.delete(platformAdaptations).where(eq(platformAdaptations.accountId, id)).run().changes;
  // 历史来源账号不构成 IP 角色归属，解除引用以保留空间角色库。
  db.update(ipCharacters).set({ accountId: null }).where(eq(ipCharacters.accountId, id)).run();

  // 2. 素材仅按选题清理；旧内容关联已退役。
  counts.materials = db
    .delete(materials)
    .where(topicIds.length > 0 ? inArray(materials.topicId, topicIds) : sql`0`)
    .run().changes;

  // 4. 选题目标（依赖 topics / accounts）
  counts.topic_targets = db
    .delete(topicTargets)
    .where(
      or(
        eq(topicTargets.accountId, id),
        topicIds.length > 0 ? inArray(topicTargets.topicId, topicIds) : sql`0`,
      ),
    )
    .run().changes;

  // 3. 热点（按 accountId 删最干净）
  counts.radar_items = db.delete(radarItems).where(eq(radarItems.accountId, id)).run().changes;

  // 4. 账号独占资产
  counts.assets = db.delete(assets).where(eq(assets.accountId, id)).run().changes;

  // 5. 选题（依赖 accounts）
  counts.topics = db.delete(topics).where(eq(topics.accountId, id)).run().changes;

  // 9. 账号级数据
  counts.inspirations = db.delete(inspirations).where(eq(inspirations.accountId, id)).run().changes;
  // 配置与 IP 形象已归属工作空间（L1.3），仅解除历史来源账号引用。
  db.update(specs).set({ accountId: null }).where(eq(specs.accountId, id)).run();
  db.update(series).set({ accountId: null }).where(eq(series.accountId, id)).run();
  counts.ip_characters = 0;
  counts.specs = 0;
  // chat_sessions.account_key 存的是 slug，不是 id
  counts.chat_sessions = db.delete(chatSessions).where(eq(chatSessions.accountKey, existing.slug)).run().changes;
  counts.radar_runs = db.delete(radarRuns).where(eq(radarRuns.accountId, id)).run().changes;
  counts.import_ledger = db.delete(importLedger).where(eq(importLedger.accountId, id)).run().changes;
  // radar_sources：accountId 为 null 的是共用内置源，只删绑定到该账号的
  counts.radar_sources = db.delete(radarSources).where(eq(radarSources.accountId, id)).run().changes;

  // 10. 期号序列归属工作空间，删除账号不清理；仅清历史页签残留
  counts.series = 0;
  counts.workspace_tabs = db.delete(workspaceTabs).where(eq(workspaceTabs.accountId, id)).run().changes;

  // 11. 账号关系（依赖 accounts）
  counts.account_relations = db
    .delete(accountRelations)
    .where(or(eq(accountRelations.accountA, id), eq(accountRelations.accountB, id)))
    .run().changes;

  // 12. 全文索引（fts_docs 可能尚未初始化，失败忽略）
  try {
    counts.fts_docs = db.run(sql`DELETE FROM fts_docs WHERE account_id = ${id}`).changes;
  } catch {
    counts.fts_docs = 0;
  }

  // 13. 账号本身
  counts.accounts = db.delete(accounts).where(eq(accounts.id, id)).run().changes;
  }); // 任何外键或清理异常都会回滚，避免留下半删除状态。

  // 14. 磁盘文件清理
  if (opts.dataDir) {
    for (const rel of assetPaths) {
      try {
        fs.rmSync(path.join(opts.dataDir, rel), { force: true });
      } catch {
        /* 文件已不存在或权限不足，忽略 */
      }
    }
    // ip_ref 专用目录删除后可能变空，顺带清理
    const ipRefDir = path.join(opts.dataDir, "assets", "ip-ref", existing.slug);
    try {
      fs.rmdirSync(ipRefDir);
    } catch {
      /* 目录非空或不存在，忽略 */
    }
  }

  // 15. lastAccount 迁移：删除的是当前激活账号时，切到剩余第一个启用账号
  let fallbackAccountSlug: string | null = null;
  if (getSetting(db, LAST_ACCOUNT_SETTING_KEY) === existing.slug) {
    const fallback = db
      .select()
      .from(accounts)
      .where(eq(accounts.status, "active"))
      .orderBy(accounts.createdAt)
      .get();
    fallbackAccountSlug = fallback?.slug ?? "";
    setSetting(db, LAST_ACCOUNT_SETTING_KEY, fallbackAccountSlug);
  }

  return { deletedId: id, fallbackAccountSlug, deletedCounts: counts };
}
