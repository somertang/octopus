/**
 * 内容项目与作品（docs/36 改版方案 S1）
 *
 * 职责边界：
 * - 项目（content_projects）只承载主题与创作意图，不持有全局 stage/platform。
 * - 作品（content_works）按形式（图文/长文/短文/视频/播客）独立存在，草稿带乐观并发修订号。
 * - 定稿写入不可变版本（content_work_revisions），导出只接受已定稿版本。
 *
 * 所有读写都必须带 workspaceId 校验；前端隐藏按钮不构成权限控制。
 */
import type { Db } from "@ws/db";
import {
  contentProjectMaterials,
  contentProjects,
  contentWorks,
  contentWorkPackages,
  contentWorkRevisions,
  pluginRuns,
  settings,
  topics,
  accounts,
  workspaces,
} from "@ws/db";
import { ZipArchive } from "archiver";
import { and, desc, eq, isNull } from "drizzle-orm";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { checkTextCompliance, type TextComplianceResult } from "./kernel/rules.js";

export const WORK_FORMS = ["image_text", "longform", "shortform", "video", "podcast"] as const;
export type WorkForm = (typeof WORK_FORMS)[number];

export const WORK_FORM_LABELS: Record<WorkForm, string> = {
  image_text: "图文",
  longform: "长文",
  shortform: "短文",
  video: "视频",
  podcast: "播客",
};

export const WORK_SCHEMA_VERSION = 1;

export type ProjectErrorCode = "not_found" | "forbidden" | "conflict" | "invalid";

export class ProjectError extends Error {
  constructor(
    public code: ProjectErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ProjectError";
  }
}

function newId(prefix: string) {
  return `${prefix}_${crypto.randomUUID().slice(0, 10)}`;
}

function sha256(text: string) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/* ------------------------------------------------------------------ *
 * 五种形式的草稿结构与定稿检查（附录 C）
 * ------------------------------------------------------------------ */

export type LongformBody = { schemaVersion: number; markdown: string };
export type ShortformBody = { schemaVersion: number; text: string };
export type ImageTextItem = { id: string; imageRef?: string; caption: string };
export type ImageTextBody = { schemaVersion: number; items: ImageTextItem[]; copy?: string };
export type VideoShot = { index: number; visual: string; narration: string; materialRef?: string; todo?: string };
export type VideoBody = { schemaVersion: number; shots: VideoShot[] };
export type PodcastSegment = { index: number; speaker: string; text: string; note?: string };
export type PodcastBody = { schemaVersion: number; segments: PodcastSegment[] };

export type WorkBody =
  | LongformBody
  | ShortformBody
  | ImageTextBody
  | VideoBody
  | PodcastBody;

export function emptyWorkBody(form: WorkForm): WorkBody {
  switch (form) {
    case "longform":
      return { schemaVersion: WORK_SCHEMA_VERSION, markdown: "" };
    case "shortform":
      return { schemaVersion: WORK_SCHEMA_VERSION, text: "" };
    case "image_text":
      return { schemaVersion: WORK_SCHEMA_VERSION, items: [], copy: "" };
    case "video":
      return { schemaVersion: WORK_SCHEMA_VERSION, shots: [] };
    case "podcast":
      return { schemaVersion: WORK_SCHEMA_VERSION, segments: [] };
  }
}

export function isWorkForm(value: string): value is WorkForm {
  return (WORK_FORMS as readonly string[]).includes(value);
}

/** 返回错误文案；通过返回 null。仅校验结构与必填项，不校验外部资源是否仍存在。 */
export function validateWorkBody(form: WorkForm, raw: unknown): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "正文格式不正确。";
  const body = raw as Record<string, unknown>;
  if (body.schemaVersion !== WORK_SCHEMA_VERSION) {
    return `不支持的正文版本：${String(body.schemaVersion ?? "缺失")}。`;
  }
  switch (form) {
    case "longform":
      return typeof body.markdown === "string" && body.markdown.trim() ? null : "长文正文不能为空。";
    case "shortform":
      return typeof body.text === "string" && body.text.trim() ? null : "短文正文不能为空。";
    case "image_text": {
      const items = body.items;
      if (!Array.isArray(items) || items.length === 0) return "图文至少需要一张图片条目。";
      const usable = items.some(
        (item) =>
          item &&
          typeof item === "object" &&
          ((typeof (item as ImageTextItem).caption === "string" &&
            (item as ImageTextItem).caption.trim()) ||
            (typeof (item as ImageTextItem).imageRef === "string" &&
              (item as ImageTextItem).imageRef!.trim())),
      );
      if (!usable) return "图文至少需要一项配文或图片引用。";
      return null;
    }
    case "video": {
      const shots = body.shots;
      if (!Array.isArray(shots) || shots.length === 0) return "视频至少需要一个镜头。";
      const bad = shots.findIndex(
        (shot) =>
          !shot ||
          typeof shot !== "object" ||
          typeof (shot as VideoShot).visual !== "string" ||
          !(shot as VideoShot).visual.trim() ||
          typeof (shot as VideoShot).narration !== "string",
      );
      return bad >= 0 ? `第 ${bad + 1} 个镜头缺少画面说明或口播字段（无口播请填空字符串）。` : null;
    }
    case "podcast": {
      const segments = body.segments;
      if (!Array.isArray(segments) || segments.length === 0) return "播客至少需要一个段落。";
      const bad = segments.findIndex(
        (seg) =>
          !seg ||
          typeof seg !== "object" ||
          typeof (seg as PodcastSegment).text !== "string" ||
          !(seg as PodcastSegment).text.trim(),
      );
      return bad >= 0 ? `第 ${bad + 1} 段缺少正文。` : null;
    }
  }
}

/* ------------------------------------------------------------------ *
 * 渲染：导出用的 Markdown / 纯文本 / 离线 HTML
 * ------------------------------------------------------------------ */

export interface RenderedWork {
  markdown: string;
  text: string;
  /** 需要人工补齐的项（制作包） */
  pending: string[];
}

