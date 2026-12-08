/**
 * 受控插件运行时（docs/36 S3）
 *
 * 边界：
 * - 插件是「产出候选」的执行体，不是可以直接改作品的服务；
 * - 每次运行有独立目录，宿主把本次授权的资源复制进 `input/`，子进程只写 `output/`；
 * - 子进程拿不到工作库路径、别处文件或凭据；外部调用由宿主代理（首版为模拟执行器）；
 * - 运行、单元、尝试、候选分开记录；未知结果进待核对，不自动重发。
 *
 * 采用候选 = 产生一次草稿修订，不自动定稿。
 */
import type { Db } from "@ws/db";
import {
  accounts,
  assets,
  catalogModels,
  contentProjectMaterials,
  contentProjects,
  contentWorkPackages,
  contentWorkRevisions,
  contentWorks,
  pluginCandidates,
  pluginRuns,
  pluginUnits,
  settings,
  specs,
  workspaces,
} from "@ws/db";
import { and, asc, eq, isNull, desc } from "drizzle-orm";
import { assertProjectsEntryEnabled, ProjectError } from "../projects.js";
import { resolveAssetPath } from "../kernel/assets.js";
import { generateImage, listImageModels, resolveImageModel } from "./image-generation.js";
import {
  checkOutlineCompliance,
  generateOutlineWithLlm,
  listTextModels,
  normalizeOutlinePages,
  OUTLINE_LIMITS,
  resolveTextRoute,
  type OutlineDocument,
} from "./outline-llm.js";
import { recordAgentRun } from "../llm/record.js";
import { readAppSettings } from "../settings.js";
import { estimateTextCost } from "../llm/cost.js";
import { spawn } from "node:child_process";
import { acquireLease, releaseLease } from "../infra/task-lease.js";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

/* ------------------------------------------------------------------ *
 * 登记表与开关
 * ------------------------------------------------------------------ */

export interface PluginDefinition {
  id: string;
  name: string;
  version: string;
  /** 只支持这一种作品形式 */
  form: "image_text";
  unitCount: number;
  requiresCharacters: boolean;
  confirmNode: "outline";
  adapter: string;
  /** 提示词里声明的外部依赖，用于「依赖就绪」判断 */
  externalDependency: string;
}

export const PLUGIN_REGISTRY: PluginDefinition[] = [
  {
    id: "six-page-infographic",
    name: "六页 IP 图文",
    version: "1.0.0",
    form: "image_text",
    unitCount: 6,
    requiresCharacters: true,
    confirmNode: "outline",
    adapter: "adapters/six-page-infographic.mjs",
    externalDependency: "生图服务",
  },
];

export function getPlugin(pluginId: string): PluginDefinition | null {
  return PLUGIN_REGISTRY.find((p) => p.id === pluginId) ?? null;
}

function enabledKey(pluginId: string) {
  return `plugin:${pluginId}:enabled`;
}

function providerKey(pluginId: string) {
  return `plugin:${pluginId}:provider`;
}

function readSetting(db: Db, key: string): string | null {
  const row = db.select().from(settings).where(eq(settings.key, key)).get();
  return row?.value ?? null;
}

function imageModelKeyFor(pluginId: string) {
  return `plugin:${pluginId}:image-model`;
}

function outlineProviderKey(pluginId: string) {
  return `plugin:${pluginId}:outline-provider`;
}

function outlineModelKeyFor(pluginId: string) {
  return `plugin:${pluginId}:outline-model`;
}

/** 大纲来源开关：template（插件模板，默认，不产生费用） / llm（文本模型）。 */
export function setPluginOutlineProvider(
  db: Db,
  pluginId: string,
  provider: "template" | "llm",
  modelKey?: string | null,
) {
  const plugin = getPlugin(pluginId);
  if (!plugin) throw new PluginError("not_found", "插件不存在。");
  if (provider === "llm" && modelKey) {
    // 提前校验，避免把不存在的模型写进设置、到运行时才失败
    const found = listTextModels(db).find((m) => m.key === modelKey);
    if (!found) throw new PluginError("invalid", "所选大纲模型不在模型目录的 text 类中。");
  }
  db.insert(settings)
    .values({ key: outlineProviderKey(pluginId), value: provider })
    .onConflictDoUpdate({ target: settings.key, set: { value: provider } })
    .run();
  if (modelKey !== undefined) {
    db.insert(settings)
      .values({ key: outlineModelKeyFor(pluginId), value: modelKey ?? "" })
      .onConflictDoUpdate({ target: settings.key, set: { value: modelKey ?? "" } })
      .run();
  }
  return pluginStatus(db, pluginId);
}

/** 切换执行器：mock（模拟，不产生费用） / real（调用模型目录里的 image 模型）。 */
export function setPluginProvider(
  db: Db,
  pluginId: string,
  provider: "mock" | "real",
  imageModelKey?: string | null,
) {
  const plugin = getPlugin(pluginId);
  if (!plugin) throw new PluginError("not_found", "插件不存在。");
  if (provider === "real" && imageModelKey) {
    // 提前校验，避免把不存在的模型写进设置后运行时才失败
    resolveImageModel(db, imageModelKey);
  }
  db.insert(settings)
    .values({ key: providerKey(pluginId), value: provider })
    .onConflictDoUpdate({ target: settings.key, set: { value: provider } })
    .run();
  if (imageModelKey !== undefined) {
    db.insert(settings)
      .values({ key: imageModelKeyFor(pluginId), value: imageModelKey ?? "" })
      .onConflictDoUpdate({ target: settings.key, set: { value: imageModelKey ?? "" } })
      .run();
  }
  return pluginStatus(db, pluginId);
}

export function setPluginEnabled(db: Db, pluginId: string, enabled: boolean) {
  const plugin = getPlugin(pluginId);
  if (!plugin) throw new PluginError("not_found", "插件不存在。");
  const key = enabledKey(pluginId);
  db.insert(settings)
    .values({ key, value: enabled ? "1" : "0" })
    .onConflictDoUpdate({ target: settings.key, set: { value: enabled ? "1" : "0" } })
    .run();
  return { pluginId, enabled };
}

/**
 * 三件事分别回答：已安装、依赖就绪、本次可运行。
 * 首版 provider 固定 mock（模拟执行器），不改动任何外部服务。
 */
/** 真实调用需要至少一个 image 类模型；模拟执行器不需要。 */
function hasImageModel(db: Db) {
  const row = db
    .select({ key: catalogModels.key })
    .from(catalogModels)
    .where(eq(catalogModels.category, "image"))
    .limit(1)
    .get();
  return Boolean(row);
}

/**
 * 大纲能否走文本模型：按「实际会用到的那一条」路由试解析一次。
 *
 * 不能用「目录里存在 text 模型」代替：模型存在但网关没配密钥时，
 * 运行到第一步才会失败，用户在此之前看不到任何提示。
 */
function textModelReady(db: Db, preferredKey: string | null) {
  if (listTextModels(db).length === 0) return false;
  try {
    resolveTextRoute(db, preferredKey);
    return true;
  } catch {
    return false;
  }
}

export function pluginStatus(db: Db, pluginId: string) {
  const plugin = getPlugin(pluginId);
  if (!plugin) throw new PluginError("not_found", "插件不存在。");
  const enabled = readSetting(db, enabledKey(pluginId)) === "1";
  const provider = readSetting(db, providerKey(pluginId)) ?? "mock";
  const adapterPath = path.resolve(here, plugin.adapter);
  const adapterReady = fs.existsSync(adapterPath);
  const imageReady = hasImageModel(db);
  const imageModels = listImageModels(db).map((m) => ({
    key: m.key,
    gatewayName: m.gatewayName,
    modelId: m.modelId,
    displayName: m.displayName,
  }));
  const preferredModelKey = readSetting(db, imageModelKeyFor(pluginId)) || "";
  const selectedImageModel =
    imageModels.find((m) => m.key === preferredModelKey)?.key ?? imageModels[0]?.key ?? "";

  // 显式标注字面量联合：否则对象字面量会把该字段拓宽成 string，
  // 调用方（如 PATCH /api/plugins/:id）就无法把它直接回传给 setPluginOutlineProvider。
  const outlineProvider: "template" | "llm" =
    readSetting(db, outlineProviderKey(pluginId)) === "llm" ? "llm" : "template";
  const outlineModels = listTextModels(db).map((m) => ({
    key: m.key,
    gatewayName: m.gatewayName,
    modelId: m.modelId,
    displayName: m.displayName,
  }));
  const selectedOutlineModelKey = readSetting(db, outlineModelKeyFor(pluginId)) || "";
  const selectedOutlineModel =
    outlineModels.find((m) => m.key === selectedOutlineModelKey)?.key ??
    outlineModels[0]?.key ??
    "";
  const outlineReady =
    outlineProvider === "template" || textModelReady(db, selectedOutlineModelKey || null);
  const outlineNote =
    outlineProvider === "template"
      ? "当前大纲由插件模板生成，不调用模型、不产生费用。"
      : outlineReady
        ? `大纲将由宿主调用 ${selectedOutlineModel || "已选文本模型"} 一次生成，按 token 计费。`
        : "未找到可用的 text 类模型（或在模型目录里未配置网关密钥）：请先补齐，再切换为大模型大纲。";

  // 大纲走 LLM 却没可用文本模型时，整条运行在第一步就会失败，提前算作「不可运行」。
  const dependencyReady = adapterReady && (provider === "mock" || imageReady) && outlineReady;
  // 依赖说明按「最先挡住运行的环节」给出：大纲走 LLM 却没有可用文本模型时，
  // 运行会在第一步就失败，此时再提示「图像模型缺失」只会误导排查方向。
  const dependencyNote = !adapterReady
    ? "插件适配器文件缺失，请重新安装该插件。"
    : !outlineReady
      ? outlineNote
      : provider === "mock"
        ? "当前使用模拟执行器，不调用真实生图服务，不产生费用。"
        : imageReady
          ? `生成阶段将由宿主调用 ${selectedImageModel || "已选图像模型"}，每页一次请求、按页计费。`
          : "未检测到图像模型：请先在「设置 → 模型目录」添加 image 类模型，再切换为真实调用。";
  return {
    id: plugin.id,
    name: plugin.name,
    version: plugin.version,
    form: plugin.form,
    unitCount: plugin.unitCount,
    requiresCharacters: plugin.requiresCharacters,
    confirmNode: plugin.confirmNode,
    installed: adapterReady,
    enabled,
    provider,
    dependencyReady,
    dependencyNote,
    imageModels,
    selectedImageModel,
    outlineProvider,
    outlineReady,
    outlineNote,
    outlineModels,
    selectedOutlineModel,
    outlineLimits: OUTLINE_LIMITS,
  };
}

