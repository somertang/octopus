/** P3b 新事实模型：发布实例、发布审计、指标与商业归因。不读写旧七步表。 */
import type { Db } from "@ws/db";
import {
  accounts,
  contentProjectMaterials,
  contentWorkRevisions,
  contentWorks,
  platformAdaptations,
  workCampaigns,
  workMetricDaily,
  workMetricSamples,
  workPublicationEvents,
  workPublications,
  workspaces,
} from "@ws/db";
import { and, desc, eq } from "drizzle-orm";
import crypto from "node:crypto";
import { getWork, type WorkForm } from "./projects.js";
import { renderWorkBody } from "./projects.js";
import { PUBLICATION_STATES, PUBLICATION_STATE_LABELS, LOCKED_PUBLICATION_STATES, type PublicationState } from "./kernel/publications.js";

export { PUBLICATION_STATES, PUBLICATION_STATE_LABELS };
export type { PublicationState };

export class WorkFactsError extends Error {
  constructor(public code: "not_found" | "forbidden" | "conflict" | "invalid", message: string) {
    super(message);
    this.name = "WorkFactsError";
  }
}

function newId(prefix: string) { return `${prefix}_${crypto.randomUUID().slice(0, 10)}`; }
function now() { return new Date().toISOString(); }
function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  try { return raw ? JSON.parse(raw) as T : fallback; } catch { return fallback; }
}

function requireWorkspace(db: Db, workspaceId: string) {
  const row = db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).get();
  if (!row) throw new WorkFactsError("not_found", "空间不存在。");
  return row;
}

function requireWork(db: Db, workId: string, workspaceId: string) {
  requireWorkspace(db, workspaceId);
  const work = getWork(db, workId, workspaceId);
  if (!work) throw new WorkFactsError("not_found", "作品不存在或不属于当前空间。");
  return work;
}

function requireAccount(db: Db, accountId: string, workspaceId: string, platform: string) {
  const account = db.select().from(accounts).where(eq(accounts.id, accountId)).get();
  if (!account || account.workspaceId !== workspaceId) throw new WorkFactsError("forbidden", "目标账号不存在或不属于当前空间。");
  if (account.platform !== platform) throw new WorkFactsError("invalid", "目标账号平台与发布平台不一致。");
  return account;
}

function requireRevision(db: Db, revisionId: string, workId: string, workspaceId: string) {
  const revision = db.select().from(contentWorkRevisions).where(and(
    eq(contentWorkRevisions.id, revisionId), eq(contentWorkRevisions.workId, workId),
  )).get();
  if (!revision) throw new WorkFactsError("not_found", "母稿版本不存在或不属于该作品。");
  const work = requireWork(db, workId, workspaceId);
  return { revision, work };
}

function buildSnapshot(work: { id: string; form: string; title: string }, revision: typeof contentWorkRevisions.$inferSelect, adaptation?: typeof platformAdaptations.$inferSelect) {
  const body = parseJson<Record<string, unknown>>(revision.body, {});
  const rendered = renderWorkBody(work.form as WorkForm, revision.title, body);
  const source = adaptation ?? revision;
  return {
    title: adaptation?.title || revision.title,
    caption: adaptation?.body || rendered.markdown,
    tags: adaptation ? parseJson<string[]>(adaptation.tags, []) : parseJson<string[]>(body.tags as string | undefined, []),
    mediaRefs: adaptation ? parseJson<unknown[]>(adaptation.mediaRefs, []) : [],
    capturedAt: now(),
    workId: work.id,
    revisionId: revision.id,
    adaptationId: adaptation?.id ?? null,
    contentHash: revision.contentHash,
  };
}

export function listWorkPublications(db: Db, workspaceId: string, workId?: string) {
  requireWorkspace(db, workspaceId);
  return db.select().from(workPublications).where(and(
    eq(workPublications.workspaceId, workspaceId),
    workId ? eq(workPublications.workId, workId) : undefined,
  )).orderBy(desc(workPublications.createdAt)).all();
}

export function getWorkPublication(db: Db, id: string, workspaceId: string) {
  const row = db.select().from(workPublications).where(and(eq(workPublications.id, id), eq(workPublications.workspaceId, workspaceId))).get();
  if (!row) throw new WorkFactsError("not_found", "发布记录不存在或不属于当前空间。");
  const events = db.select().from(workPublicationEvents).where(eq(workPublicationEvents.publicationId, id)).orderBy(desc(workPublicationEvents.createdAt)).all();
  return { publication: row, events };
}