function toPlainText(markdown: string) {
  return markdown
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_`>]/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** 制作包里的一条素材引用解析结果。 */
export type PackageMaterialEntry = {
  index: number;
  id: string;
  title: string;
  sourceType: string;
  sourceUrl: string | null;
  excerpt: string;
  /** ok=仍可用；removed=已在项目里移除；missing=记录已不存在 */
  status: "ok" | "removed" | "missing";
};

/**
 * 把定稿版本里的素材 id 解析为可交付的清单。
 *
 * 定稿时记录的是「当时的项目选材快照」，之后作者可以移除选材。
 * 制作包要交给拍摄 / 录音人员，所以不能只把 id 原样写进 manifest——
 * 必须说明哪一项已经不能用了，否则对方拿到手才发现素材不存在。
 */
export function resolvePackageMaterials(
  db: Db,
  projectId: string,
  materialIds: string[],
  fallbackTitles?: Map<string, string>,
): PackageMaterialEntry[] {
  if (materialIds.length === 0) return [];
  const rows = db
    .select()
    .from(contentProjectMaterials)
    .where(eq(contentProjectMaterials.projectId, projectId))
    .all();
  const byId = new Map(rows.map((r) => [r.id, r]));
  return materialIds.map((id, i) => {
    const row = byId.get(id);
    if (!row) {
      return {
        index: i + 1,
        id,
        title: fallbackTitles?.get(id) ?? "",
        sourceType: "",
        sourceUrl: null,
        excerpt: "",
        status: "missing" as const,
      };
    }
    return {
      index: i + 1,
      id,
      title: row.title,
      sourceType: row.sourceType,
      sourceUrl: row.sourceUrl ?? null,
      excerpt: row.excerpt,
      status: row.removedAt ? ("removed" as const) : ("ok" as const),
    };
  });
}

const MATERIAL_STATUS_LABELS: Record<PackageMaterialEntry["status"], string> = {
  ok: "可用",
  removed: "已移除",
  missing: "缺失",
};

function escapeTableCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

/** 生成包内可读的 materials.md。 */
export function renderMaterialsMarkdown(entries: PackageMaterialEntry[]): string {
  const lines = [
    "# 素材清单",
    "",
    "> 定稿时的项目选材快照。标为「已移除」或「缺失」的条目需在交付前补齐或替换。",
    "",
    "| # | 素材 | 来源 | 状态 |",
    "|---|---|---|---|",
  ];
  for (const entry of entries) {
    const source =
      entry.sourceType === "note"
        ? "手工摘录"
        : entry.sourceUrl || entry.sourceType || "—";
    lines.push(
      `| ${entry.index} | ${escapeTableCell(entry.title || "（未命名）")} | ${escapeTableCell(source)} | ${MATERIAL_STATUS_LABELS[entry.status]} |`,
    );
  }
  const usable = entries.filter((e) => e.status === "ok" && e.excerpt.trim());
  if (usable.length > 0) {
    lines.push("", "## 摘录", "");
    for (const entry of usable) {
      lines.push(`### ${entry.title || `素材 ${entry.index}`}`, "", entry.excerpt.trim(), "");
    }
  }
  return lines.join("\n").trim();
}

export function renderWorkBody(form: WorkForm, title: string, raw: unknown): RenderedWork {
  const body = raw as Record<string, unknown>;
  const heading = title.trim() || "未命名作品";

  if (form === "longform" || form === "shortform") {
    const markdown =
      form === "longform" ? String(body.markdown ?? "").trim() : `# ${heading}\n\n${String(body.text ?? "").trim()}`;
    const full = form === "longform" && !/^#\s/m.test(markdown) ? `# ${heading}\n\n${markdown}` : markdown;
    return { markdown: full, text: toPlainText(full), pending: [] };
  }

  if (form === "image_text") {
    const items = (body.items as ImageTextItem[] | undefined) ?? [];
    const lines = [`# ${heading}`, "", "> 图片顺序以清单为准；配文按顺序对应。", ""];
    items.forEach((item, i) => {
      lines.push(`## 第 ${i + 1} 页`);
      if (item.imageRef) lines.push(`- 图片：${item.imageRef}`);
      if (item.caption?.trim()) lines.push("", item.caption.trim());
      lines.push("");
    });
    if (typeof body.copy === "string" && body.copy.trim()) {
      lines.push("## 整组配文", "", body.copy.trim(), "");
    }
    const markdown = lines.join("\n").trim();
    return { markdown, text: toPlainText(markdown), pending: [] };
  }

  if (form === "video") {
    const shots = (body.shots as VideoShot[] | undefined) ?? [];
    const pending: string[] = [];
    const lines = [`# ${heading}`, "", "> 视频制作包：脚本 + 镜头表。成片需另行拍摄与剪辑。", ""];
    lines.push("| # | 画面 | 口播 | 素材 / 待补 |", "|---|---|---|---|");
    shots.forEach((shot, i) => {
      const narration = shot.narration?.trim() ? shot.narration.trim() : "（无口播）";
      const material = [shot.materialRef, shot.todo].filter(Boolean).join("；") || "待补";
      if (!shot.narration?.trim()) pending.push(`第 ${i + 1} 个镜头无口播（已标注）`);
      if (shot.todo) pending.push(`第 ${i + 1} 个镜头待补：${shot.todo}`);
      lines.push(`| ${i + 1} | ${shot.visual} | ${narration} | ${material} |`);
    });
    const markdown = lines.join("\n");
    return { markdown, text: toPlainText(markdown), pending };
  }

  const segments = (body.segments as PodcastSegment[] | undefined) ?? [];
  const lines = [`# ${heading}`, "", "> 播客制作包：分段台本 + 说话人。成音需另行录制。", ""];
  segments.forEach((seg, i) => {
    const speaker = seg.speaker?.trim() || "讲述者";
    lines.push(`## 第 ${i + 1} 段 · ${speaker}`, "", seg.text.trim(), "");
    if (seg.note?.trim()) lines.push(`> 录制备注：${seg.note.trim()}`, "");
  });
  const markdown = lines.join("\n").trim();
  return { markdown, text: toPlainText(markdown), pending: [] };
}

function escapeHtml(text: string) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** 极简 Markdown → HTML，仅用于离线阅读；不执行原始 HTML。 */
export function markdownToHtml(markdown: string) {
  const lines = markdown.split("\n");
  const out: string[] = [];
  let inList = false;
  for (const line of lines) {
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      if (inList) { out.push("</ul>"); inList = false; }
      const level = heading[1]!.length;
      out.push(`<h${level}>${escapeHtml(heading[2] ?? "")}</h${level}>`);
      continue;
    }
    if (/^<(table|thead|tbody|tr|td|th)\b/.test(line) || line.startsWith("|")) {
      // 表格在导出 Markdown 中保留；离线 HTML 用等宽段落呈现，避免自写解析器出错
      continue;
    }
    if (/^[-*]\s+/.test(line)) {
      if (!inList) { out.push("<ul>"); inList = true; }
      out.push(`<li>${escapeHtml(line.replace(/^[-*]\s+/, ""))}</li>`);
      continue;
    }
    if (inList) { out.push("</ul>"); inList = false; }
    if (/^>\s?/.test(line)) {
      out.push(`<blockquote>${escapeHtml(line.replace(/^>\s?/, ""))}</blockquote>`);
      continue;
    }
    if (!line.trim()) { out.push(""); continue; }
    out.push(`<p>${escapeHtml(line)}</p>`);
  }
  if (inList) out.push("</ul>");
  return out.join("\n");
}

/* ------------------------------------------------------------------ *
 * 空间级新创作入口开关（docs/36 §10 切换与回退）
 * ------------------------------------------------------------------ */

function projectsEntryKey(workspaceId: string) {
  return `workspace:${workspaceId}:projectsEntry`;
}

export function isProjectsEntryEnabled(db: Db, workspaceId: string): boolean {
  const row = db.select().from(settings).where(eq(settings.key, projectsEntryKey(workspaceId))).get();
  return row ? row.value !== "0" : true;
}

export function setProjectsEntryEnabled(db: Db, workspaceId: string, enabled: boolean) {
  const workspace = db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).get();
  if (!workspace) throw new ProjectError("not_found", "空间不存在。");
  db.insert(settings)
    .values({ key: projectsEntryKey(workspaceId), value: enabled ? "1" : "0", updatedAt: new Date().toISOString() })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: enabled ? "1" : "0", updatedAt: new Date().toISOString() },
    })
    .run();
  return { workspaceId, enabled };
}

export function assertProjectsEntryEnabled(db: Db, workspaceId: string) {
  if (!isProjectsEntryEnabled(db, workspaceId)) {
    throw new ProjectError(
      "forbidden",
      "当前空间已关闭新创作入口（已回退至旧创作流程）；历史作品与附件仍保全可读，暂停新建项目、作品与插件调度。",
    );
  }
}

/* ------------------------------------------------------------------ *
 * 项目
 * ------------------------------------------------------------------ */