/* ------------------------------------------------------------------ *
 * 错误类型
 * ------------------------------------------------------------------ */

export type PluginErrorCode = "not_found" | "forbidden" | "conflict" | "invalid" | "needs_review";

export class PluginError extends Error {
  code: PluginErrorCode;
  constructor(code: PluginErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

function sqlNow() {
  return new Date().toISOString().replace("T", " ").slice(0, 19);
}

function newId(prefix: string) {
  return `${prefix}_${crypto.randomUUID().slice(0, 9)}`;
}

function sha256File(file: string) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

/* ------------------------------------------------------------------ *
 * 运行目录与授权资源
 * ------------------------------------------------------------------ */

export function runDir(dataDir: string, runId: string) {
  return path.join(dataDir, "plugin-runs", runId);
}

interface AuthorizedInput {
  kind: "material" | "character";
  id: string;
  title: string;
  /** 相对 input/ 的文件名；纯文字材料为空 */
  file?: string;
  excerpt?: string;
  sourceUrl?: string;
}

const IMAGE_EXT = [".png", ".jpg", ".jpeg", ".webp"];

function copyIntoInput(sourcePath: string, targetDir: string, prefix: string) {
  const ext = path.extname(sourcePath).toLowerCase();
  if (!IMAGE_EXT.includes(ext)) throw new PluginError("invalid", "角色参考图必须是 png / jpg / webp。");
  if (!fs.existsSync(sourcePath)) throw new PluginError("invalid", "角色参考图文件不存在。");
  const bytes = fs.statSync(sourcePath).size;
  if (bytes > 10 * 1024 * 1024) throw new PluginError("invalid", "角色参考图超过 10MB。");
  const name = `${prefix}${ext}`;
  fs.copyFileSync(sourcePath, path.join(targetDir, name));
  return name;
}

/* ------------------------------------------------------------------ *
 * 创建运行
 * ------------------------------------------------------------------ */

export interface CreateRunInput {
  db: Db;
  workspaceId: string;
  /** 可省略：缺省时用作品自身的项目 */
  projectId?: string;
  workId: string;
  pluginId: string;
  materialIds: string[];
  characterAssetIds: string[];
  dataDir: string;
  /** 仅验收夹具使用，不通过 HTTP 暴露 */
  fixtures?: { failUnits?: string[]; hangUnits?: string[]; lateUnits?: string[] };
}

function assertCharacterInWorkspace(db: Db, asset: typeof assets.$inferSelect, workspaceId: string) {
  if (!asset.accountId) return;
  const acct = db
    .select({ workspaceId: accounts.workspaceId })
    .from(accounts)
    .where(eq(accounts.id, asset.accountId))
    .get();
  if (!acct || acct.workspaceId !== workspaceId) {
    throw new PluginError("forbidden", "角色参考图不属于当前空间。");
  }
}

/** 采集空间当前有效规范快照，运行期间规范更新不回写旧运行（A20）。 */
function buildSpecSnapshot(db: Db, workspaceId: string) {
  const space = db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).get();
  const excludedKinds = new Set(["radar_score", "radar_enrich", "reference"]);
  const activeSpecs = db
    .select({
      id: specs.id,
      kind: specs.kind,
      title: specs.title,
      version: specs.version,
      body: specs.body,
      updatedAt: specs.updatedAt,
    })
    .from(specs)
    .where(and(eq(specs.workspaceId, workspaceId), eq(specs.active, true), eq(specs.archived, false)))
    .orderBy(asc(specs.sortOrder), asc(specs.kind))
    .all()
    .filter((s) => !excludedKinds.has(s.kind))
    .map((s) => ({
      id: s.id,
      kind: s.kind,
      title: s.title,
      version: s.version,
      bodyHash: crypto.createHash("sha256").update(s.body).digest("hex"),
      bodyPreview: s.body.slice(0, 200),
      updatedAt: s.updatedAt,
    }));
  return {
    workspaceId,
    workspaceName: space?.name ?? "",
    workspaceDescription: space?.description ?? null,
    capturedAt: sqlNow(),
    specs: activeSpecs,
  };
}

function assertEntryEnabledForPlugin(db: Db, workspaceId: string) {
  try {
    assertProjectsEntryEnabled(db, workspaceId);
  } catch (err) {
    if (err instanceof ProjectError) throw new PluginError("forbidden", err.message);
    throw err;
  }
}

/**
 * 复核本次运行授权的资源是否仍有效（A16 撤权检查）：
 * - 选材不能已被逻辑移除（removedAt）
 * - 角色参考图必须仍存在且属于当前空间
 */
function assertRunAuthorized(db: Db, run: typeof pluginRuns.$inferSelect, workspaceId: string) {
  assertEntryEnabledForPlugin(db, workspaceId);
  let items: Array<{ kind: string; id: string }> = [];
  try {
    items = JSON.parse(run.authorizedMaterials || "[]") as Array<{ kind: string; id: string }>;
  } catch {
    items = [];
  }
  for (const item of items) {
    if (item.kind === "material") {
      const mat = db
        .select({ id: contentProjectMaterials.id, removedAt: contentProjectMaterials.removedAt })
        .from(contentProjectMaterials)
        .where(
          and(
            eq(contentProjectMaterials.id, item.id),
            eq(contentProjectMaterials.projectId, run.projectId),
          ),
        )
        .get();
      if (!mat || mat.removedAt) {
        throw new PluginError("forbidden", "本次授权的选材已被移除或撤权，禁止继续读取、提交或采用。");
      }
    } else if (item.kind === "character") {
      const asset = db.select().from(assets).where(eq(assets.id, item.id)).get();
      if (!asset) {
        throw new PluginError("forbidden", "本次授权的角色参考图已被删除或撤权，禁止继续执行或采用。");
      }
      assertCharacterInWorkspace(db, asset, workspaceId);
    }
  }
}

export function createPluginRun(input: CreateRunInput) {
  const { db } = input;
  assertEntryEnabledForPlugin(db, input.workspaceId);
  const plugin = getPlugin(input.pluginId);
  if (!plugin) throw new PluginError("not_found", "插件不存在。");
  if (readSetting(db, enabledKey(plugin.id)) !== "1") {
    throw new PluginError("forbidden", "插件未启用，先启用后再运行。");
  }
  const status = pluginStatus(db, plugin.id);
  if (!status.installed) throw new PluginError("forbidden", "插件执行体缺失，无法运行。");
  if (!status.dependencyReady) throw new PluginError("forbidden", status.dependencyNote);

  const work = db
    .select()
    .from(contentWorks)
    .where(and(eq(contentWorks.id, input.workId), eq(contentWorks.workspaceId, input.workspaceId)))
    .get();
  if (!work) throw new PluginError("not_found", "作品不存在或不属于当前空间。");

  const project = db
    .select()
    .from(contentProjects)
    .where(
      and(
        eq(contentProjects.id, input.projectId ?? work.projectId),
        eq(contentProjects.workspaceId, input.workspaceId),
      ),
    )
    .get();
  if (!project) throw new PluginError("not_found", "项目不存在或不属于当前空间。");
  if (work.projectId !== project.id) throw new PluginError("forbidden", "作品不属于该项目。");
  if (work.form !== plugin.form) {
    throw new PluginError("invalid", `该插件只支持${plugin.form === "image_text" ? "图文" : work.form}作品。`);
  }

  const materialIds = [...new Set(input.materialIds)];
  if (materialIds.length === 0) throw new PluginError("invalid", "至少选择一份项目选材。");

  const authorizedMaterials: Array<AuthorizedInput> = [];
  for (const materialId of materialIds) {
    const row = db
      .select()
      .from(contentProjectMaterials)
      .where(
        and(
          eq(contentProjectMaterials.id, materialId),
          eq(contentProjectMaterials.projectId, project.id),
          isNull(contentProjectMaterials.removedAt),
        ),
      )
      .get();
    if (!row) throw new PluginError("forbidden", "选材不存在、不属于该项目或已移除。");
    authorizedMaterials.push({
      kind: "material",
      id: row.id,
      title: row.title,
      excerpt: row.excerpt,
      sourceUrl: row.sourceUrl ?? undefined,
    });
  }

  const charAssets: Array<typeof assets.$inferSelect> = [];
  for (const assetId of [...new Set(input.characterAssetIds)]) {
    const asset = db.select().from(assets).where(eq(assets.id, assetId)).get();
    if (!asset) throw new PluginError("forbidden", "角色参考图不存在。");
    assertCharacterInWorkspace(db, asset, input.workspaceId);
    charAssets.push(asset);
  }
  if (plugin.requiresCharacters && charAssets.length === 0) {
    throw new PluginError("invalid", "该插件需要至少一张角色参考图；当前未选择。");
  }

  const runId = newId("prun");
  const dir = runDir(input.dataDir, runId);
  const inputDir = path.join(dir, "input");
  const outputDir = path.join(dir, "output");
  fs.mkdirSync(inputDir, { recursive: true });
  fs.mkdirSync(outputDir, { recursive: true });

  const authorized: AuthorizedInput[] = [...authorizedMaterials];
  let characterCount = 0;
  try {
    for (const asset of charAssets) {
      const resolved = resolveAssetPath(input.dataDir, asset.path);
      const name = copyIntoInput(resolved, inputDir, `character-${characterCount + 1}`);
      characterCount += 1;
      authorized.push({ kind: "character", id: asset.id, title: asset.kind, file: name });
    }
  } catch (err) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw err;
  }