export type CreatePublicationInput = {
  workspaceId: string;
  workId: string;
  revisionId: string;
  adaptationId?: string | null;
  accountId: string;
  platform: string;
  contentType: string;
  plannedAt?: string | null;
  idempotencyKey?: string;
};

export function createPublication(db: Db, input: CreatePublicationInput) {
  return db.transaction((tx) => {
    const { revision, work } = requireRevision(tx as unknown as Db, input.revisionId, input.workId, input.workspaceId);
    if (work.status !== "finalized" || work.latestRevisionNo < revision.revisionNo) {
      throw new WorkFactsError("conflict", "只有已定稿作品版本可以登记发布。");
    }
    requireAccount(tx as unknown as Db, input.accountId, input.workspaceId, input.platform);
    let adaptation: typeof platformAdaptations.$inferSelect | undefined;
    if (input.adaptationId) {
      adaptation = tx.select().from(platformAdaptations).where(and(
        eq(platformAdaptations.id, input.adaptationId), eq(platformAdaptations.workspaceId, input.workspaceId),
        eq(platformAdaptations.workId, input.workId), eq(platformAdaptations.revisionId, input.revisionId),
      )).get();
      if (!adaptation) throw new WorkFactsError("not_found", "适配稿不存在或不属于该作品版本。");
      if (adaptation.platform !== input.platform || adaptation.accountId !== input.accountId) {
        throw new WorkFactsError("invalid", "适配稿的平台或账号与发布目标不一致。");
      }
      if (adaptation.status !== "confirmed") throw new WorkFactsError("conflict", "只有已确认的适配稿可以登记发布。");
    }
    const idempotencyKey = input.idempotencyKey?.trim() || newId("idem");
    const existing = tx.select().from(workPublications).where(and(
      eq(workPublications.workspaceId, input.workspaceId), eq(workPublications.idempotencyKey, idempotencyKey),
    )).get();
    if (existing) return getWorkPublication(tx as unknown as Db, existing.id, input.workspaceId);
    const id = newId("wpub");
    tx.insert(workPublications).values({
      id, workspaceId: input.workspaceId, workId: input.workId, revisionId: input.revisionId,
      adaptationId: adaptation?.id ?? null, accountId: input.accountId, platform: input.platform,
      contentType: input.contentType, state: "planned", plannedAt: input.plannedAt ?? null,
      snapshotJson: JSON.stringify(buildSnapshot(work, revision, adaptation)), idempotencyKey,
    }).run();
    tx.insert(workPublicationEvents).values({
      id: newId("wpev"), publicationId: id, toState: "planned", eventType: "create", detail: "登记发布计划",
    }).run();
    return getWorkPublication(tx as unknown as Db, id, input.workspaceId);
  });
}

export function transitionPublication(db: Db, input: {
  id: string; workspaceId: string; toState: PublicationState; force?: boolean;
  detail?: string; url?: string; externalId?: string; publishedTitle?: string; publishedAt?: string | null;
}) {
  if (!(PUBLICATION_STATES as readonly string[]).includes(input.toState)) throw new WorkFactsError("invalid", "未知发布状态。");
  return db.transaction((tx) => {
    const { publication } = getWorkPublication(tx as unknown as Db, input.id, input.workspaceId);
    const from = publication.state as PublicationState;
    if (from === input.toState) return { publication, events: [] };
    if (LOCKED_PUBLICATION_STATES.has(from) && !input.force) {
      throw new WorkFactsError("conflict", `${PUBLICATION_STATE_LABELS[from]}状态受防重锁保护，非 force 不能回退或重跑。`);
    }
    const timestamp = now();
    tx.update(workPublications).set({
      state: input.toState,
      url: input.url ?? publication.url,
      externalId: input.externalId ?? publication.externalId,
      publishedTitle: input.publishedTitle ?? publication.publishedTitle,
      publishedAt: input.toState === "published" ? input.publishedAt ?? timestamp : publication.publishedAt,
      attemptCount: publication.attemptCount + 1,
      detail: input.detail ?? publication.detail,
      updatedAt: timestamp,
    }).where(eq(workPublications.id, publication.id)).run();
    tx.insert(workPublicationEvents).values({
      id: newId("wpev"), publicationId: publication.id, fromState: from, toState: input.toState,
      eventType: input.force ? "force_transition" : "transition", detail: input.detail ?? null,
      payloadJson: JSON.stringify({ url: input.url ?? null, externalId: input.externalId ?? null }),
    }).run();
    return getWorkPublication(tx as unknown as Db, publication.id, input.workspaceId);
  });
}

