import crypto from "node:crypto";
import { accounts, contentWorks, platformAdaptations, workPublicationEvents, workPublications, type Db } from "@ws/db";
import { and, asc, desc, eq } from "drizzle-orm";
import { contentWorkRevisions } from "@ws/db";
import { getWork } from "../projects.js";
import { platformLabel } from "../infra/metrics.js";

export const PUBLICATION_STATES = [
  "planned",
  "pending",
  "running",
  "filled",
  "awaiting_user",
  "scheduled",
  "published",
  "failed",
  "not_logged_in",
  "stopped",
  "skipped",
] as const;

export type PublicationState = (typeof PUBLICATION_STATES)[number];

/** 已经到位、受防重锁保护的状态（非 force 禁止回退重跑） */
export const LOCKED_PUBLICATION_STATES: ReadonlySet<PublicationState> = new Set([
  "filled",
  "awaiting_user",
  "scheduled",
  "published",
]);

/** 属于“重跑/重启”的早期状态，对 LOCKED 状态禁止直接降级 */
const RERUN_STATES: ReadonlySet<PublicationState> = new Set([
  "planned",
  "pending",
  "running",
]);

export const PUBLICATION_STATE_LABELS: Record<PublicationState, string> = {
  planned: "计划中",
  pending: "等待执行",
  running: "执行中",
  filled: "已填好",
  awaiting_user: "待你点发布",
  scheduled: "已定时",
  published: "已发布",
  failed: "异常",
  not_logged_in: "未登录",
  stopped: "已停止",
  skipped: "跳过",
};

/**
 * 发布文案快照（F5）：平台进入「已填好」及之后时，把当时的成稿固化一份。
 * 目的是事后核对「平台上实际发出去的是什么」，而不是永远跟着最新草稿走。
 */
export type PublicationSnapshot = {
  title: string;
  caption: string;
  tags: string[];
  capturedAt: string;
  /** 快照来源的产物版本，便于回溯 */
  artifactId: string | null;
  artifactVersion: number | null;
};

/** 快照与「当前最新草稿」的差异：只比较真正发出去的三个字段。 */
export type SnapshotDriftInfo = {
  changed: boolean;
  fields: Array<"title" | "caption" | "tags">;
  message: string | null;
};

type DraftBody = { noteTitle: string; caption: string; tags: string[] };

function parseDraftBody(raw: string | null | undefined): DraftBody | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<DraftBody>;
    if (!parsed || typeof parsed !== "object") return null;
    const caption = typeof parsed.caption === "string" ? parsed.caption : "";
    const title = typeof parsed.noteTitle === "string" ? parsed.noteTitle : "";
    const tags = Array.isArray(parsed.tags)
      ? parsed.tags.filter((t): t is string => typeof t === "string")
      : [];
    if (!title && !caption) return null;
    return { noteTitle: title, caption, tags };
  } catch {
    return null;
  }
}

function readSnapshot(raw: string | null | undefined): PublicationSnapshot | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PublicationSnapshot>;
    if (!parsed || typeof parsed !== "object") return null;
    return {
      title: typeof parsed.title === "string" ? parsed.title : "",
      caption: typeof parsed.caption === "string" ? parsed.caption : "",
      tags: Array.isArray(parsed.tags)
        ? parsed.tags.filter((t): t is string => typeof t === "string")
        : [],
      capturedAt: typeof parsed.capturedAt === "string" ? parsed.capturedAt : "",
      artifactId: typeof parsed.artifactId === "string" ? parsed.artifactId : null,
      artifactVersion:
        typeof parsed.artifactVersion === "number" ? parsed.artifactVersion : null,
    };
  } catch {
    return null;
  }
}

const sameTags = (a: string[], b: string[]) =>
  a.length === b.length && a.every((tag, i) => tag === b[i]);

function detectSnapshotDrift(
  snapshot: PublicationSnapshot | null,
  current: DraftBody | null,
): SnapshotDriftInfo {
  if (!snapshot || !current) {
    return { changed: false, fields: [], message: null };
  }
  const fields: SnapshotDriftInfo["fields"] = [];
  if (snapshot.title !== current.noteTitle) fields.push("title");
  if (snapshot.caption !== current.caption) fields.push("caption");
  if (!sameTags(snapshot.tags, current.tags)) fields.push("tags");
  if (fields.length === 0) {
    return { changed: false, fields, message: null };
  }
  const label: Record<(typeof fields)[number], string> = {
    title: "标题",
    caption: "正文",
    tags: "话题标签",
  };
  return {
    changed: true,
    fields,
    message: `当前草稿的${fields.map((f) => label[f]).join("、")}已与快照不同`,
  };
}

export type ScheduleDriftInfo = {
  drifted: boolean;
  diffMinutes: number;
  message: string | null;
};