  const specSnapshot = buildSpecSnapshot(db, input.workspaceId);
  const units = Array.from({ length: plugin.unitCount }, (_, i) => `page-${i + 1}`);
  fs.writeFileSync(
    path.join(inputDir, "manifest.json"),
    JSON.stringify(
      {
        runId,
        pluginId: plugin.id,
        pluginVersion: plugin.version,
        units,
        characters: authorized.filter((a) => a.kind === "character").map((a) => a.file),
        materials: authorized
          .filter((a) => a.kind === "material")
          .map((a) => ({ title: a.title, excerpt: a.excerpt, sourceUrl: a.sourceUrl })),
        specSnapshot,
        fixtures: input.fixtures ?? {},
        provider: readSetting(db, providerKey(plugin.id)) ?? "mock",
      },
      null,
      2,
    ),
    "utf8",
  );

  db.insert(pluginRuns)
    .values({
      id: runId,
      workspaceId: input.workspaceId,
      projectId: project.id,
      workId: work.id,
      pluginId: plugin.id,
      pluginVersion: plugin.version,
      authorizedMaterials: JSON.stringify(
        authorized.map((a) => ({ kind: a.kind, id: a.id, title: a.title })),
      ),
      inputRevision: work.draftRevision,
      status: "queued",
      outlineState: "pending",
      costLimit: 6,
    })
    .run();

  return getRun(db, runId, input.workspaceId);
}

export function getRun(db: Db, runId: string, workspaceId: string) {
  const run = db
    .select()
    .from(pluginRuns)
    .where(and(eq(pluginRuns.id, runId), eq(pluginRuns.workspaceId, workspaceId)))
    .get();
  if (!run) throw new PluginError("not_found", "运行不存在或不属于当前空间。");
  const plugin = getPlugin(run.pluginId);
  return {
    run,
    units: db.select().from(pluginUnits).where(eq(pluginUnits.runId, run.id)).all(),
    candidates: db.select().from(pluginCandidates).where(eq(pluginCandidates.runId, run.id)).all(),
    /** 插件升级后，旧运行只能用记录时的版本恢复；不一致时不得静默换执行器 */
    versionMismatch: !plugin || plugin.version !== run.pluginVersion,
  };
}

/** 旧运行的插件版本已不可用：不允许继续执行或重试。 */
function assertVersionMatches(runPluginId: string, runVersion: string) {
  const plugin = getPlugin(runPluginId);
  if (!plugin || plugin.version !== runVersion) {
    throw new PluginError(
      "conflict",
      `该运行使用插件版本 ${runVersion}，当前登记版本为 ${plugin?.version ?? "未安装"}；请先核对该运行，或另开一次新运行。`,
    );
  }
}

/** 删除运行与其隔离目录；运行中、待核对账本或已采用候选均不允许删除。 */
export function deleteRun(db: Db, runId: string, workspaceId: string, dataDir: string) {
  const { run, units, candidates } = getRun(db, runId, workspaceId);
  if (run.status === "running") throw new PluginError("conflict", "运行中不能删除。");
  if (run.status === "needs_review" || units.some((u) => u.status === "running" || u.status === "needs_review")) {
    throw new PluginError("conflict", "该运行存在待核对或在途单元，不可丢弃运行账本；请先完成人工核对。");
  }
  if (candidates.some((c) => c.status === "adopted")) {
    throw new PluginError("conflict", "该运行有已采用的候选，不能删除；可保留运行记录用于追溯。");
  }
  db.delete(pluginRuns).where(eq(pluginRuns.id, run.id)).run();
  fs.rmSync(runDir(dataDir, run.id), { recursive: true, force: true });
  return { deleted: run.id };
}

export function listRuns(db: Db, workId: string, workspaceId: string) {
  const work = db
    .select()
    .from(contentWorks)
    .where(and(eq(contentWorks.id, workId), eq(contentWorks.workspaceId, workspaceId)))
    .get();
  if (!work) throw new PluginError("not_found", "作品不存在或不属于当前空间。");
  return db
    .select()
    .from(pluginRuns)
    .where(eq(pluginRuns.workId, workId))
    .orderBy(desc(pluginRuns.createdAt))
    .all();
}

/* ------------------------------------------------------------------ *
 * 子进程执行
 * ------------------------------------------------------------------ */

interface AdapterResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  providerTaskId?: string;
  payloadDigest?: string;
}

/** 单次执行上限；验收可用环境变量缩短，生产默认 180 秒。 */
const ADAPTER_TIMEOUT_MS = Number(process.env.OCTOPUS_PLUGIN_TIMEOUT_MS ?? 180_000);

function runAdapter(input: {
  adapterPath: string;
  inputDir: string;
  outputDir: string;
  runId: string;
  phase: "outline" | "generate";
  unitId?: string;
}): Promise<AdapterResult> {
  return new Promise((resolve) => {
    const args = [
      input.adapterPath,
      "--phase",
      input.phase,
      "--input",
      input.inputDir,
      "--output",
      input.outputDir,
    ];
    if (input.unitId) args.push("--unit", input.unitId);
    // @types/node 在本包未显式声明，ChildProcess 的事件方法推断不稳定；这里只用到最小子集
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const child: any = spawn(process.execPath, args, {
      cwd: input.outputDir,
      env: {
        // 最小环境：只给运行标识，不给工作库路径或凭据
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
        OCTOPUS_RUN_ID: input.runId,
        OCTOPUS_PLUGIN_PHASE: input.phase,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, ADAPTER_TIMEOUT_MS);
    child.stdout.on("data", (chunk: unknown) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk: unknown) => {
      stderr += String(chunk);
    });
    child.on("close", (code: number | null) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
    child.on("error", (err: unknown) => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr: `${stderr}${String(err)}`, timedOut });
    });
  });
}

function readJsonFile<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

/** 校验子进程写出的文件：真实图片类型、大小上限、路径安全。 */
function inspectImage(file: string, allowedDir: string) {
  const resolved = path.resolve(file);
  if (!resolved.startsWith(path.resolve(allowedDir) + path.sep)) {
    throw new PluginError("invalid", "候选文件不在本次运行的输出目录内。");
  }
  const stat = fs.lstatSync(resolved);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new PluginError("invalid", "候选文件必须是普通文件。");
  if (stat.size === 0) throw new PluginError("invalid", "候选文件为空。");
  if (stat.size > 10 * 1024 * 1024) throw new PluginError("invalid", "候选文件超过 10MB。");
  const head = Buffer.alloc(12);
  const fd = fs.openSync(resolved, "r");
  fs.readSync(fd, head, 0, 12, 0);
  fs.closeSync(fd);
  const isPng = head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47;
  const isJpg = head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
  const isWebp =
    head.toString("ascii", 0, 4) === "RIFF" && head.toString("ascii", 8, 12) === "WEBP";
  if (!isPng && !isJpg && !isWebp) throw new PluginError("invalid", "候选文件不是有效的图片。");
  return {
    mime: isPng ? "image/png" : isJpg ? "image/jpeg" : "image/webp",
    bytes: stat.size,
    sha256: sha256File(resolved),
  };
}

/* ------------------------------------------------------------------ *
 * 大纲阶段
 * ------------------------------------------------------------------ */

/** 把大纲文档写进运行账本，并同步一份 output/outline.json 保持与模板阶段形状一致。 */
function persistOutline(
  db: Db,
  runId: string,
  dir: string,
  doc: OutlineDocument,
): void {
  const text = JSON.stringify(doc);
  db.update(pluginRuns)
    .set({
      status: "awaiting_confirm",
      outlineState: "pending",
      outline: text,
      error: "",
      updatedAt: sqlNow(),
    })
    .where(eq(pluginRuns.id, runId))
    .run();
  try {
    fs.mkdirSync(path.join(dir, "output"), { recursive: true });
    fs.writeFileSync(path.join(dir, "output", "outline.json"), text, "utf8");
  } catch {
    /* 磁盘副本只用于排查，写不进去不影响账本 */
  }
}

/** 模板分支：沿用插件适配器产出的大纲。 */
async function runOutlineViaTemplate(
  db: Db,
  run: typeof pluginRuns.$inferSelect,
  plugin: PluginDefinition,
  dir: string,
  workspaceId: string,
) {
  const result = await runAdapter({
    adapterPath: path.resolve(here, plugin.adapter),
    inputDir: path.join(dir, "input"),
    outputDir: path.join(dir, "output"),
    runId: run.id,
    phase: "outline",
  });

  if (result.timedOut) {
    db.update(pluginRuns)
      .set({ status: "needs_review", error: "大纲阶段超时，结果未知，需人工核对。", updatedAt: sqlNow() })
      .where(eq(pluginRuns.id, run.id))
      .run();
    throw new PluginError("needs_review", "大纲阶段超时，已标记待核对，未自动重发。");
  }

  const outline = readJsonFile<{ pages?: Array<{ index?: number; heading?: string }> }>(
    path.join(dir, "output", "outline.json"),
  );
  if (!outline || !Array.isArray(outline.pages) || outline.pages.length === 0) {
    db.update(pluginRuns)
      .set({ status: "failed", error: `大纲生成失败：${result.stderr.slice(0, 300) || "无输出"}`, updatedAt: sqlNow() })
      .where(eq(pluginRuns.id, run.id))
      .run();
    throw new PluginError("invalid", "插件没有返回可用的大纲。");
  }
  if (outline.pages.length > plugin.unitCount) {
    db.update(pluginRuns)
      .set({ status: "failed", error: "大纲页数超过该插件上限。", updatedAt: sqlNow() })
      .where(eq(pluginRuns.id, run.id))
      .run();
    throw new PluginError("invalid", "大纲页数超过插件上限。");
  }

  const doc: OutlineDocument = {
    source: "template",
    pages: outline.pages.slice(0, plugin.unitCount).map((p, i) => ({
      index: i + 1,
      heading: String(p.heading ?? "").trim(),
      body: String((p as { body?: string }).body ?? "").trim(),
    })),
  };
  persistOutline(db, run.id, dir, doc);
  return getRun(db, run.id, workspaceId);
}