export function createProject(
  db: Db,
  opts: { workspaceId: string; title: string; intent?: string; topicId?: string | null; accountId?: string | null },
) {
  const title = opts.title.trim();
  if (!title) throw new ProjectError("invalid", "项目标题不能为空。");
  const workspace = db.select().from(workspaces).where(eq(workspaces.id, opts.workspaceId)).get();
  if (!workspace) throw new ProjectError("not_found", "空间不存在。");
  assertProjectsEntryEnabled(db, opts.workspaceId);
  if (opts.topicId) {
    const topic = db.select().from(topics).where(eq(topics.id, opts.topicId)).get();
    if (!topic || topic.workspaceId !== opts.workspaceId) throw new ProjectError("not_found", "选题不属于当前空间。");
  }
  const id = newId("proj");
  const sourceAccount = opts.accountId
    ? db.select().from(accounts).where(and(eq(accounts.id, opts.accountId), eq(accounts.workspaceId, opts.workspaceId))).get()
    : null;
  if (opts.accountId && !sourceAccount) throw new ProjectError("not_found", "来源账号不属于当前空间。");
  const sourceLine = sourceAccount ? `来源账号：${sourceAccount.name}（${sourceAccount.id}）` : "";
  const intent = [opts.intent?.trim(), sourceLine].filter(Boolean).join("\n");
  db.insert(contentProjects)
    .values({
      id,
      workspaceId: opts.workspaceId,
      title,
      intent,
      topicId: opts.topicId ?? null,
    })
    .run();
  return getProject(db, id, opts.workspaceId)!;
}

export function listProjects(db: Db, workspaceId: string) {
  const rows = db
    .select()
    .from(contentProjects)
    .where(and(eq(contentProjects.workspaceId, workspaceId), eq(contentProjects.status, "active")))
    .orderBy(desc(contentProjects.updatedAt))
    .all();
  return rows.map((row) => {
    const works = db
      .select({
        id: contentWorks.id,
        form: contentWorks.form,
        title: contentWorks.title,
        status: contentWorks.status,
        latestRevisionNo: contentWorks.latestRevisionNo,
        updatedAt: contentWorks.updatedAt,
      })
      .from(contentWorks)
      .where(eq(contentWorks.projectId, row.id))
      .orderBy(contentWorks.createdAt)
      .all();
    return { ...row, works };
  });
}

export function getProject(db: Db, projectId: string, workspaceId: string) {
  const project = db
    .select()
    .from(contentProjects)
    .where(and(eq(contentProjects.id, projectId), eq(contentProjects.workspaceId, workspaceId)))
    .get();
  if (!project) return null;
  const materials = db
    .select()
    .from(contentProjectMaterials)
    .where(and(eq(contentProjectMaterials.projectId, projectId), isNull(contentProjectMaterials.removedAt)))
    .orderBy(contentProjectMaterials.createdAt)
    .all();
  const works = db
    .select()
    .from(contentWorks)
    .where(eq(contentWorks.projectId, projectId))
    .orderBy(contentWorks.createdAt)
    .all()
    .map((work) => ({
      id: work.id,
      form: work.form,
      title: work.title,
      status: work.status,
      latestRevisionNo: work.latestRevisionNo,
      draftRevision: work.draftRevision,
      updatedAt: work.updatedAt,
    }));
  return { ...project, materials, works };
}

export function updateProject(
  db: Db,
  opts: { projectId: string; workspaceId: string; title?: string; intent?: string; status?: "active" | "archived" },
) {
  assertProjectsEntryEnabled(db, opts.workspaceId);
  const project = getProjectRow(db, opts.projectId, opts.workspaceId);
  const patch: Record<string, unknown> = { updatedAt: sqlNow() };
  if (typeof opts.title === "string") {
    const title = opts.title.trim();
    if (!title) throw new ProjectError("invalid", "项目标题不能为空。");
    patch.title = title;
  }
  if (typeof opts.intent === "string") patch.intent = opts.intent.trim();
  if (opts.status) patch.status = opts.status;
  db.update(contentProjects).set(patch).where(eq(contentProjects.id, project.id)).run();
  return getProject(db, project.id, opts.workspaceId);
}

/**
 * 首期不支持含作品、已定稿版本或运行中任务的项目硬删除（附录 A.2 / A23），
 * 并返回明确的阻断原因引导改用「归档」。
 */
export function deleteProject(db: Db, opts: { projectId: string; workspaceId: string }) {
  const project = getProjectRow(db, opts.projectId, opts.workspaceId);
  const works = db
    .select({ id: contentWorks.id })
    .from(contentWorks)
    .where(eq(contentWorks.projectId, project.id))
    .all();
  const runningRuns = db
    .select({ id: pluginRuns.id })
    .from(pluginRuns)
    .where(and(eq(pluginRuns.projectId, project.id), eq(pluginRuns.status, "running")))
    .all();
  if (runningRuns.length > 0) {
    throw new ProjectError(
      "conflict",
      `该项目还有 ${runningRuns.length} 个运行中的插件任务，不能硬删除；请先取消任务或改用归档。`,
    );
  }
  if (works.length > 0) {
    throw new ProjectError(
      "conflict",
      `该项目包含 ${works.length} 件作品，为保全草稿、定稿版本与导出包引用，不支持硬删除；请使用「归档」。`,
    );
  }
  throw new ProjectError("conflict", "首期不提供项目硬删除，请使用「归档」保留历史追溯。");
}

function sqlNow() {
  return new Date().toISOString().replace("T", " ").slice(0, 19);
}

function getProjectRow(db: Db, projectId: string, workspaceId: string) {
  const project = db
    .select()
    .from(contentProjects)
    .where(and(eq(contentProjects.id, projectId), eq(contentProjects.workspaceId, workspaceId)))
    .get();
  if (!project) throw new ProjectError("not_found", "项目不存在或不属于当前空间。");
  return project;
}

/* ------------------------------------------------------------------ *
 * 选材
 * ------------------------------------------------------------------ */

export const MATERIAL_SOURCE_TYPES = ["note", "reference", "asset"] as const;
export type MaterialSourceType = (typeof MATERIAL_SOURCE_TYPES)[number];

export function addProjectMaterial(
  db: Db,
  opts: {
    projectId: string;
    workspaceId: string;
    sourceType: MaterialSourceType;
    sourceId?: string | null;
    title: string;
    excerpt?: string;
    sourceUrl?: string | null;
    provenance?: unknown;
  },
) {
  assertProjectsEntryEnabled(db, opts.workspaceId);
  const project = getProjectRow(db, opts.projectId, opts.workspaceId);
  if (!(MATERIAL_SOURCE_TYPES as readonly string[]).includes(opts.sourceType)) {
    throw new ProjectError("invalid", "不支持的素材来源类型。");
  }
  const title = opts.title.trim();
  if (!title) throw new ProjectError("invalid", "素材标题不能为空。");
  const sourceId = opts.sourceId ?? null;
  // 去重键：有显式来源 id 时按 id；手写摘录没有 id，按类型 + 标题判断。
  // SQLite 的唯一索引不约束 NULL，所以这里用逻辑去重，避免把两条不同摘录当成同一条。
  const existing = db
    .select()
    .from(contentProjectMaterials)
    .where(
      and(
        eq(contentProjectMaterials.projectId, project.id),
        eq(contentProjectMaterials.sourceType, opts.sourceType),
        sourceId
          ? eq(contentProjectMaterials.sourceId, sourceId)
          : and(isNull(contentProjectMaterials.sourceId), eq(contentProjectMaterials.title, title)),
      ),
    )
    .get();
  if (existing) {
    if (existing.removedAt) {
      db.update(contentProjectMaterials)
        .set({ removedAt: null, updatedAt: sqlNow() })
        .where(eq(contentProjectMaterials.id, existing.id))
        .run();
      return { ...existing, removedAt: null };
    }
    throw new ProjectError("conflict", "这条素材已经加入本项目。");
  }
  const id = newId("pmat");
  db.insert(contentProjectMaterials)
    .values({
      id,
      projectId: project.id,
      workspaceId: opts.workspaceId,
      sourceType: opts.sourceType,
      sourceId,
      title,
      excerpt: opts.excerpt?.trim() ?? "",
      sourceUrl: opts.sourceUrl ?? null,
      provenance: JSON.stringify(opts.provenance ?? {}),
    })
    .run();
  return db.select().from(contentProjectMaterials).where(eq(contentProjectMaterials.id, id)).get()!;
}