/**
 * 定时漂移检测（对标麦田 hub.mjs:271-278）：
 * 比较计划定时与平台实际记录的发布/定时时间，偏差超过 thresholdMinutes 即告警。
 */
export function detectScheduleDrift(
  plannedAt: string | null | undefined,
  actualAt: string | null | undefined,
  thresholdMinutes = 5,
): ScheduleDriftInfo {
  if (!plannedAt || !actualAt) {
    return { drifted: false, diffMinutes: 0, message: null };
  }
  const pMs = Date.parse(plannedAt);
  const aMs = Date.parse(actualAt);
  if (!Number.isFinite(pMs) || !Number.isFinite(aMs)) {
    return { drifted: false, diffMinutes: 0, message: null };
  }
  const diffMinutes = Math.round((aMs - pMs) / 60_000);
  const drifted = Math.abs(diffMinutes) > thresholdMinutes;
  if (!drifted) {
    return { drifted: false, diffMinutes, message: null };
  }
  const sign = diffMinutes > 0 ? "+" : "";
  return {
    drifted: true,
    diffMinutes,
    message: `平台实际时间与计划偏差 ${sign}${diffMinutes} 分钟，请核对后台定时设置`,
  };
}

function resolveWork(db: Db, id: string) {
  const work = db.select().from(contentWorks).where(eq(contentWorks.id, id)).get();
  if (!work) throw new Error(`未找到作品：${id}`);
  return work;
}

function currentDraftOf(db: Db, workId: string) {
  const work = resolveWork(db, workId);
  const revision = db.select().from(contentWorkRevisions).where(eq(contentWorkRevisions.workId, workId)).orderBy(desc(contentWorkRevisions.revisionNo)).get();
  if (!revision) return { draft: null as DraftBody | null, revision: null };
  try {
    const parsed = JSON.parse(revision.body) as Record<string, unknown>;
    const caption = typeof parsed.caption === "string" ? parsed.caption : typeof parsed.markdown === "string" ? parsed.markdown : typeof parsed.text === "string" ? parsed.text : "";
    const title = typeof parsed.noteTitle === "string" ? parsed.noteTitle : revision.title;
    return { draft: { noteTitle: title, caption, tags: Array.isArray(parsed.tags) ? parsed.tags.filter((x): x is string => typeof x === "string") : [] }, revision };
  } catch { return { draft: null, revision }; }
}

function toView(row: typeof workPublications.$inferSelect, currentDraft: DraftBody | null = null): PublicationView {
  const state = (PUBLICATION_STATES.includes(row.state as PublicationState) ? row.state : "planned") as PublicationState;
  const snapshot = readSnapshot(row.snapshotJson);
  return {
    id: row.id, contentId: row.workId, platform: row.platform, platformLabel: platformLabel(row.platform),
    state, stateLabel: PUBLICATION_STATE_LABELS[state], locked: LOCKED_PUBLICATION_STATES.has(state),
    plannedAt: row.plannedAt ?? null, publishedAt: row.publishedAt ?? null, publishedTitle: row.publishedTitle ?? null,
    url: row.url ?? null, detail: row.detail ?? null, screenshotPath: row.screenshotPath ?? null,
    drift: detectScheduleDrift(row.plannedAt, row.publishedAt), snapshot,
    snapshotDrift: detectSnapshotDrift(snapshot, currentDraft), updatedAt: row.updatedAt,
  };
}

export function listPublications(db: Db, workId: string): PublicationView[] {
  resolveWork(db, workId);
  const rows = db.select().from(workPublications).where(eq(workPublications.workId, workId)).orderBy(asc(workPublications.createdAt)).all();
  const { draft } = currentDraftOf(db, workId);
  return rows.map((row) => toView(row, draft));
}

export function capturePublicationSnapshot(db: Db, workId: string, platform: string): PublicationView {
  resolveWork(db, workId);
  const row = db.select().from(workPublications).where(and(eq(workPublications.workId, workId), eq(workPublications.platform, platform.trim()))).get();
  if (!row) throw new Error(`该平台还没有发布记录：${platform}`);
  const { draft, revision } = currentDraftOf(db, workId);
  if (!draft || !revision) throw new Error("还没有可用草稿，无法生成快照");
  const snapshot: PublicationSnapshot = { title: draft.noteTitle, caption: draft.caption, tags: draft.tags, capturedAt: new Date().toISOString(), artifactId: revision.id, artifactVersion: revision.revisionNo };
  db.update(workPublications).set({ snapshotJson: JSON.stringify(snapshot), updatedAt: snapshot.capturedAt }).where(eq(workPublications.id, row.id)).run();
  return toView(db.select().from(workPublications).where(eq(workPublications.id, row.id)).get()!, draft);
}