/**
 * 大模型分支：宿主侧调用文本模型，一次生成全部页。
 *
 * 失败不自动退回模板：模板大纲会让用户误以为模型生效了，
 * 且这类运行在确认后还会继续付费生图。改为标记 failed、保留原因，由用户重试。
 */
async function runOutlineViaLlm(
  db: Db,
  run: typeof pluginRuns.$inferSelect,
  plugin: PluginDefinition,
  dir: string,
  workspaceId: string,
) {
  const manifest =
    readJsonFile<{
      materials?: Array<{ title?: string; excerpt?: string }>;
      specSnapshot?: { workspaceName?: string; workspaceDescription?: string | null };
    }>(path.join(dir, "input", "manifest.json")) ?? {};
  const modelKey = readSetting(db, outlineModelKeyFor(plugin.id)) || null;

  const started = Date.now();
  const res = await generateOutlineWithLlm({
    db,
    unitCount: plugin.unitCount,
    materials: (manifest.materials ?? []).map((m) => ({
      title: m.title ?? "未命名素材",
      excerpt: m.excerpt,
    })),
    spec: {
      workspaceName: manifest.specSnapshot?.workspaceName,
      description: manifest.specSnapshot?.workspaceDescription ?? null,
    },
    modelKey,
  });

  // 无论成败都记账：失败也可能已经消耗了 token。
  // 账本直接绑定本次插件运行及其空间/项目/作品，便于跨空间追溯。
  try {
    const prices = readAppSettings(db).gateway.modelPrices;
    const cost = estimateTextCost(prices, res.modelId ?? modelKey ?? "", res.usage ?? null);
    recordAgentRun(db, {
      agent: "plugin-outline",
      stage: "outline",
      status: res.ok ? "done" : "failed",
      modelId: res.modelId ?? modelKey,
      workspaceId: run.workspaceId,
      projectId: run.projectId,
      workId: run.workId,
      pluginRunId: run.id,
      inputTokens: cost.inputTokens,
      outputTokens: cost.outputTokens,
      costUsd: cost.costUsd,
      title: `${plugin.name} 大纲（${plugin.unitCount} 页 · 运行 ${run.id}）`,
      note: `${(Date.now() - started) / 1000}s · 作品 ${run.workId}${res.ok ? "" : ` · ${res.reason}`}`.slice(
        0,
        300,
      ),
    });
  } catch {
    /* 记账失败不打断 */
  }

  if (!res.ok) {
    db.update(pluginRuns)
      .set({ status: "failed", outline: "{}", error: res.reason.slice(0, 500), updatedAt: sqlNow() })
      .where(eq(pluginRuns.id, run.id))
      .run();
    throw new PluginError("invalid", res.reason.slice(0, 300));
  }

  const generatedAt = sqlNow();
  // 问题清单同时写进 original 快照：恢复原文后红框也应该回来。
  const doc: OutlineDocument = {
    source: "llm",
    modelId: res.modelId,
    generatedAt,
    pages: res.pages,
    issues: res.issues,
    warnings: res.warnings,
    original: {
      pages: res.pages.map((p) => ({ ...p })),
      modelId: res.modelId,
      generatedAt,
      issues: res.issues,
      warnings: res.warnings,
    },
  };
  persistOutline(db, run.id, dir, doc);
  return getRun(db, run.id, workspaceId);
}

export async function runOutline(db: Db, runId: string, workspaceId: string, dataDir: string) {
  const { run } = getRun(db, runId, workspaceId);
  if (run.status === "running") throw new PluginError("conflict", "运行正在进行中。");
  if (run.status === "cancelled") throw new PluginError("conflict", "运行已取消。");
  assertRunAuthorized(db, run, workspaceId);
  const plugin = getPlugin(run.pluginId);
  if (!plugin) throw new PluginError("not_found", "插件不存在。");

  const dir = runDir(dataDir, run.id);
  db.update(pluginRuns).set({ status: "running", error: "", startedAt: sqlNow(), updatedAt: sqlNow() })
    .where(eq(pluginRuns.id, run.id))
    .run();

  const outlineProvider =
    readSetting(db, outlineProviderKey(plugin.id)) === "llm" ? "llm" : "template";
  return outlineProvider === "llm"
    ? runOutlineViaLlm(db, run, plugin, dir, workspaceId)
    : runOutlineViaTemplate(db, run, plugin, dir, workspaceId);
}

/* ------------------------------------------------------------------ *
 * 大纲编辑（确认前的唯一写入点）
 * ------------------------------------------------------------------ */

export interface OutlineUpdateResult {
  run: ReturnType<typeof getRun>["run"];
  issues: string[];
  warnings: string[];
}

/**
 * 人工编辑大纲。
 *
 * 边界：
 * - 只有 `awaiting_confirm` 可写；已确认/已生成后再改会让图片与文案脱节；
 * - 只允许改标题与正文，页数与页序跟 unit 一一绑定，不允许改；
 * - `original` 快照原样保留，用于「恢复模型原文」，避免为此再付一次 token。
 */
export function updateOutline(
  db: Db,
  runId: string,
  workspaceId: string,
  pages: Array<{ index: number; heading: string; body: string }>,
): OutlineUpdateResult {
  assertEntryEnabledForPlugin(db, workspaceId);
  const { run } = getRun(db, runId, workspaceId);
  if (run.status === "cancelled") throw new PluginError("conflict", "运行已取消。");
  if (run.outlineState === "confirmed" || run.status !== "awaiting_confirm") {
    throw new PluginError("conflict", "只有「待确认」的大纲可以编辑。");
  }
  const plugin = getPlugin(run.pluginId);
  if (!plugin) throw new PluginError("not_found", "插件不存在。");

  let current: OutlineDocument | null = null;
  try {
    current = JSON.parse(run.outline || "{}") as OutlineDocument;
  } catch {
    current = null;
  }
  if (!current || !Array.isArray(current.pages) || current.pages.length === 0) {
    throw new PluginError("invalid", "还没有可编辑的大纲。");
  }
  if (pages.length !== current.pages.length) {
    throw new PluginError("invalid", `页数由插件固定为 ${current.pages.length} 页，不能增删。`);
  }

  const normalized = normalizeOutlinePages({ pages }, current.pages.length);
  if (normalized.errors.length > 0) {
    throw new PluginError("invalid", normalized.errors.slice(0, 4).join("；"));
  }

  const sorted = [...pages].sort((a, b) => a.index - b.index);
  sorted.forEach((p, i) => {
    if (p.index !== i + 1) {
      throw new PluginError("invalid", "页码必须从 1 连续递增，不能调整页序。");
    }
  });

  // 问题清单要落进 outline：否则刷新后红框消失，用户以为改好了。
  const compliance = checkOutlineCompliance(normalized.pages);
  const doc: OutlineDocument = {
    ...current,
    source: "manual",
    editedAt: sqlNow(),
    pages: normalized.pages,
    issues: compliance.errors,
    warnings: compliance.warnings,
  };
  db.update(pluginRuns)
    .set({ outline: JSON.stringify(doc), updatedAt: sqlNow() })
    .where(eq(pluginRuns.id, run.id))
    .run();
  return {
    run: getRun(db, run.id, workspaceId).run,
    issues: compliance.errors,
    warnings: compliance.warnings,
  };
}

/** 恢复模型首次产出的原文（不重新调用模型，因此不产生费用）。 */
export function restoreOutlineOriginal(db: Db, runId: string, workspaceId: string): OutlineUpdateResult {
  assertEntryEnabledForPlugin(db, workspaceId);
  const { run } = getRun(db, runId, workspaceId);
  if (run.status === "cancelled") throw new PluginError("conflict", "运行已取消。");
  if (run.outlineState === "confirmed" || run.status !== "awaiting_confirm") {
    throw new PluginError("conflict", "只有「待确认」的大纲可以恢复。");
  }
  let current: OutlineDocument | null = null;
  try {
    current = JSON.parse(run.outline || "{}") as OutlineDocument;
  } catch {
    current = null;
  }
  if (!current?.original?.pages?.length) {
    throw new PluginError("invalid", "这份大纲没有模型原文可恢复。");
  }
  const pages = current.original.pages.map((p) => ({ ...p }));
  // 原文快照里存过问题清单就直接复用；老文档没有就现算一次，行为一致。
  const compliance = current.original.issues
    ? { errors: current.original.issues, warnings: current.original.warnings ?? [] }
    : checkOutlineCompliance(pages);
  const doc: OutlineDocument = {
    ...current,
    source: "llm",
    editedAt: undefined,
    modelId: current.original.modelId ?? current.modelId,
    generatedAt: current.original.generatedAt ?? current.generatedAt,
    pages,
    issues: compliance.errors,
    warnings: compliance.warnings,
  };
  db.update(pluginRuns)
    .set({ outline: JSON.stringify(doc), updatedAt: sqlNow() })
    .where(eq(pluginRuns.id, run.id))
    .run();
  return {
    run: getRun(db, run.id, workspaceId).run,
    issues: compliance.errors,
    warnings: compliance.warnings,
  };
}