export function removeProjectMaterial(db: Db, opts: { projectId: string; materialId: string; workspaceId: string }) {
  assertProjectsEntryEnabled(db, opts.workspaceId);
  const project = getProjectRow(db, opts.projectId, opts.workspaceId);
  const row = db
    .select()
    .from(contentProjectMaterials)
    .where(and(eq(contentProjectMaterials.id, opts.materialId), eq(contentProjectMaterials.projectId, project.id)))
    .get();
  if (!row) throw new ProjectError("not_found", "选材不存在。");
  db.update(contentProjectMaterials)
    .set({ removedAt: sqlNow(), updatedAt: sqlNow() })
    .where(eq(contentProjectMaterials.id, row.id))
    .run();
  return { ok: true };
}

function activeMaterialIds(db: Db, projectId: string) {
  return db
    .select({ id: contentProjectMaterials.id })
    .from(contentProjectMaterials)
    .where(and(eq(contentProjectMaterials.projectId, projectId), isNull(contentProjectMaterials.removedAt)))
    .all()
    .map((r) => r.id);
}

/* ------------------------------------------------------------------ *
 * 作品与草稿
 * ------------------------------------------------------------------ */

export function createWork(
  db: Db,
  opts: { projectId: string; workspaceId: string; form: WorkForm; title?: string },
) {
  assertProjectsEntryEnabled(db, opts.workspaceId);
  const project = getProjectRow(db, opts.projectId, opts.workspaceId);
  if (!isWorkForm(opts.form)) throw new ProjectError("invalid", "不支持的作品形式。");
  const id = newId("cwork");
  db.insert(contentWorks)
    .values({
      id,
      projectId: project.id,
      workspaceId: opts.workspaceId,
      form: opts.form,
      title: opts.title?.trim() ?? "",
      draftBody: JSON.stringify(emptyWorkBody(opts.form)),
    })
    .run();
  return getWork(db, id, opts.workspaceId)!;
}

export function getWorkRow(db: Db, workId: string, workspaceId: string) {
  const work = db
    .select()
    .from(contentWorks)
    .where(and(eq(contentWorks.id, workId), eq(contentWorks.workspaceId, workspaceId)))
    .get();
  if (!work) throw new ProjectError("not_found", "作品不存在或不属于当前空间。");
  return work;
}

export function getWork(db: Db, workId: string, workspaceId: string) {
  const work = getWorkRow(db, workId, workspaceId);
  const project = db.select().from(contentProjects).where(eq(contentProjects.id, work.projectId)).get();
  const revisions = db
    .select()
    .from(contentWorkRevisions)
    .where(eq(contentWorkRevisions.workId, work.id))
    .orderBy(desc(contentWorkRevisions.revisionNo))
    .all()
    .map((r) => ({
      id: r.id,
      revisionNo: r.revisionNo,
      title: r.title,
      contentHash: r.contentHash,
      createdAt: r.createdAt,
    }));
  const packages = db
    .select()
    .from(contentWorkPackages)
    .where(eq(contentWorkPackages.workId, work.id))
    .orderBy(desc(contentWorkPackages.createdAt))
    .all()
    .map((p) => ({
      id: p.id,
      revisionId: p.revisionId,
      purpose: p.purpose,
      status: p.status,
      fileName: p.fileName,
      createdAt: p.createdAt,
    }));
  return {
    ...work,
    draftBody: parseJson<Record<string, unknown>>(work.draftBody, {}),
    project: project ? { id: project.id, title: project.title } : null,
    revisions,
    packages,
  };
}

/** 保存草稿：expectedRevision 不匹配返回 409，不覆盖他人修改。 */
export function saveWorkDraft(
  db: Db,
  opts: { workId: string; workspaceId: string; title: string; body: unknown; expectedRevision: number },
) {
  assertProjectsEntryEnabled(db, opts.workspaceId);
  const work = getWorkRow(db, opts.workId, opts.workspaceId);
  const form = work.form as WorkForm;
  if (!isWorkForm(form)) throw new ProjectError("invalid", "作品形式无效。");
  const invalid = validateWorkBody(form, opts.body);
  // 草稿允许暂不完整（比如刚新建），但结构必须合法；必填项在定稿时再查
  if (invalid && !/正文不能为空|至少需要/.test(invalid)) {
    throw new ProjectError("invalid", invalid);
  }
  const nextRevision = opts.expectedRevision + 1;
  const result = db
    .update(contentWorks)
    .set({
      title: opts.title.trim(),
      draftBody: JSON.stringify(opts.body),
      draftRevision: nextRevision,
      status: "draft",
      updatedAt: sqlNow(),
    })
    .where(and(eq(contentWorks.id, work.id), eq(contentWorks.draftRevision, opts.expectedRevision)))
    .run();
  if (!result.changes) {
    throw new ProjectError("conflict", `草稿已被其他窗口修改（当前修订 ${work.draftRevision}），请刷新后比较。`);
  }
  return getWork(db, work.id, opts.workspaceId);
}

/** 定稿：对当前草稿做完整性检查，写入不可变版本。 */
export function finalizeWork(db: Db, opts: { workId: string; workspaceId: string; expectedRevision: number }) {
  assertProjectsEntryEnabled(db, opts.workspaceId);
  return db.transaction((tx) => {
    const work = tx
      .select()
      .from(contentWorks)
      .where(and(eq(contentWorks.id, opts.workId), eq(contentWorks.workspaceId, opts.workspaceId)))
      .get();
    if (!work) throw new ProjectError("not_found", "作品不存在或不属于当前空间。");
    if (work.draftRevision !== opts.expectedRevision) {
      throw new ProjectError("conflict", `草稿已更新到修订 ${work.draftRevision}，请先刷新再定稿。`);
    }
    const form = work.form as WorkForm;
    if (!isWorkForm(form)) throw new ProjectError("invalid", "作品形式无效。");
    const body = parseJson<unknown>(work.draftBody, {});
    const invalid = validateWorkBody(form, body);
    if (invalid) throw new ProjectError("invalid", invalid);
    const revisionNo = work.latestRevisionNo + 1;
    const bodyText = JSON.stringify(body);
    const revisionId = newId("wrev");
    tx.insert(contentWorkRevisions)
      .values({
        id: revisionId,
        workId: work.id,
        revisionNo,
        title: work.title,
        body: bodyText,
        schemaVersion: work.schemaVersion,
        contentHash: sha256(bodyText),
        materialIds: JSON.stringify(activeMaterialIds(tx as unknown as Db, work.projectId)),
      })
      .run();
    tx.update(contentWorks)
      .set({ latestRevisionNo: revisionNo, status: "finalized", updatedAt: sqlNow() })
      .where(eq(contentWorks.id, work.id))
      .run();
    return { revisionId, revisionNo };
  });
}