function metricScope(db: Db, input: { workspaceId: string; workId: string; publicationId?: string | null; adaptationId?: string | null; accountId?: string | null; platform: string }) {
  requireWork(db, input.workId, input.workspaceId);
  let accountId = input.accountId ?? null;
  let publicationId = input.publicationId ?? null;
  if (input.adaptationId) {
    const adaptation = db.select().from(platformAdaptations).where(and(
      eq(platformAdaptations.id, input.adaptationId),
      eq(platformAdaptations.workspaceId, input.workspaceId),
      eq(platformAdaptations.workId, input.workId),
      eq(platformAdaptations.platform, input.platform),
    )).get();
    if (!adaptation) throw new WorkFactsError("invalid", "适配稿与作品、空间或平台不一致。");
    if (publicationId && adaptation.id !== db.select().from(workPublications).where(eq(workPublications.id, publicationId)).get()?.adaptationId) {
      throw new WorkFactsError("invalid", "指标适配稿与发布实例不一致。");
    }
  }
  if (publicationId) {
    const pub = getWorkPublication(db, publicationId, input.workspaceId).publication;
    if (pub.workId !== input.workId || pub.platform !== input.platform) throw new WorkFactsError("invalid", "发布实例与作品或平台不一致。");
    accountId = pub.accountId;
  } else if (accountId) {
    requireAccount(db, accountId, input.workspaceId, input.platform);
  }
  return { accountId, publicationId, scopeKey: publicationId ? `publication:${publicationId}` : `work:${input.workId}` };
}

export type MetricInput = {
  workspaceId: string; workId: string; platform: string; accountId?: string | null;
  publicationId?: string | null; adaptationId?: string | null;
  views?: number | null; likes?: number | null; comments?: number | null; favorites?: number | null; shares?: number | null;
  extra?: Record<string, unknown>; source?: string;
};

export function recordWorkMetric(db: Db, input: MetricInput & { day: string; collectedAt?: string }) {
  return db.transaction((tx) => {
    const scope = metricScope(db, input);
    const values = {
      workspaceId: input.workspaceId, workId: input.workId, publicationId: scope.publicationId,
      adaptationId: input.adaptationId ?? null, accountId: scope.accountId, platform: input.platform,
      scopeKey: scope.scopeKey, day: input.day, views: input.views ?? null, likes: input.likes ?? null,
      comments: input.comments ?? null, favorites: input.favorites ?? null, shares: input.shares ?? null,
      extra: JSON.stringify(input.extra ?? {}), source: input.source ?? "manual", collectedAt: input.collectedAt ?? now(),
    };
    const existing = tx.select().from(workMetricDaily).where(and(eq(workMetricDaily.scopeKey, scope.scopeKey), eq(workMetricDaily.platform, input.platform), eq(workMetricDaily.day, input.day))).get();
    const merged = existing ? {
      views: input.views === undefined ? existing.views : input.views,
      likes: input.likes === undefined ? existing.likes : input.likes,
      comments: input.comments === undefined ? existing.comments : input.comments,
      favorites: input.favorites === undefined ? existing.favorites : input.favorites,
      shares: input.shares === undefined ? existing.shares : input.shares,
      extra: input.extra === undefined ? existing.extra : values.extra,
      source: input.source ?? existing.source,
      collectedAt: input.collectedAt ?? existing.collectedAt,
    } : values;
    tx.insert(workMetricDaily).values({ id: newId("wmd"), ...values }).onConflictDoUpdate({
      target: [workMetricDaily.scopeKey, workMetricDaily.platform, workMetricDaily.day],
      set: { ...merged, updatedAt: now() },
    }).run();
    return tx.select().from(workMetricDaily).where(and(eq(workMetricDaily.scopeKey, scope.scopeKey), eq(workMetricDaily.platform, input.platform), eq(workMetricDaily.day, input.day))).get();
  });
}