export function confirmOutline(db: Db, runId: string, workspaceId: string) {
  assertEntryEnabledForPlugin(db, workspaceId);
  const { run } = getRun(db, runId, workspaceId);
  if (run.status === "cancelled") throw new PluginError("conflict", "运行已取消。");
  if (!run.outline || run.outline === "{}") throw new PluginError("invalid", "还没有可确认的大纲。");

  const plugin = getPlugin(run.pluginId);
  if (!plugin) throw new PluginError("not_found", "插件不存在。");

  // 确认是最后一道闸：禁词、导流话术、页数与长度在这里阻断，
  // 而不是在生成时才发现——此时尚未产生生图费用。
  let doc: OutlineDocument | null = null;
  try {
    doc = JSON.parse(run.outline) as OutlineDocument;
  } catch {
    doc = null;
  }
  if (!doc || !Array.isArray(doc.pages) || doc.pages.length === 0) {
    throw new PluginError("invalid", "大纲内容已损坏，请重新生成或手工修复。");
  }
  // 模板来源（含未标注来源的历史大纲）保留「页数 ≤ 上限」的原行为：
  // 否则升级前的旧运行会因为缺页而永远无法确认。
  const strict = doc.source === "llm" || doc.source === "manual";
  if (strict && doc.pages.length !== plugin.unitCount) {
    throw new PluginError("invalid", `大纲必须是 ${plugin.unitCount} 页，当前 ${doc.pages.length} 页。`);
  }
  if (doc.pages.length > plugin.unitCount) {
    throw new PluginError("invalid", "大纲页数超过插件上限。");
  }
  for (const page of doc.pages) {
    if (!page.heading?.trim() || !page.body?.trim()) {
      throw new PluginError("invalid", `第 ${page.index} 页标题或正文为空。`);
    }
  }
  const normalized = normalizeOutlinePages(doc, doc.pages.length);
  // 长度上限只对模型/人工大纲生效：模板大纲的正文由素材拼成，长度不由用户控制，
  // 若在确认时卡长度，历史运行会永久无法确认。
  if (strict && normalized.errors.length > 0) {
    throw new PluginError("invalid", normalized.errors.slice(0, 4).join("；"));
  }
  const pages = strict
    ? normalized.pages
    : doc.pages.map((p, i) => ({
        index: i + 1,
        heading: p.heading.trim(),
        body: p.body.trim(),
      }));
  const compliance = checkOutlineCompliance(pages);
  if (compliance.errors.length > 0) {
    throw new PluginError(
      "invalid",
      `大纲未通过合规检查：${compliance.errors.slice(0, 4).join("；")}`,
    );
  }

  db.update(pluginRuns)
    .set({
      outlineState: "confirmed",
      status: "running",
      outline: JSON.stringify({ ...doc, pages }),
      updatedAt: sqlNow(),
    })
    .where(eq(pluginRuns.id, run.id))
    .run();
  return getRun(db, run.id, workspaceId);
}

/* ------------------------------------------------------------------ *
 * 生成阶段（逐单元）
 * ------------------------------------------------------------------ */

interface UnitOutcome {
  unitId: string;
  status: "succeeded" | "failed" | "needs_review" | "cancelled";
  error?: string;
}

interface RunManifest {
  units?: string[];
  characters?: string[];
  materials?: Array<{ title?: string; excerpt?: string }>;
}

interface OutlineJson {
  pages?: Array<{ index?: number; heading?: string; body?: string }>;
}

/** 真实生图：由宿主调用模型网关，插件子进程不参与，也就拿不到凭据。 */
async function runRealGenerate(input: {
  db: Db;
  runId: string;
  dir: string;
  unitId: string;
  modelKey: string;
  pluginId: string;
  /** 幂等键随请求下发（上游支持时才生效；宿主不依赖它去重） */
  idempotencyKey?: string;
}): Promise<AdapterResult> {
  const manifest = readJsonFile<RunManifest>(path.join(input.dir, "input", "manifest.json")) ?? {};
  const run = input.db.select().from(pluginRuns).where(eq(pluginRuns.id, input.runId)).get();
  // run.outline 存的是 JSON 文本，不是文件路径，不能交给 readJsonFile
  let outline: OutlineJson | null = null;
  if (run?.outline) {
    try {
      outline = JSON.parse(run.outline) as OutlineJson;
    } catch {
      outline = null;
    }
  }
  const seq = Number(input.unitId.replace("page-", "")) || 1;
  const page = outline?.pages?.find((p) => p.index === seq) ?? outline?.pages?.[seq - 1];

  const materialLine = (manifest.materials ?? [])
    .map((m) => `- ${m.title ?? "未命名"}${m.excerpt ? `：${m.excerpt}` : ""}`)
    .join("\n");
  const characterFile = manifest.characters?.[0];
  const characterPath = characterFile
    ? path.join(input.dir, "input", path.basename(characterFile))
    : null;
  const characterBuffer = characterPath && fs.existsSync(characterPath)
    ? fs.readFileSync(characterPath)
    : null;
  const characterMime = characterFile?.toLowerCase().endsWith(".png")
    ? "image/png"
    : characterFile?.toLowerCase().endsWith(".webp")
      ? "image/webp"
      : "image/jpeg";
  const hasCharacter = Boolean(characterBuffer);

  const prompt = [
    "为一组中文科普图文生成单页插图。",
    "画风：扁平手绘商业图解，大地色与米白底，留白充足，线条简洁。",
    hasCharacter
      ? "角色：严格参考本次提供的角色参考图，保持同一人物的可辨识特征、发型、服装和主配色；只借鉴角色身份，不复制参考图的姿势与背景。"
      : "角色：使用中性第三人称视角，不出现具体真人面孔。",
    "画面内不要出现任何文字、数字、logo 或水印（文字由排版层另行叠加）。",
    `本页标题：${page?.heading ?? `第 ${seq} 页`}`,
    `本页要点：${page?.body ?? ""}`,
    materialLine ? `可用素材：\n${materialLine}` : "",
    "输出竖版 3:4 单张图片。",
  ]
    .filter(Boolean)
    .join("\n");
  const payloadDigest = crypto
    .createHash("sha256")
    .update(JSON.stringify({ modelKey: input.modelKey, prompt, hasCharacter }))
    .digest("hex");

  try {
    const image = await generateImage({
      db: input.db,
      modelKey: input.modelKey,
      prompt,
      ...(characterBuffer ? { referenceImage: { mime: characterMime, buffer: characterBuffer } } : {}),
      size: "720x960",
      timeoutMs: ADAPTER_TIMEOUT_MS,
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
    });
    // 扩展名必须与真实字节一致：不同模型返回 png / jpeg / webp
    const ext =
      image.mime === "image/png" ? ".png" : image.mime === "image/webp" ? ".webp" : ".jpg";
    fs.writeFileSync(path.join(input.dir, "output", `${input.unitId}${ext}`), image.buffer);
    fs.writeFileSync(
      path.join(input.dir, "output", `${input.unitId}.txt`),
      page?.body ?? page?.heading ?? `第 ${seq} 页`,
      "utf8",
    );
    return {
      code: 0,
      stdout: JSON.stringify({
        ok: true,
        provider: "real",
        unit: input.unitId,
        model: image.modelKey,
        bytes: image.buffer.length,
        elapsedMs: image.elapsedMs,
        providerTaskId: image.providerTaskId,
      }),
      stderr: "",
      timedOut: false,
      providerTaskId: image.providerTaskId,
      payloadDigest,
    };
  } catch (err) {
    const providerTaskId =
      err instanceof Error && "providerTaskId" in err && typeof err.providerTaskId === "string"
        ? err.providerTaskId
        : undefined;
    const aborted = err instanceof Error && (err.name === "AbortError" || /aborted/i.test(err.message));
    if (aborted) {
      return {
        code: null,
        stdout: "",
        stderr: "生图请求超时，外部是否已计费未知。",
        timedOut: true,
        providerTaskId,
        payloadDigest,
      };
    }
    const message = err instanceof Error ? err.message : String(err);
    return {
      code: 1,
      stdout: "",
      stderr: message.slice(0, 300),
      timedOut: false,
      providerTaskId,
      payloadDigest,
    };
  }
}

async function executeUnit(
  db: Db,
  runId: string,
  unitId: string,
  dataDir: string,
  attemptNo: number,
): Promise<UnitOutcome> {
  const run = db.select().from(pluginRuns).where(eq(pluginRuns.id, runId)).get();
  if (!run) throw new PluginError("not_found", "运行不存在。");
  const plugin = getPlugin(run.pluginId);
  if (!plugin) throw new PluginError("not_found", "插件不存在。");

  const dir = runDir(dataDir, runId);
  const idempotencyKey = `${runId}:${unitId}:${attemptNo}`;
  db.insert(pluginUnits)
    .values({
      id: newId("punit"),
      runId,
      unitId,
      attemptNo,
      status: "running",
      idempotencyKey,
      startedAt: sqlNow(),
    })
    .run();

  const provider = readSetting(db, providerKey(run.pluginId)) ?? "mock";
  const result =
    provider === "real"
      ? await runRealGenerate({
          db,
          runId,
          dir,
          unitId,
          modelKey: readSetting(db, imageModelKeyFor(run.pluginId)) || "",
          pluginId: run.pluginId,
          idempotencyKey,
        })
      : await runAdapter({
          adapterPath: path.resolve(here, plugin.adapter),
          inputDir: path.join(dir, "input"),
          outputDir: path.join(dir, "output"),
          runId,
          phase: "generate",
          unitId,
        });

  const finish = (
    status: "succeeded" | "failed" | "needs_review" | "cancelled",
    error: string,
    extra?: { providerTaskId?: string; payloadDigest?: string },
  ) => {
    db.update(pluginUnits)
      .set({
        status,
        error,
        ...(extra?.providerTaskId ? { providerTaskId: extra.providerTaskId } : {}),
        ...(extra?.payloadDigest ? { payloadDigest: extra.payloadDigest } : {}),
        finishedAt: sqlNow(),
        updatedAt: sqlNow(),
      })
      .where(and(eq(pluginUnits.runId, runId), eq(pluginUnits.unitId, unitId), eq(pluginUnits.attemptNo, attemptNo)))
      .run();
  };

  if (result.timedOut) {
    finish("needs_review", "外部结果未知：执行超时，未自动重发。", result);
    return { unitId, status: "needs_review", error: "执行超时，结果未知" };
  }
  if (result.code !== 0) {
    finish("failed", result.stderr.slice(0, 300) || `执行器退出码 ${result.code}`, result);
    return { unitId, status: "failed", error: result.stderr.slice(0, 300) };
  }

  const outputDir = path.join(dir, "output");
  const imagePath = [".png", ".jpg", ".jpeg", ".webp"]
    .map((ext) => path.join(outputDir, `${unitId}${ext}`))
    .find((file) => fs.existsSync(file));
  if (!imagePath) {
    finish("failed", "执行器没有产出该页图片。", result);
    return { unitId, status: "failed", error: "没有产出该页图片。" };
  }
  let inspected: { mime: string; bytes: number; sha256: string };
  try {
    inspected = inspectImage(imagePath, path.join(dir, "output"));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    finish("failed", message, result);
    return { unitId, status: "failed", error: message };
  }

  // 若在执行等待期间运行已被取消或撤权，晚到结果只入隔离记录（rejected），绝不标成 pending/可采用（A16）
  const latestRun = db.select().from(pluginRuns).where(eq(pluginRuns.id, runId)).get();
  const isCancelled = latestRun?.status === "cancelled";

  // 重试时替换该单元旧的待用候选，不改写历史尝试记录
  db.delete(pluginCandidates)
    .where(
      and(
        eq(pluginCandidates.runId, runId),
        eq(pluginCandidates.unitId, unitId),
        eq(pluginCandidates.status, "pending"),
      ),
    )
    .run();

  const seq = Number(unitId.replace("page-", "")) || 1;
  const captionFile = path.join(dir, "output", `${unitId}.txt`);
  const caption = fs.existsSync(captionFile) ? fs.readFileSync(captionFile, "utf8").trim() : "";
  const candStatus = isCancelled ? "rejected" : "pending";

  db.insert(pluginCandidates)
    .values({
      id: newId("pcand"),
      runId,
      unitId,
      kind: "image",
      seq,
      relativePath: path.basename(imagePath),
      sha256: inspected.sha256,
      bytes: inspected.bytes,
      mime: inspected.mime,
      status: candStatus,
    })
    .run();

  if (caption) {
    db.insert(pluginCandidates)
      .values({
        id: newId("pcand"),
        runId,
        unitId,
        kind: "caption",
        seq,
        relativePath: `${unitId}.txt`,
        sha256: crypto.createHash("sha256").update(caption).digest("hex"),
        bytes: Buffer.byteLength(caption),
        mime: "text/plain",
        status: candStatus,
      })
      .run();
  }

  if (isCancelled) {
    finish("cancelled", "运行已取消，晚到结果已隔离登记且未自动采用。", result);
    return { unitId, status: "cancelled" };
  }
  finish("succeeded", "", result);
  return { unitId, status: "succeeded" };
}