export function getRevision(db: Db, revisionId: string, workId: string) {
  return db
    .select()
    .from(contentWorkRevisions)
    .where(and(eq(contentWorkRevisions.id, revisionId), eq(contentWorkRevisions.workId, workId)))
    .get();
}

/** 对作品当前草稿或传入正文运行全库禁词/导流话术自检（不写入数据库）。 */
export function checkWorkCompliance(
  db: Db,
  opts: {
    workId: string;
    workspaceId: string;
    title?: string;
    body?: unknown;
    platform?: string;
  },
): TextComplianceResult {
  const work = getWorkRow(db, opts.workId, opts.workspaceId);
  const form = work.form as WorkForm;
  if (!isWorkForm(form)) throw new ProjectError("invalid", "作品形式无效。");
  const title = typeof opts.title === "string" ? opts.title : work.title;
  const body = opts.body !== undefined ? opts.body : parseJson<unknown>(work.draftBody, {});
  const rendered = renderWorkBody(form, title, body);
  return checkTextCompliance({
    title,
    body: rendered.text,
    platform: opts.platform ?? "general",
  });
}

/* ------------------------------------------------------------------ *
 * 五种形式 JSON 导入（附录 C / A22）
 * ------------------------------------------------------------------ */

const SAFE_ASSET_REF = /^asset:[a-f0-9]{64}\.(?:png|jpg|webp)$/;

/** 严格校验并规范化五种结构的导入 JSON；失败不修改原草稿。 */
export function normalizeImportedWorkBody(form: WorkForm, raw: unknown): { body: WorkBody; importedTitle?: string } {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new ProjectError("invalid", "JSON 格式不正确，无法解析。");
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ProjectError("invalid", "导入数据必须是 JSON 对象。");
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schemaVersion === undefined || obj.schemaVersion === null) {
    throw new ProjectError("invalid", "缺少 schemaVersion（当前只支持版本 1）。");
  }
  if (obj.schemaVersion !== WORK_SCHEMA_VERSION) {
    throw new ProjectError("invalid", `不支持的 schemaVersion：${String(obj.schemaVersion)}（当前只支持 1）。`);
  }
  if (obj.form !== undefined && obj.form !== form) {
    throw new ProjectError("invalid", `导入 JSON 形式（${String(obj.form)}）与当前作品形式（${form}）不一致。`);
  }
  if (obj.title !== undefined && typeof obj.title !== "string") {
    throw new ProjectError("invalid", "导入 JSON 的 title 必须是字符串。");
  }
  const importedTitle = typeof obj.title === "string" && obj.title.trim() ? obj.title.trim() : undefined;

  switch (form) {
    case "shortform": {
      if (typeof obj.text !== "string" || !obj.text.trim()) {
        throw new ProjectError("invalid", "短文 JSON 需要非空的 text 字符串字段。");
      }
      return { body: { schemaVersion: WORK_SCHEMA_VERSION, text: obj.text }, importedTitle };
    }
    case "longform": {
      if (typeof obj.markdown !== "string" || !obj.markdown.trim()) {
        throw new ProjectError("invalid", "长文 JSON 需要非空的 markdown 字符串字段。");
      }
      return { body: { schemaVersion: WORK_SCHEMA_VERSION, markdown: obj.markdown }, importedTitle };
    }
    case "image_text": {
      if (!Array.isArray(obj.items) || obj.items.length === 0) {
        throw new ProjectError("invalid", "图文 JSON 需要非空的 items 数组。");
      }
      if (obj.copy !== undefined && typeof obj.copy !== "string") {
        throw new ProjectError("invalid", "图文 JSON 的 copy 必须是字符串。");
      }
      const items: ImageTextItem[] = obj.items.map((item, idx) => {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          throw new ProjectError("invalid", `图文第 ${idx + 1} 项格式不正确。`);
        }
        const entry = item as Record<string, unknown>;
        if (entry.id !== undefined && typeof entry.id !== "string") {
          throw new ProjectError("invalid", `图文第 ${idx + 1} 项的 id 必须是字符串。`);
        }
        if (entry.caption !== undefined && typeof entry.caption !== "string") {
          throw new ProjectError("invalid", `图文第 ${idx + 1} 项的 caption 必须是字符串。`);
        }
        if (entry.imageRef !== undefined && typeof entry.imageRef !== "string") {
          throw new ProjectError("invalid", `图文第 ${idx + 1} 项的 imageRef 必须是字符串。`);
        }
        const ref = typeof entry.imageRef === "string" ? entry.imageRef.trim() : "";
        if (ref && !SAFE_ASSET_REF.test(ref)) {
          throw new ProjectError("invalid", `图文第 ${idx + 1} 项包含非法 imageRef（禁止任意本地路径）。`);
        }
        return {
          id: typeof entry.id === "string" && entry.id.trim() ? entry.id.trim() : `import-${idx + 1}`,
          imageRef: ref,
          caption: typeof entry.caption === "string" ? entry.caption : "",
        };
      });
      if (!items.some((it) => it.caption.trim() || it.imageRef)) {
        throw new ProjectError("invalid", "图文至少需要一项配文或有效的项目图片引用。");
      }
      return {
        body: { schemaVersion: WORK_SCHEMA_VERSION, items, copy: typeof obj.copy === "string" ? obj.copy : "" },
        importedTitle,
      };
    }
    case "video": {
      if (!Array.isArray(obj.shots) || obj.shots.length === 0) {
        throw new ProjectError("invalid", "视频 JSON 需要非空的 shots 数组。");
      }
      const shots: VideoShot[] = obj.shots.map((shot, idx) => {
        if (!shot || typeof shot !== "object" || Array.isArray(shot)) {
          throw new ProjectError("invalid", `第 ${idx + 1} 个镜头格式不正确。`);
        }
        const entry = shot as Record<string, unknown>;
        if (typeof entry.visual !== "string" || !entry.visual.trim()) {
          throw new ProjectError("invalid", `第 ${idx + 1} 个镜头缺少非空 visual 画面说明。`);
        }
        if (entry.narration !== undefined && typeof entry.narration !== "string") {
          throw new ProjectError("invalid", `第 ${idx + 1} 个镜头的 narration 必须是字符串（无口播可留空或写“无口播”）。`);
        }
        if (entry.materialRef !== undefined && typeof entry.materialRef !== "string") {
          throw new ProjectError("invalid", `第 ${idx + 1} 个镜头的 materialRef 必须是字符串。`);
        }
        if (entry.todo !== undefined && typeof entry.todo !== "string") {
          throw new ProjectError("invalid", `第 ${idx + 1} 个镜头的 todo 必须是字符串。`);
        }
        return {
          index: idx,
          visual: entry.visual.trim(),
          narration: typeof entry.narration === "string" ? entry.narration : "",
          materialRef: typeof entry.materialRef === "string" ? entry.materialRef.trim() : "",
          todo: typeof entry.todo === "string" ? entry.todo.trim() : "",
        };
      });
      return { body: { schemaVersion: WORK_SCHEMA_VERSION, shots }, importedTitle };
    }
    case "podcast": {
      if (!Array.isArray(obj.segments) || obj.segments.length === 0) {
        throw new ProjectError("invalid", "播客 JSON 需要非空的 segments 数组。");
      }
      const segments: PodcastSegment[] = obj.segments.map((seg, idx) => {
        if (!seg || typeof seg !== "object" || Array.isArray(seg)) {
          throw new ProjectError("invalid", `第 ${idx + 1} 段格式不正确。`);
        }
        const entry = seg as Record<string, unknown>;
        if (typeof entry.text !== "string" || !entry.text.trim()) {
          throw new ProjectError("invalid", `第 ${idx + 1} 段缺少非空 text 台本文本。`);
        }
        if (entry.speaker !== undefined && typeof entry.speaker !== "string") {
          throw new ProjectError("invalid", `第 ${idx + 1} 段的 speaker 必须是字符串。`);
        }
        if (entry.note !== undefined && typeof entry.note !== "string") {
          throw new ProjectError("invalid", `第 ${idx + 1} 段的 note 必须是字符串。`);
        }
        const speaker = typeof entry.speaker === "string" && entry.speaker.trim() ? entry.speaker.trim() : "讲述者";
        return {
          index: idx,
          speaker,
          text: entry.text,
          note: typeof entry.note === "string" ? entry.note.trim() : "",
        };
      });
      return { body: { schemaVersion: WORK_SCHEMA_VERSION, segments }, importedTitle };
    }
  }
}