export function recordWorkMetricSample(db: Db, input: MetricInput & { ts: string }) {
  return db.transaction((tx) => {
    const scope = metricScope(db, input);
    const values = {
      workspaceId: input.workspaceId, workId: input.workId, publicationId: scope.publicationId,
      adaptationId: input.adaptationId ?? null, accountId: scope.accountId, platform: input.platform,
      scopeKey: scope.scopeKey, ts: input.ts, views: input.views ?? null, likes: input.likes ?? null,
      comments: input.comments ?? null, favorites: input.favorites ?? null, shares: input.shares ?? null,
    };
    const existing = tx.select().from(workMetricSamples).where(and(eq(workMetricSamples.scopeKey, scope.scopeKey), eq(workMetricSamples.platform, input.platform), eq(workMetricSamples.ts, input.ts))).get();
    const merged = existing ? {
      views: input.views === undefined ? existing.views : input.views,
      likes: input.likes === undefined ? existing.likes : input.likes,
      comments: input.comments === undefined ? existing.comments : input.comments,
      favorites: input.favorites === undefined ? existing.favorites : input.favorites,
      shares: input.shares === undefined ? existing.shares : input.shares,
    } : values;
    tx.insert(workMetricSamples).values({ id: newId("wms"), ...values }).onConflictDoUpdate({
      target: [workMetricSamples.scopeKey, workMetricSamples.platform, workMetricSamples.ts], set: merged,
    }).run();
    return tx.select().from(workMetricSamples).where(and(eq(workMetricSamples.scopeKey, scope.scopeKey), eq(workMetricSamples.platform, input.platform), eq(workMetricSamples.ts, input.ts))).get();
  });
}

export function getWorkMetrics(db: Db, workspaceId: string, workId: string) {
  requireWork(db, workId, workspaceId);
  return {
    daily: db.select().from(workMetricDaily).where(and(eq(workMetricDaily.workspaceId, workspaceId), eq(workMetricDaily.workId, workId))).orderBy(desc(workMetricDaily.day)).all(),
    samples: db.select().from(workMetricSamples).where(and(eq(workMetricSamples.workspaceId, workspaceId), eq(workMetricSamples.workId, workId))).orderBy(desc(workMetricSamples.ts)).limit(500).all(),
  };
}

export type CampaignInput = {
  workspaceId: string; workId: string; accountId: string; platform: string; campaignKey: string;
  targetUrl: string; trackedUrl: string; shopName?: string | null; source?: string;
  clicks?: number; leads?: number; orders?: number; grossAmountCents?: number; refundAmountCents?: number;
};

export function upsertWorkCampaign(db: Db, input: CampaignInput) {
  requireWork(db, input.workId, input.workspaceId);
  requireAccount(db, input.accountId, input.workspaceId, input.platform);
  const key = input.campaignKey.trim();
  if (!key) throw new WorkFactsError("invalid", "campaignKey 不能为空。");
  const gross = input.grossAmountCents ?? 0;
  const refund = input.refundAmountCents ?? 0;
  if (gross < 0 || refund < 0 || refund > gross) throw new WorkFactsError("invalid", "金额必须为非负整数分，且退款不能超过总额。");
  const values = {
    workspaceId: input.workspaceId, workId: input.workId, accountId: input.accountId, platform: input.platform,
    campaignKey: key, targetUrl: input.targetUrl, trackedUrl: input.trackedUrl, shopName: input.shopName?.trim() || null,
    clicks: input.clicks ?? 0, leads: input.leads ?? 0, orders: input.orders ?? 0,
    grossAmountCents: gross, refundAmountCents: refund, netAmountCents: gross - refund,
    source: input.source ?? "manual", updatedAt: now(),
  };
  const inserted = db.insert(workCampaigns).values({ id: newId("wcamp"), ...values }).onConflictDoNothing({
    target: workCampaigns.campaignKey,
  }).run();
  if (!inserted.changes) {
    const existing = db.select().from(workCampaigns).where(eq(workCampaigns.campaignKey, key)).get()!;
    if (existing.workspaceId !== input.workspaceId || existing.workId !== input.workId) {
      throw new WorkFactsError("conflict", "campaignKey 已被其他作品使用，不能覆盖其归因数据。");
    }
    db.update(workCampaigns).set(values).where(and(
      eq(workCampaigns.id, existing.id), eq(workCampaigns.workspaceId, input.workspaceId), eq(workCampaigns.workId, input.workId),
    )).run();
  }
  return db.select().from(workCampaigns).where(and(
    eq(workCampaigns.workspaceId, input.workspaceId),
    eq(workCampaigns.workId, input.workId),
    eq(workCampaigns.campaignKey, key),
  )).get()!;
}

export function listWorkCampaigns(db: Db, workspaceId: string, workId: string) {
  requireWork(db, workId, workspaceId);
  return db.select().from(workCampaigns).where(and(eq(workCampaigns.workspaceId, workspaceId), eq(workCampaigns.workId, workId))).all();
}

export function listProjectMaterialsForFact(db: Db, projectId: string, workspaceId: string) {
  return db.select().from(contentProjectMaterials).where(and(eq(contentProjectMaterials.projectId, projectId), eq(contentProjectMaterials.workspaceId, workspaceId))).all();
}