export type PublicationView = {
  id: string; contentId: string; platform: string; platformLabel: string; state: PublicationState; stateLabel: string;
  locked: boolean; plannedAt: string | null; publishedAt: string | null; publishedTitle: string | null; url: string | null;
  detail: string | null; screenshotPath: string | null; drift: ScheduleDriftInfo; snapshot: PublicationSnapshot | null;
  snapshotDrift: SnapshotDriftInfo; updatedAt: string;
};

const CAPTURE_STATES: ReadonlySet<PublicationState> = new Set(["filled", "awaiting_user", "scheduled", "published"]);

export type UpsertPublicationInput = {
  contentCode: string; platform: string; state: PublicationState; plannedAt?: string | null; publishedAt?: string | null;
  publishedTitle?: string | null; url?: string | null; detail?: string | null; screenshotPath?: string | null; force?: boolean;
};

export function upsertPublication(db: Db, input: UpsertPublicationInput): PublicationView {
  const work = resolveWork(db, input.contentCode);
  const workspaceId = work.workspaceId;
  const platform = input.platform.trim();
  if (!(PUBLICATION_STATES as readonly string[]).includes(input.state)) throw new Error(`非法发布状态：${input.state}`);
  if (!platform) throw new Error("platform 不能为空");
  const existing = db.select().from(workPublications).where(and(eq(workPublications.workId, work.id), eq(workPublications.platform, platform))).orderBy(desc(workPublications.createdAt)).get();
  if (existing && LOCKED_PUBLICATION_STATES.has(existing.state as PublicationState) && ["planned", "pending", "running"].includes(input.state) && !input.force) {
    throw new Error(`${platformLabel(platform)} 当前处于「${PUBLICATION_STATE_LABELS[existing.state as PublicationState] ?? existing.state}」防重锁状态，禁止直接重跑；确需重跑请传 force=true`);
  }
  const adaptation = db.select().from(platformAdaptations).where(and(eq(platformAdaptations.workId, work.id), eq(platformAdaptations.platform, platform))).orderBy(desc(platformAdaptations.createdAt)).get();
  const account = adaptation?.accountId ? db.select().from(accounts).where(eq(accounts.id, adaptation.accountId)).get() : db.select().from(accounts).where(eq(accounts.platform, platform)).all().find((a) => a.workspaceId === workspaceId);
  if (!account) throw new Error("没有可用的目标账号，请先在平台适配中选择账号");
  const nowIso = new Date().toISOString();
  const { draft, revision } = currentDraftOf(db, work.id);
  if (!revision) throw new Error("还没有定稿版本，无法登记发布");
  let snapshotJson = existing?.snapshotJson ?? "{}";
  if (!existing && CAPTURE_STATES.has(input.state) && draft) snapshotJson = JSON.stringify({ title: draft.noteTitle, caption: draft.caption, tags: draft.tags, capturedAt: nowIso, artifactId: revision.id, artifactVersion: revision.revisionNo } satisfies PublicationSnapshot);
  const values = {
    workspaceId, workId: work.id, revisionId: revision.id, adaptationId: adaptation?.id ?? null,
    accountId: account.id, platform, contentType: adaptation?.contentType ?? "manual", state: input.state,
    plannedAt: input.plannedAt !== undefined ? input.plannedAt : existing?.plannedAt ?? null,
    publishedAt: input.publishedAt !== undefined ? input.publishedAt : existing?.publishedAt ?? (input.state === "published" ? nowIso : null),
    publishedTitle: input.publishedTitle !== undefined ? input.publishedTitle : existing?.publishedTitle ?? work.title,
    url: input.url !== undefined ? input.url : existing?.url ?? null,
    detail: input.detail !== undefined ? input.detail : existing?.detail ?? null,
    screenshotPath: input.screenshotPath !== undefined ? input.screenshotPath : existing?.screenshotPath ?? null,
    snapshotJson, idempotencyKey: existing?.idempotencyKey ?? `legacy:${work.id}:${platform}:${crypto.randomUUID().slice(0, 8)}`,
    attemptCount: (existing?.attemptCount ?? 0) + 1, updatedAt: nowIso,
  };
  const id = existing?.id ?? `cpub_${crypto.randomUUID().slice(0, 12)}`;
  db.transaction((tx) => {
    if (existing) tx.update(workPublications).set(values).where(eq(workPublications.id, id)).run();
    else tx.insert(workPublications).values({ id, ...values }).run();
    tx.insert(workPublicationEvents).values({ id: `cpube_${crypto.randomUUID().slice(0, 12)}`, publicationId: id, fromState: existing?.state ?? null, toState: input.state, eventType: input.force ? "force_transition" : "legacy_upsert", detail: input.detail ?? null }).run();
  });
  return toView(db.select().from(workPublications).where(eq(workPublications.id, id)).get()!, draft);
}