export function importWorkJson(
  db: Db,
  opts: {
    workId: string;
    workspaceId: string;
    rawJson: unknown;
    expectedRevision: number;
    title?: string;
  },
) {
  assertProjectsEntryEnabled(db, opts.workspaceId);
  const work = getWorkRow(db, opts.workId, opts.workspaceId);
  const form = work.form as WorkForm;
  if (!isWorkForm(form)) throw new ProjectError("invalid", "作品形式无效。");
  const { body, importedTitle } = normalizeImportedWorkBody(form, opts.rawJson);
  const invalid = validateWorkBody(form, body);
  if (invalid) throw new ProjectError("invalid", invalid);
  return saveWorkDraft(db, {
    workId: work.id,
    workspaceId: opts.workspaceId,
    title: opts.title?.trim() || importedTitle || work.title,
    body,
    expectedRevision: opts.expectedRevision,
  });
}

/* ------------------------------------------------------------------ *
 * 导出包
 * ------------------------------------------------------------------ */

export interface ExportResult {
  packageId: string;
  fileName: string;
  filePath: string;
  status: "success" | "failed";
  reused: boolean;
  /** 交付前需人工补齐或核对的事项（缺图、无口播、素材已移除等） */
  pending?: string[];
  /**
   * 本包引用的素材中，当前已不可用的项。
   * 复用旧包时旧 manifest 不会更新，需要单独告知作者。
   */
  staleMaterials?: string[];
  error?: string;
}

function createZip(sourceDir: string, targetZip: string) {
  return new Promise<void>((resolve, reject) => {
    const output = fs.createWriteStream(targetZip);
    const archive = new ZipArchive({ zlib: { level: 9 } });
    output.on("close", () => resolve());
    output.on("error", reject);
    archive.on("error", reject);
    archive.pipe(output);
    archive.directory(sourceDir, false);
    archive.finalize();
  });
}

/**
 * 导出：只接受已定稿版本。相同版本 + 用途已有成功包时直接复用，不重复构建。
 * 构建失败不登记成功，也不覆盖旧包。
 */