function summarizeRunStatus(outcomes: Array<{ status: string }>): string {
  if (outcomes.length === 0) return "running";
  if (outcomes.some((o) => o.status === "cancelled")) return "cancelled";
  const ok = outcomes.filter((o) => o.status === "succeeded").length;
  const unknown = outcomes.filter((o) => o.status === "needs_review").length;
  if (unknown > 0) return "needs_review";
  if (ok === outcomes.length) return "succeeded";
  if (ok === 0) return "failed";
  return "partial";
}

const REAL_GENERATE_CONCURRENCY = 2;

export async function executeRun(db: Db, runId: string, workspaceId: string, dataDir: string) {
  getRun(db, runId, workspaceId);
  const leaseKey = `plugin-run:${runId}`;
  const owner = `pid-${process.pid}:${crypto.randomUUID()}`;
  const lease = acquireLease(db, { taskKey: leaseKey, owner, ttlMs: 30 * 60_000 });
  if (!lease.acquired) throw new PluginError("conflict", "该插件运行正在执行，请勿重复提交。");
  try {
    return await executeRunLeased(db, runId, workspaceId, dataDir);
  } finally {
    releaseLease(db, leaseKey, owner);
  }
}

async function executeRunLeased(db: Db, runId: string, workspaceId: string, dataDir: string) {
  const { run, units } = getRun(db, runId, workspaceId);
  if (run.outlineState !== "confirmed") {
    throw new PluginError("invalid", "必须先确认大纲，才会开始生成。");
  }
  if (run.status === "cancelled") throw new PluginError("conflict", "运行已取消。");
  assertRunAuthorized(db, run, workspaceId);
  const plugin = getPlugin(run.pluginId);
  if (!plugin) throw new PluginError("not_found", "插件不存在。");
  assertVersionMatches(run.pluginId, run.pluginVersion);

  const latestByUnit = new Map<string, string>();
  for (const unit of units) {
    latestByUnit.set(unit.unitId, unit.status);
  }
  const hasPendingUnit = [...latestByUnit.values()].some(
    (s) => s === "needs_review" || s === "running",
  );
  if (run.status === "needs_review" || hasPendingUnit) {
    throw new PluginError(
      "needs_review",
      "存在结果未知或在途的页，需先核对外部请求状态，不能重复发起运行。",
    );
  }

  const done = new Set(
    [...latestByUnit.entries()].filter(([, s]) => s === "succeeded").map(([u]) => u),
  );
  const unitIds = Array.from({ length: plugin.unitCount }, (_, i) => `page-${i + 1}`).filter(
    (u) => !done.has(u),
  );

  const provider = readSetting(db, providerKey(run.pluginId)) ?? "mock";
  const concurrency =
    provider === "real" ? Math.max(1, Math.min(REAL_GENERATE_CONCURRENCY, unitIds.length)) : 1;
  const generatedOutcomes: Array<UnitOutcome | undefined> = Array(unitIds.length);
  let cursor = 0;
  let stopDispatch = false;
  let fatalError: unknown = null;

  const worker = async () => {
    while (!stopDispatch) {
      const idx = cursor++;
      if (idx >= unitIds.length) return;
      const unitId = unitIds[idx]!;
      const current = db.select().from(pluginRuns).where(eq(pluginRuns.id, runId)).get();
      if (!current || current.status === "cancelled") {
        stopDispatch = true;
        return;
      }
      try {
        assertRunAuthorized(db, current, workspaceId);
      } catch (err) {
        fatalError ??= err;
        stopDispatch = true;
        return;
      }
      const attempt = db
        .select()
        .from(pluginUnits)
        .where(and(eq(pluginUnits.runId, runId), eq(pluginUnits.unitId, unitId)))
        .all();
      const attemptNo = attempt.length + 1;
      generatedOutcomes[idx] = await executeUnit(db, runId, unitId, dataDir, attemptNo);
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  if (fatalError) throw fatalError;

  const outcomes: UnitOutcome[] = [
    ...[...done].map((unitId) => ({ unitId, status: "succeeded" as const })),
    ...generatedOutcomes.filter((o): o is UnitOutcome => Boolean(o)),
  ];

  const latest = db.select().from(pluginRuns).where(eq(pluginRuns.id, runId)).get();
  if (latest?.status === "cancelled") {
    return getRun(db, runId, workspaceId);
  }

  const status = summarizeRunStatus(outcomes);
  const failedUnits = outcomes.filter((o) => o.status === "failed").map((o) => o.unitId);
  db.update(pluginRuns)
    .set({
      status,
      error: failedUnits.length ? `未完成的页：${failedUnits.join("、")}` : "",
      finishedAt: status === "succeeded" || status === "partial" ? sqlNow() : undefined,
      updatedAt: sqlNow(),
    })
    .where(eq(pluginRuns.id, runId))
    .run();

  return getRun(db, runId, workspaceId);
}

/**
 * 人工核对结果未知的单元（附录 C「待核对」）。
 *
 * 外部请求可能已接单并计费，只是响应丢失。当前网关既无查询接口也不保证幂等，
 * 因此宿主不能自行重发；由用户凭提供方证据（请求 ID / 账单截图 / 确认未接单）
 * 裁定该单元的真实结果：
 * - confirmed_succeeded：外部确实产出且已取回文件，单元置为成功；
 * - confirmed_failed：外部确认未产出或明确失败，单元置为失败（允许按需重试）；
 * - 记账信息写入 error 字段，保留原尝试历史，不删除旧记录。
 *
 * 无论哪种裁定，都不产生新的外部请求，也不自动重发计费调用。
 */
export async function reconcileUnit(
  db: Db,
  runId: string,
  workspaceId: string,
  unitId: string,
  verdict: "confirmed_succeeded" | "confirmed_failed",
  note: string,
  providerTaskId?: string,
) {
  const { run, units } = getRun(db, runId, workspaceId);
  if (run.status === "cancelled") throw new PluginError("conflict", "运行已取消。");
  assertRunAuthorized(db, run, workspaceId);
  const existing = units.filter((u) => u.unitId === unitId);
  const last = existing[existing.length - 1];
  if (!last) throw new PluginError("not_found", "该单元不存在。");
  if (last.status !== "needs_review" && last.status !== "running") {
    throw new PluginError("conflict", "该单元不是待核对状态，无需人工裁定。");
  }
  const nextStatus = verdict === "confirmed_succeeded" ? "succeeded" : "failed";
  const stamp = verdict === "confirmed_succeeded" ? "人工核对：外部已产出，判定成功。" : "人工核对：外部确认未产出，判定失败。";
  db.update(pluginUnits)
    .set({
      status: nextStatus,
      error: note.trim() ? `${stamp} ${note.trim()}` : stamp,
      ...(providerTaskId?.trim() ? { providerTaskId: providerTaskId.trim() } : {}),
      finishedAt: sqlNow(),
      updatedAt: sqlNow(),
    })
    .where(eq(pluginUnits.id, last.id))
    .run();

  // 汇总运行状态：单元已裁定，重新按单元事实汇总
  const all = db.select().from(pluginUnits).where(eq(pluginUnits.runId, runId)).all();
  const latestByUnit = new Map<string, string>();
  for (const u of all) latestByUnit.set(u.unitId, u.status);
  const status = summarizeRunStatus(
    [...latestByUnit.entries()].map(([u, s]) => ({ unitId: u, status: s as "succeeded" | "failed" | "needs_review" | "cancelled" })),
  );
  db.update(pluginRuns)
    .set({ status, updatedAt: sqlNow() })
    .where(eq(pluginRuns.id, runId))
    .run();
  return getRun(db, runId, workspaceId);
}

/** 只重试指定单元：其余页的状态与候选不变。 */
export async function retryUnit(
  db: Db,
  runId: string,
  workspaceId: string,
  dataDir: string,
  unitId: string,
) {
  getRun(db, runId, workspaceId);
  const leaseKey = `plugin-run:${runId}`;
  const owner = `pid-${process.pid}:${crypto.randomUUID()}`;
  const lease = acquireLease(db, { taskKey: leaseKey, owner, ttlMs: 30 * 60_000 });
  if (!lease.acquired) throw new PluginError("conflict", "该插件运行正在执行，请勿重复提交。");
  try {
    return await retryUnitLeased(db, runId, workspaceId, dataDir, unitId);
  } finally {
    releaseLease(db, leaseKey, owner);
  }
}

async function retryUnitLeased(
  db: Db,
  runId: string,
  workspaceId: string,
  dataDir: string,
  unitId: string,
) {
  const { run, units } = getRun(db, runId, workspaceId);
  if (run.status === "cancelled") throw new PluginError("conflict", "运行已取消。");
  if (run.outlineState !== "confirmed") throw new PluginError("invalid", "尚未确认大纲。");
  assertRunAuthorized(db, run, workspaceId);
  assertVersionMatches(run.pluginId, run.pluginVersion);
  const existing = units.filter((u) => u.unitId === unitId);
  const last = existing[existing.length - 1];
  if (last?.status === "needs_review") {
    throw new PluginError(
      "needs_review",
      "该页上次结果未知，需先核对外部请求再重试，不能直接重发。",
    );
  }
  const attemptNo = existing.length + 1;
  const outcome = await executeUnit(db, runId, unitId, dataDir, attemptNo);
  const latest = db.select().from(pluginRuns).where(eq(pluginRuns.id, runId)).get();
  if (latest?.status !== "cancelled") {
    const all = db.select().from(pluginUnits).where(eq(pluginUnits.runId, runId)).all();
    const latestByUnit = new Map<string, string>();
    for (const unit of all) latestByUnit.set(unit.unitId, unit.status);
    const status = summarizeRunStatus(
      [...latestByUnit.entries()].map(([unitId2, s]) => ({ unitId: unitId2, status: s })),
    );
    db.update(pluginRuns)
      .set({ status, updatedAt: sqlNow() })
      .where(eq(pluginRuns.id, runId))
      .run();
  }
  return { outcome, run: getRun(db, runId, workspaceId) };
}

export function cancelRun(db: Db, runId: string, workspaceId: string) {
  const { run } = getRun(db, runId, workspaceId);
  if (run.status === "succeeded") throw new PluginError("conflict", "已完成的运行不能取消。");
  db.update(pluginRuns)
    .set({ status: "cancelled", error: "作者已取消；晚到结果只登记不采用。", updatedAt: sqlNow() })
    .where(eq(pluginRuns.id, run.id))
    .run();
  return getRun(db, run.id, workspaceId);
}

/* ------------------------------------------------------------------ *
 * 采用 / 拒绝
 * ------------------------------------------------------------------ */

export interface AdoptInput {
  db: Db;
  runId: string;
  workspaceId: string;
  dataDir: string;
  /** 期望的草稿修订；与当前不一致时拒绝，避免覆盖作者改动 */
  expectedDraftRevision: number;
  unitIds?: string[];
  /** merge（默认，写入当前草稿）| branch（新建作品承接候选） */
  mode?: "merge" | "branch";
}

export function adoptRun(input: AdoptInput) {
  const { db } = input;
  const { run, units, candidates } = getRun(db, input.runId, input.workspaceId);
  if (run.status === "cancelled") throw new PluginError("conflict", "运行已取消，晚到结果不能采用。");
  if (run.status === "failed") throw new PluginError("conflict", "运行失败，没有可采用的候选。");
  if (run.status === "needs_review") {
    throw new PluginError("needs_review", "存在结果未知的页，先核对后再采用。");
  }
  assertRunAuthorized(db, run, input.workspaceId);

  const work = db
    .select()
    .from(contentWorks)
    .where(and(eq(contentWorks.id, run.workId), eq(contentWorks.workspaceId, input.workspaceId)))
    .get();
  if (!work) throw new PluginError("not_found", "作品不存在或不属于当前空间。");

  const targetUnits = input.unitIds && input.unitIds.length > 0 ? input.unitIds : units
    .filter((u) => u.status === "succeeded")
    .map((u) => u.unitId);
  const pick = candidates.filter(
    (c) => targetUnits.includes(c.unitId) && c.status === "pending" && c.kind === "image",
  );
  if (pick.length === 0) throw new PluginError("conflict", "没有待采用的候选。");

  const mode = input.mode ?? "branch";
  const now = sqlNow();
  const dir = runDir(input.dataDir, run.id);

  if (mode === "merge" && work.draftRevision !== input.expectedDraftRevision) {
    throw new PluginError(
      "conflict",
      `草稿已更新到修订 ${work.draftRevision}，与启动时的 ${input.expectedDraftRevision} 不一致；请比较后另建草稿分支或显式合并。`,
    );
  }

  const projectId = work.projectId;
  const assetDir = path.join(input.dataDir, "project-assets", projectId);
  fs.mkdirSync(assetDir, { recursive: true });

  const body = JSON.parse(work.draftBody || "{}") as {
    schemaVersion?: number;
    items?: Array<{ id: string; imageRef: string; caption: string }>;
    copy?: string;
  };
  const items = Array.isArray(body.items) ? [...body.items] : [];

  for (const candidate of pick.sort((a, b) => a.seq - b.seq)) {
    const source = path.join(dir, "output", candidate.relativePath);
    if (!fs.existsSync(source)) {
      throw new PluginError("invalid", `候选文件缺失：${candidate.relativePath}`);
    }
    // 文件名必须是完整 sha256 + 真实扩展名：项目图片接口按 64 位 hex + 扩展名校验引用格式
    const ext =
      candidate.mime === "image/jpeg" ? ".jpg" : candidate.mime === "image/webp" ? ".webp" : ".png";
    const targetName = `${candidate.sha256}${ext}`;
    fs.copyFileSync(source, path.join(assetDir, targetName));
    const captionCandidate = candidates.find(
      (c) => c.unitId === candidate.unitId && c.kind === "caption" && c.status === "pending",
    );
    const caption = captionCandidate
      ? fs.readFileSync(path.join(dir, "output", captionCandidate.relativePath), "utf8").trim()
      : "";
    const existingIndex = items.findIndex((item) => item.id === `plugin-${candidate.unitId}`);
    const item = {
      id: `plugin-${candidate.unitId}`,
      imageRef: `asset:${targetName}`,
      caption,
    };
    if (existingIndex >= 0) items[existingIndex] = item;
    else items.push(item);
  }

  const nextBody = JSON.stringify({ schemaVersion: 1, items, copy: body.copy ?? "" });
  const nextRevision = work.draftRevision + 1;

  let targetWorkId = work.id;
  let adoptedRevisionId: string = `rev-${nextRevision}`;

  db.transaction((tx) => {
    if (mode === "branch") {
      const branchId = newId("cwork");
      tx.insert(contentWorks)
        .values({
          id: branchId,
          projectId,
          workspaceId: input.workspaceId,
          form: work.form,
          title: `${work.title || "未命名作品"} · 插件候选`,
          draftBody: nextBody,
          draftRevision: 1,
          schemaVersion: 1,
        })
        .run();
      targetWorkId = branchId;
      adoptedRevisionId = `rev-1`;
    } else {
      tx.update(contentWorks)
        .set({ draftBody: nextBody, draftRevision: nextRevision, updatedAt: now })
        .where(eq(contentWorks.id, work.id))
        .run();
    }

    for (const image of pick) {
      tx.update(pluginCandidates)
        .set({ status: "adopted", adoptedRevisionId, adoptedAt: now, updatedAt: now })
        .where(eq(pluginCandidates.id, image.id))
        .run();
      tx.update(pluginCandidates)
        .set({ status: "adopted", adoptedRevisionId, adoptedAt: now, updatedAt: now })
        .where(
          and(
            eq(pluginCandidates.runId, run.id),
            eq(pluginCandidates.unitId, image.unitId),
            eq(pluginCandidates.kind, "caption"),
            eq(pluginCandidates.status, "pending"),
          ),
        )
        .run();
    }
  });

  return { workId: targetWorkId, mode, adopted: pick.length, revision: adoptedRevisionId };
}

export function rejectCandidates(
  db: Db,
  runId: string,
  workspaceId: string,
  unitIds?: string[],
) {
  const { run, candidates } = getRun(db, runId, workspaceId);
  const targets = unitIds && unitIds.length > 0 ? unitIds : candidates.map((c) => c.unitId);
  let count = 0;
  for (const candidate of candidates) {
    if (candidate.status !== "pending" || !targets.includes(candidate.unitId)) continue;
    db.update(pluginCandidates)
      .set({ status: "rejected", updatedAt: sqlNow() })
      .where(eq(pluginCandidates.id, candidate.id))
      .run();
    count += 1;
  }
  return { runId: run.id, rejected: count };
}

/* ------------------------------------------------------------------ *
 * 恢复与对账
 * ------------------------------------------------------------------ */

/**
 * 服务启动时调用：把停留在 running 的运行及单元标成待核对。
 * 不自动重发在途外部请求，避免重复计费（A15/A24）。
 */
export function recoverRuns(db: Db) {
  const now = sqlNow();
  const stuck = db
    .select()
    .from(pluginRuns)
    .where(eq(pluginRuns.status, "running"))
    .all();
  for (const run of stuck) {
    db.update(pluginRuns)
      .set({
        status: "needs_review",
        error: "服务重启时该运行仍在进行，结果未知；未自动重发。",
        updatedAt: now,
      })
      .where(eq(pluginRuns.id, run.id))
      .run();
    db.update(pluginUnits)
      .set({
        status: "needs_review",
        error: "服务重启时该单元仍在进行，结果未知；未自动重发。",
        updatedAt: now,
      })
      .where(and(eq(pluginUnits.runId, run.id), eq(pluginUnits.status, "running")))
      .run();
  }
  return { recovered: stuck.length };
}

/**
 * 外部任务回调/对账入口（A15/A16）：
 * - 校验 run/unit/idempotencyKey 映射；
 * - 重复回调幂等返回，不重复写入候选；
 * - 运行已取消时晚到结果隔离记为 rejected，不自动采用也不改回非取消状态。
 */
export function reconcileUnitCallback(input: {
  db: Db;
  runId: string;
  workspaceId: string;
  unitId: string;
  idempotencyKey: string;
  providerTaskId: string;
  status: "succeeded" | "failed";
  imagePath?: string;
  caption?: string;
  error?: string;
  dataDir: string;
}) {
  const { db } = input;
  const { run, units, candidates } = getRun(db, input.runId, input.workspaceId);
  const unit = units.find(
    (u) => u.unitId === input.unitId && u.idempotencyKey === input.idempotencyKey,
  );
  if (!unit) {
    throw new PluginError("not_found", "未找到匹配的单元或幂等键。");
  }
  if (unit.status === "succeeded" || unit.status === "failed" || unit.status === "cancelled") {
    return { duplicate: true, quarantined: unit.status === "cancelled", unitStatus: unit.status };
  }

  const now = sqlNow();
  const isCancelled = run.status === "cancelled";

  if (input.status === "failed") {
    db.update(pluginUnits)
      .set({
        status: isCancelled ? "cancelled" : "failed",
        providerTaskId: input.providerTaskId,
        error: input.error ?? "提供方返回失败",
        finishedAt: now,
        updatedAt: now,
      })
      .where(eq(pluginUnits.id, unit.id))
      .run();
    return { duplicate: false, quarantined: isCancelled, unitStatus: isCancelled ? "cancelled" : "failed" };
  }

  if (!input.imagePath) {
    throw new PluginError("invalid", "成功回调必须包含产出图片路径。");
  }
  const outputDir = path.join(runDir(input.dataDir, run.id), "output");
  const inspected = inspectImage(input.imagePath, outputDir);
  const seq = Number(input.unitId.replace("page-", "")) || 1;

  // 若已有同摘要候选，视为重复回调
  if (candidates.some((c) => c.unitId === input.unitId && c.kind === "image" && c.sha256 === inspected.sha256)) {
    return { duplicate: true, quarantined: isCancelled, unitStatus: unit.status };
  }

  const candStatus = isCancelled ? "rejected" : "pending";
  db.insert(pluginCandidates)
    .values({
      id: newId("pcand"),
      runId: run.id,
      unitId: input.unitId,
      kind: "image",
      seq,
      relativePath: path.basename(input.imagePath),
      sha256: inspected.sha256,
      bytes: inspected.bytes,
      mime: inspected.mime,
      status: candStatus,
    })
    .run();

  if (input.caption?.trim()) {
    const captionText = input.caption.trim();
    const captionName = `${input.unitId}.txt`;
    fs.writeFileSync(path.join(outputDir, captionName), captionText, "utf8");
    db.insert(pluginCandidates)
      .values({
        id: newId("pcand"),
        runId: run.id,
        unitId: input.unitId,
        kind: "caption",
        seq,
        relativePath: captionName,
        sha256: crypto.createHash("sha256").update(captionText).digest("hex"),
        bytes: Buffer.byteLength(captionText),
        mime: "text/plain",
        status: candStatus,
      })
      .run();
  }

  db.update(pluginUnits)
    .set({
      status: isCancelled ? "cancelled" : "succeeded",
      providerTaskId: input.providerTaskId,
      error: isCancelled ? "运行已取消，晚到结果已隔离登记且未自动采用。" : "",
      finishedAt: now,
      updatedAt: now,
    })
    .where(eq(pluginUnits.id, unit.id))
    .run();

  if (!isCancelled) {
    const allUnits = db.select().from(pluginUnits).where(eq(pluginUnits.runId, run.id)).all();
    const latestByUnit = new Map<string, string>();
    for (const u of allUnits) latestByUnit.set(u.unitId, u.status);
    const nextRunStatus = summarizeRunStatus(
      [...latestByUnit.entries()].map(([uId, s]) => ({ unitId: uId, status: s })),
    );
    db.update(pluginRuns)
      .set({ status: nextRunStatus, updatedAt: now })
      .where(eq(pluginRuns.id, run.id))
      .run();
  }

  return {
    duplicate: false,
    quarantined: isCancelled,
    unitStatus: isCancelled ? "cancelled" : "succeeded",
  };
}

/* ------------------------------------------------------------------ *
 * 未采用候选文件显式清理（附录 A.2）
 *
 * 边界：
 * - 绝不删除运行账本（plugin_runs / plugin_units）与 input/manifest.json；
 * - 绝不删除 status='adopted'、运行中/待核对任务或仍被草稿/定稿/包引用的文件；
 * - 仅清理终态运行里不再被引用的 output 图片候选文件。
 * ------------------------------------------------------------------ */

export interface PluginCandidateOrphanEntry {
  runId: string;
  candidateId: string;
  workId: string;
  unitId: string;
  relativePath: string;
  bytes: number;
  reason: string;
}

export interface PluginCandidateOrphanReport {
  totalFiles: number;
  protectedFiles: number;
  orphans: PluginCandidateOrphanEntry[];
}

const TERMINAL_RUN_STATUSES = new Set(["succeeded", "partial", "failed", "cancelled"]);

function collectReferencedSha256s(db: Db, workspaceId?: string): Set<string> {
  const refs = new Set<string>();
  const works = workspaceId
    ? db.select().from(contentWorks).where(eq(contentWorks.workspaceId, workspaceId)).all()
    : db.select().from(contentWorks).all();
  const workIds = new Set(works.map((w) => w.id));
  const shaRe = /asset:([a-f0-9]{64})\.(?:png|jpg|webp)/g;
  const scan = (raw: string | null | undefined) => {
    if (!raw) return;
    for (const m of raw.matchAll(shaRe)) {
      if (m[1]) refs.add(m[1]);
    }
  };
  for (const w of works) scan(w.draftBody);
  for (const rev of db.select().from(contentWorkRevisions).all()) {
    if (workIds.has(rev.workId)) scan(rev.body);
  }
  for (const pkg of db.select().from(contentWorkPackages).all()) {
    if (workIds.has(pkg.workId)) scan(pkg.manifest);
  }
  return refs;
}

function safeCandidateFilePath(dataDir: string, runId: string, relativePath: string): string | null {
  if (!relativePath || path.isAbsolute(relativePath)) return null;
  const base = path.resolve(runDir(dataDir, runId), "output");
  if (!fs.existsSync(base)) return null;
  const target = path.resolve(base, relativePath);
  if (!target.startsWith(base + path.sep) || !fs.existsSync(target)) return null;
  try {
    if (fs.lstatSync(target).isSymbolicLink()) return null;
    const realBase = fs.realpathSync(base);
    const realTarget = fs.realpathSync(target);
    if (!realTarget.startsWith(realBase + path.sep)) return null;
    if (!fs.statSync(realTarget).isFile()) return null;
    return realTarget;
  } catch {
    return null;
  }
}

export function inspectPluginCandidateOrphans(
  db: Db,
  opts: { dataDir: string; workspaceId?: string },
): PluginCandidateOrphanReport {
  const runs = opts.workspaceId
    ? db.select().from(pluginRuns).where(eq(pluginRuns.workspaceId, opts.workspaceId)).all()
    : db.select().from(pluginRuns).all();
  const referencedShas = collectReferencedSha256s(db, opts.workspaceId);
  const report: PluginCandidateOrphanReport = {
    totalFiles: 0,
    protectedFiles: 0,
    orphans: [],
  };

  for (const run of runs) {
    const units = db.select().from(pluginUnits).where(eq(pluginUnits.runId, run.id)).all();
    const hasPendingRecovery =
      !TERMINAL_RUN_STATUSES.has(run.status) ||
      units.some((u) => u.status === "running" || u.status === "needs_review");
    const cands = db.select().from(pluginCandidates).where(eq(pluginCandidates.runId, run.id)).all();

    for (const cand of cands) {
      if (cand.kind !== "image") continue;
      const file = safeCandidateFilePath(opts.dataDir, run.id, cand.relativePath);
      if (!file) continue;
      report.totalFiles += 1;

      if (hasPendingRecovery || cand.status === "adopted" || referencedShas.has(cand.sha256)) {
        report.protectedFiles += 1;
        continue;
      }

      let bytes = cand.bytes;
      try {
        bytes = fs.statSync(file).size;
      } catch {
        /* fallback to db bytes */
      }
      report.orphans.push({
        runId: run.id,
        candidateId: cand.id,
        workId: run.workId,
        unitId: cand.unitId,
        relativePath: cand.relativePath,
        bytes,
        reason: cand.status === "rejected" ? "已拒绝或隔离的候选" : "终态运行中未采用的候选",
      });
    }
  }

  return report;
}

export function prunePluginCandidateOrphans(
  db: Db,
  opts: { dataDir: string; workspaceId?: string; olderThanMs?: number },
): {
  deleted: PluginCandidateOrphanEntry[];
  skipped: PluginCandidateOrphanEntry[];
  report: PluginCandidateOrphanReport;
} {
  const report = inspectPluginCandidateOrphans(db, opts);
  const olderThanMs = opts.olderThanMs ?? 60 * 60 * 1000;
  const now = Date.now();
  const deleted: PluginCandidateOrphanEntry[] = [];
  const skipped: PluginCandidateOrphanEntry[] = [];

  for (const orphan of report.orphans) {
    const file = safeCandidateFilePath(opts.dataDir, orphan.runId, orphan.relativePath);
    if (!file) continue;
    let mtimeMs = 0;
    try {
      mtimeMs = fs.statSync(file).mtimeMs;
    } catch {
      continue;
    }
    if (now - mtimeMs < olderThanMs) {
      skipped.push({
        ...orphan,
        reason: `文件龄不足 ${Math.round(olderThanMs / 1000)} 秒，暂不清理`,
      });
      continue;
    }
    try {
      fs.unlinkSync(file);
      db.update(pluginCandidates)
        .set({ status: "rejected" })
        .where(and(eq(pluginCandidates.id, orphan.candidateId), eq(pluginCandidates.status, "pending")))
        .run();
      deleted.push(orphan);
    } catch {
      skipped.push({ ...orphan, reason: "删除失败，已保留" });
    }
  }

  return { deleted, skipped, report };
}