export async function exportWorkPackage(
  db: Db,
  opts: {
    workId: string;
    workspaceId: string;
    revisionId: string;
    purpose?: "general" | "production";
    dataDir: string;
  },
): Promise<ExportResult> {
  const work = getWorkRow(db, opts.workId, opts.workspaceId);
  const revision = getRevision(db, opts.revisionId, work.id);
  if (!revision) throw new ProjectError("not_found", "版本不存在或不属于当前作品。");
  const form = work.form as WorkForm;
  const purpose = opts.purpose ?? ((form === "video" || form === "podcast") ? "production" : "general");

  const existing = db
    .select()
    .from(contentWorkPackages)
    .where(
      and(
        eq(contentWorkPackages.workId, work.id),
        eq(contentWorkPackages.revisionId, revision.id),
        eq(contentWorkPackages.purpose, purpose),
        eq(contentWorkPackages.status, "success"),
      ),
    )
    .get();

  // 从已登记或历史包的 manifest 补回硬删素材的原标题，避免只显示难读的内部 ID
  const fallbackTitles = new Map<string, string>();
  const priorManifests = db
    .select({ manifest: contentWorkPackages.manifest })
    .from(contentWorkPackages)
    .where(and(eq(contentWorkPackages.workId, work.id), eq(contentWorkPackages.revisionId, revision.id)))
    .all();
  for (const row of priorManifests) {
    const parsed = parseJson<{ materials?: Array<{ id?: unknown; title?: unknown }> }>(row.manifest, {});
    for (const m of parsed.materials ?? []) {
      if (typeof m.id === "string" && typeof m.title === "string" && m.title) {
        fallbackTitles.set(m.id, m.title);
      }
    }
  }

  // 当前素材状态与包内快照无关：即使复用旧包，也要告知作者哪些素材已经不能用了
  const currentMaterials = resolvePackageMaterials(
    db,
    work.projectId,
    parseJson<string[]>(revision.materialIds, []),
    fallbackTitles,
  );
  const staleMaterials = currentMaterials
    .filter((m) => m.status !== "ok")
    .map((m) => `素材清单第 ${m.index} 项${m.status === "removed" ? "已移除" : "缺失"}：${m.title || m.id}`);

  if (existing?.filePath && fs.existsSync(existing.filePath)) {
    // 复用既有包时，pending 从包内 manifest 读回，保证提示与首次导出一致
    let reusedPending: string[] | undefined;
    try {
      const manifestPath = path.join(path.dirname(existing.filePath), "files", "manifest.json");
      if (fs.existsSync(manifestPath)) {
        const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as { pending?: unknown };
        if (Array.isArray(parsed.pending)) {
          reusedPending = parsed.pending.filter((p): p is string => typeof p === "string");
        }
      }
    } catch {
      reusedPending = undefined;
    }
    return {
      packageId: existing.id,
      fileName: existing.fileName,
      filePath: existing.filePath,
      status: "success",
      reused: true,
      pending: reusedPending,
      staleMaterials,
    };
  }

  const packageId = newId("wpkg");
  const workExportRoot = path.join(opts.dataDir, "project-exports", work.id);
  const tmpDir = path.join(workExportRoot, `.tmp-${packageId}`);
  const dir = path.join(workExportRoot, packageId);
  /** 内容文件放子目录，zip 落在上一级，避免把 zip 自身打进包里 */
  const tmpFilesDir = path.join(tmpDir, "files");
  const fileName = `${WORK_FORM_LABELS[form] ?? form}-v${revision.revisionNo}-${purpose === "production" ? "制作包" : "作品包"}.zip`;
  const tmpZipPath = path.join(tmpDir, fileName);
  const filePath = path.join(dir, fileName);

  try {
    fs.mkdirSync(tmpFilesDir, { recursive: true });
    const body = parseJson<unknown>(revision.body, {}) as Record<string, unknown>;
    const files: Array<{ path: string; sha256: string }> = [];

    const write = (name: string, content: string) => {
      const target = path.join(tmpFilesDir, name);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, "utf8");
      files.push({ path: name, sha256: sha256(content) });
    };

    /** 图文：把 imageRef 指向的项目图片复制进包，并把正文里的引用改写成包内相对路径。 */
    const missingImages: string[] = [];
    if (form === "image_text" && Array.isArray(body.items)) {
      const sourceDir = path.join(opts.dataDir, "project-assets", work.projectId);
      const items = body.items as ImageTextItem[];
      body.items = items.map((item, i) => {
        if (!item || typeof item !== "object") return item;
        const ref = typeof item.imageRef === "string" ? item.imageRef.trim() : "";
        const matched = /^asset:([a-f0-9]{64}\.(?:png|jpg|webp))$/.exec(ref);
        if (!matched) return item;
        const imageFile = matched[1]!;
        const source = path.join(sourceDir, imageFile);
        if (!fs.existsSync(source)) {
          missingImages.push(`第 ${i + 1} 页图片缺失（${ref}）`);
          return { ...item, imageRef: "" };
        }
        const target = `images/${String(i + 1).padStart(2, "0")}-${imageFile}`;
        if (!files.some((f) => f.path === target)) {
          fs.mkdirSync(path.join(tmpFilesDir, "images"), { recursive: true });
          fs.copyFileSync(source, path.join(tmpFilesDir, target));
          files.push({ path: target, sha256: sha256(fs.readFileSync(source).toString("base64")) });
        }
        return { ...item, imageRef: target };
      });
    }

    const rendered = renderWorkBody(form, revision.title, body);
    if (missingImages.length > 0) rendered.pending.push(...missingImages);

    /**
     * 素材清单：定稿后作者仍可移除项目选材，此时制作包里的引用会指向已不可用的条目。
     * 制作包是交给拍摄 / 录音人员用的，必须把不能用的一项写进 pending 和包内清单。
     */
    const materialIds = parseJson<string[]>(revision.materialIds, []);
    const materials = resolvePackageMaterials(db, work.projectId, materialIds, fallbackTitles);
    for (const entry of materials) {
      if (entry.status === "ok") continue;
      const label = entry.status === "removed" ? "已移除" : "缺失";
      rendered.pending.push(`素材清单第 ${entry.index} 项${label}：${entry.title || entry.id}`);
    }
    if (materials.length > 0) write("materials.md", renderMaterialsMarkdown(materials));

    write("body.md", rendered.markdown);
    write("body.txt", rendered.text);
    write("index.html", `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(revision.title || "未命名作品")}</title>
<style>body{font-family:system-ui,-apple-system,"PingFang SC",sans-serif;max-width:760px;margin:40px auto;padding:0 20px;line-height:1.75;color:#1f2937}blockquote{border-left:3px solid #c7d2fe;margin:16px 0;padding:4px 16px;color:#4b5563}</style>
</head><body>${markdownToHtml(rendered.markdown)}</body></html>`);

    const manifest = {
      purpose,
      formatVersion: 1,
      workId: work.id,
      form,
      formLabel: WORK_FORM_LABELS[form],
      title: revision.title,
      revisionId: revision.id,
      revisionNo: revision.revisionNo,
      frozenAt: revision.createdAt,
      materialRefs: parseJson<string[]>(revision.materialIds, []),
      /** 结构化素材清单：status=ok/removed/missing，便于交付方核对 */
      materials: materials.map((m) => ({
        index: m.index,
        id: m.id,
        title: m.title,
        status: m.status,
      })),
      files,
      pending: rendered.pending,
      note: purpose === "production" ? "制作包只含脚本与素材清单，不含成片或成音。" : "通用作品包，不含平台适配信息。",
    };
    write("manifest.json", JSON.stringify(manifest, null, 2));

    await createZip(tmpFilesDir, tmpZipPath);
    const zipHash = sha256(fs.readFileSync(tmpZipPath).toString("base64"));
    // 原子发布目录，再登记数据库；若两者之间崩溃，重启时由 reconcileWorkPackages 对账处理
    fs.renameSync(tmpDir, dir);
    if (!fs.existsSync(filePath)) {
      throw new Error("导出文件发布校验失败：目标 ZIP 不存在");
    }
    db.insert(contentWorkPackages)
      .values({
        id: packageId,
        workId: work.id,
        revisionId: revision.id,
        purpose,
        status: "success",
        fileName,
        filePath,
        fileHash: zipHash,
        manifest: JSON.stringify(manifest),
      })
      .run();
    return {
      packageId,
      fileName,
      filePath,
      status: "success",
      reused: false,
      pending: rendered.pending,
      staleMaterials,
    };
  } catch (err) {
    // 失败不登记成功包；保留已写入的临时/发布目录便于排查与对账
    const message = err instanceof Error ? err.message : String(err);
    throw new ProjectError("invalid", `导出失败：${message}`);
  }
}

/**
 * 服务启动时对导出包进行对账（A19）：
 * - 滞留的 pending 记录转为 failed（缺文件/未完成不能算成功）；
 * - 清理崩溃遗留的 .tmp-* 临时构建目录；
 * - 对已发布但未登记成功的孤立 wpkg_* 目录，按 manifest 补记 failed 审计记录且不覆盖既有成功包。
 */
export function reconcileWorkPackages(db: Db, dataDir: string) {
  let reconciledPending = 0;
  let cleanedTempDirs = 0;
  let reconciledOrphans = 0;

  const pendingRows = db
    .select()
    .from(contentWorkPackages)
    .where(eq(contentWorkPackages.status, "pending"))
    .all();
  for (const row of pendingRows) {
    db.update(contentWorkPackages)
      .set({ status: "failed", filePath: null })
      .where(eq(contentWorkPackages.id, row.id))
      .run();
    reconciledPending += 1;
  }

  const exportsRoot = path.join(dataDir, "project-exports");
  if (!fs.existsSync(exportsRoot)) {
    return { reconciledPending, cleanedTempDirs, reconciledOrphans };
  }

  for (const workEntry of fs.readdirSync(exportsRoot, { withFileTypes: true })) {
    if (!workEntry.isDirectory()) continue;
    const workId = workEntry.name;
    const workDir = path.join(exportsRoot, workId);
    for (const pkgEntry of fs.readdirSync(workDir, { withFileTypes: true })) {
      if (!pkgEntry.isDirectory()) continue;
      const pkgDir = path.join(workDir, pkgEntry.name);
      if (pkgEntry.name.startsWith(".tmp-")) {
        fs.rmSync(pkgDir, { recursive: true, force: true });
        cleanedTempDirs += 1;
        continue;
      }
      if (!pkgEntry.name.startsWith("wpkg_")) continue;
      const existing = db
        .select({ id: contentWorkPackages.id, status: contentWorkPackages.status })
        .from(contentWorkPackages)
        .where(eq(contentWorkPackages.id, pkgEntry.name))
        .get();
      if (existing) continue;

      const manifestPath = path.join(pkgDir, "files", "manifest.json");
      const manifestRaw = fs.existsSync(manifestPath) ? fs.readFileSync(manifestPath, "utf8") : "{}";
      const manifest = parseJson<{ revisionId?: string; purpose?: string }>(manifestRaw, {});
      const workRow = db.select({ id: contentWorks.id }).from(contentWorks).where(eq(contentWorks.id, workId)).get();
      const revRow = manifest.revisionId
        ? db
            .select({ id: contentWorkRevisions.id })
            .from(contentWorkRevisions)
            .where(and(eq(contentWorkRevisions.id, manifest.revisionId), eq(contentWorkRevisions.workId, workId)))
            .get()
        : undefined;
      if (workRow && revRow) {
        const zipEntry = fs.readdirSync(pkgDir).find((f) => f.endsWith(".zip"));
        db.insert(contentWorkPackages)
          .values({
            id: pkgEntry.name,
            workId: workRow.id,
            revisionId: revRow.id,
            purpose: manifest.purpose === "production" ? "production" : "general",
            status: "failed",
            fileName: zipEntry ?? `${pkgEntry.name}-未完成导出.zip`,
            filePath: null,
            fileHash: null,
            manifest: manifestRaw,
          })
          .run();
      }
      reconciledOrphans += 1;
    }
  }

  return { reconciledPending, cleanedTempDirs, reconciledOrphans };
}

export function getPackageRow(db: Db, packageId: string, workId: string) {
  const row = db
    .select()
    .from(contentWorkPackages)
    .where(and(eq(contentWorkPackages.id, packageId), eq(contentWorkPackages.workId, workId)))
    .get();
  if (!row) throw new ProjectError("not_found", "交付包不存在。");
  return row;
}

/** 项目图片的文件名白名单（与上传接口一致） */
const PROJECT_ASSET_FILE_RE = /^[a-f0-9]{64}\.(?:png|jpg|webp)$/;

/** 从作品正文（草稿或冻结版本）里收集引用到的图片文件名。 */
function collectAssetFilesFromBody(raw: unknown): string[] {
  const out: string[] = [];
  if (!raw || typeof raw !== "object") return out;
  const items = (raw as { items?: unknown }).items;
  if (!Array.isArray(items)) return out;
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const ref = (item as { imageRef?: unknown }).imageRef;
    if (typeof ref !== "string") continue;
    const matched = /^asset:([a-f0-9]{64}\.(?:png|jpg|webp))$/.exec(ref.trim());
    if (matched?.[1]) out.push(matched[1]);
  }
  return out;
}

export type OrphanAssetEntry = {
  projectId: string;
  fileName: string;
  bytes: number;
  /** 引用来源说明，便于人工复核后才删除 */
  referencedBy: string[];
};

export type OrphanAssetReport = {
  /** 扫描到的项目图片总数 */
  totalFiles: number;
  /** 仍被引用（草稿 / 冻结版本 / 插件候选）的文件数 */
  referencedFiles: number;
  /** 无人引用的文件 */
  orphans: OrphanAssetEntry[];
  /** 引用了但磁盘上已缺失的文件 */
  missing: Array<{ projectId: string; fileName: string; referencedBy: string[] }>;
};

/**
 * 只读盘点项目图片的孤儿情况（不删除任何文件）。
 *
 * 图片按 sha256 命名，存在 dataDir/project-assets/{projectId}/ 下。
 * 删除作品条目、换选材、覆盖草稿都会留下不再被引用的文件，长期会持续占用磁盘。
 * 但直接按「当前草稿」判断会误删仍被冻结版本或插件候选引用的图片——
 * 旧版本必须仍能打开旧包，所以引用来源要同时看草稿、冻结版本与插件候选。
 */
export function inspectProjectAssetOrphans(
  db: Db,
  opts: { dataDir: string; workspaceId?: string },
): OrphanAssetReport {
  const projects = opts.workspaceId
    ? db
        .select()
        .from(contentProjects)
        .where(eq(contentProjects.workspaceId, opts.workspaceId))
        .all()
    : db.select().from(contentProjects).all();

  const report: OrphanAssetReport = {
    totalFiles: 0,
    referencedFiles: 0,
    orphans: [],
    missing: [],
  };

  for (const project of projects) {
    const dir = path.join(opts.dataDir, "project-assets", project.id);
    const files = fs.existsSync(dir)
      ? fs.readdirSync(dir).filter((f) => PROJECT_ASSET_FILE_RE.test(f))
      : [];
    if (files.length === 0) continue;

    const works = db
      .select()
      .from(contentWorks)
      .where(eq(contentWorks.projectId, project.id))
      .all();
    const revisions = db
      .select()
      .from(contentWorkRevisions)
      .all()
      .filter((r) => works.some((w) => w.id === r.workId));

    // 引用来源：草稿、冻结版本、插件候选
    const refs = new Map<string, Set<string>>();
    const addRef = (file: string, source: string) => {
      const set = refs.get(file) ?? new Set<string>();
      set.add(source);
      refs.set(file, set);
    };
    for (const work of works) {
      for (const f of collectAssetFilesFromBody(safeParseJson(work.draftBody))) {
        addRef(f, `草稿 ${work.id}`);
      }
      for (const rev of revisions.filter((r) => r.workId === work.id)) {
        for (const f of collectAssetFilesFromBody(safeParseJson(rev.body))) {
          addRef(f, `版本 ${work.id} v${rev.revisionNo}`);
        }
      }
    }
    // 插件候选：候选文件在插件运行目录下，不会引用项目图片，
    // 但插件任务可能登记了项目资产引用，因此一并核对，避免误删。
    const runs = db
      .select()
      .from(pluginRuns)
      .where(eq(pluginRuns.projectId, project.id))
      .all();
    for (const run of runs) {
      const payload = safeParseJson(run.authorizedMaterials ?? "[]");
      const text = JSON.stringify(payload);
      for (const f of files) {
        if (text.includes(f)) addRef(f, `插件运行 ${run.id}`);
      }
    }

    for (const file of files) {
      report.totalFiles += 1;
      const sourceList = [...(refs.get(file) ?? [])];
      if (sourceList.length > 0) {
        report.referencedFiles += 1;
      } else {
        const full = path.join(dir, file);
        let bytes = 0;
        try {
          bytes = fs.statSync(full).size;
        } catch {
          bytes = 0;
        }
        report.orphans.push({ projectId: project.id, fileName: file, bytes, referencedBy: [] });
      }
    }
    // 引用了但磁盘缺失：属于数据不一致，单独报出
    for (const [file, sources] of refs) {
      if (!files.includes(file)) {
        report.missing.push({
          projectId: project.id,
          fileName: file,
          referencedBy: [...sources],
        });
      }
    }
  }

  return report;
}

/**
 * 删除确认无引用的项目图片（孤儿清理）。
 *
 * 约束：只删「盘点结果里没有任何引用来源」的文件，且默认要求文件超过保留期，
 * 避免刚上传还没保存草稿的图片被误删。删除后返回实际删除清单，便于核对。
 */
export function pruneProjectAssetOrphans(
  db: Db,
  opts: { dataDir: string; workspaceId?: string; olderThanMs?: number },
): { deleted: OrphanAssetEntry[]; skipped: OrphanAssetEntry[]; report: OrphanAssetReport } {
  const report = inspectProjectAssetOrphans(db, opts);
  const olderThanMs = opts.olderThanMs ?? 60 * 60 * 1000;
  const now = Date.now();
  const deleted: OrphanAssetEntry[] = [];
  const skipped: OrphanAssetEntry[] = [];

  for (const orphan of report.orphans) {
    const full = path.join(opts.dataDir, "project-assets", orphan.projectId, orphan.fileName);
    let mtimeMs = 0;
    try {
      mtimeMs = fs.statSync(full).mtimeMs;
    } catch {
      continue;
    }
    if (now - mtimeMs < olderThanMs) {
      skipped.push({ ...orphan, referencedBy: [`文件龄不足 ${Math.round(olderThanMs / 1000)} 秒，暂不清理`] });
      continue;
    }
    try {
      fs.unlinkSync(full);
      deleted.push(orphan);
    } catch {
      skipped.push({ ...orphan, referencedBy: ["删除失败，已跳过"] });
    }
  }

  return { deleted, skipped, report };
}

function safeParseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
