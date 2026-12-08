import { accounts, assets, contentProjects, contentWorks, legacyContentLinks, platformAdaptations, type Db } from "@ws/db";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { workspaceIdForAccount } from "../specs.js";

function newId(prefix: string) {
  return `${prefix}_${crypto.randomUUID().slice(0, 10)}`;
}

export type AssetScope = {
  workspaceId?: string | null;
  projectId?: string | null;
  workId?: string | null;
  adaptationId?: string | null;
  accountId?: string | null;
};

/** 新关联必须同空间，且 project/work/adaptation 的归属链一致。 */
export function assertAssetScope(db: Db, scope: AssetScope): AssetScope {
  const workspaceId = scope.workspaceId ?? (scope.accountId ? workspaceIdForAccount(db, scope.accountId) : null);
  const projectId = scope.projectId ?? null;
  const workId = scope.workId ?? null;
  const adaptationId = scope.adaptationId ?? null;
  if (projectId) {
    const project = db.select().from(contentProjects).where(eq(contentProjects.id, projectId)).get();
    if (!project || (workspaceId && project.workspaceId !== workspaceId)) throw new Error("资产项目与工作空间不匹配");
    if (!workspaceId) throw new Error("关联项目必须指定工作空间");
  }
  if (workId) {
    const work = db.select().from(contentWorks).where(eq(contentWorks.id, workId)).get();
    if (!work || (workspaceId && work.workspaceId !== workspaceId) || (projectId && work.projectId !== projectId)) {
      throw new Error("资产作品与项目或工作空间不匹配");
    }
    if (!workspaceId) throw new Error("关联作品必须指定工作空间");
  }
  if (adaptationId) {
    const adaptation = db.select().from(platformAdaptations).where(eq(platformAdaptations.id, adaptationId)).get();
    if (!adaptation || (workspaceId && adaptation.workspaceId !== workspaceId) || (workId && adaptation.workId !== workId)) {
      throw new Error("资产适配与作品或工作空间不匹配");
    }
    if (!workspaceId) throw new Error("关联适配必须指定工作空间");
  }
  if (workspaceId && scope.accountId) {
    const account = db.select().from(accounts).where(eq(accounts.id, scope.accountId)).get();
    if (!account || workspaceIdForAccount(db, account.id) !== workspaceId) throw new Error("资产账号与工作空间不匹配");
  }
  return { workspaceId, projectId, workId, adaptationId, accountId: scope.accountId ?? null };
}

/** 旧 contentId 仅在显式桥接唯一时映射；其余保留原值，不自动猜关联。 */
export function resolveLegacyAssetScope(db: Db, legacyContentId?: string | null): AssetScope {
  if (!legacyContentId) return {};
  const link = db.select().from(legacyContentLinks).where(eq(legacyContentLinks.legacyContentId, legacyContentId)).all();
  if (link.length !== 1 || !link[0]!.projectId || !link[0]!.workId) return {};
  const work = db.select().from(contentWorks).where(eq(contentWorks.id, link[0]!.workId)).get();
  return work ? assertAssetScope(db, { workspaceId: work.workspaceId, projectId: link[0]!.projectId, workId: work.id }) : {};
}

export function listAssetsForLegacyContent(db: Db, contentId: string) {
  const scope = resolveLegacyAssetScope(db, contentId);
  if (!scope.workId) return [];
  return db.select().from(assets).where(eq(assets.workId, scope.workId)).all();
}

/**
 * 将历史绝对路径归一化为相对于 dataDir 的路径（用于恢复迁移与 /api/media/* 读取）：
 * - 已是相对路径时剥离前导 ./ 与 /；
 * - 若绝对路径落在 dataDir 内，转为相对路径；
 * - 若历史记录保存了生产绝对路径（.../data/assets/...），提取 assets/... 相对段。
 */
export function normalizeAssetRelativePath(storedPath: string, dataDir?: string): string {
  const trimmed = storedPath.trim();
  if (!trimmed) return "";
  if (!path.isAbsolute(trimmed)) {
    return trimmed.replace(/^\.\//, "").replace(/^\/+/, "");
  }
  const absTarget = path.resolve(trimmed);
  if (dataDir) {
    const absData = path.resolve(dataDir);
    if (absTarget.startsWith(absData + path.sep)) {
      return path.relative(absData, absTarget).split(path.sep).join("/");
    }
  }
  const normalized = absTarget.split(path.sep).join("/");
  const match = /(?:^|\/)data\/(assets\/.+)$/.exec(normalized);
  if (match?.[1]) return match[1];
  return trimmed;
}

/**
 * 解析资产实际物理路径：优先在当前 dataDir 内查找（保证备份恢复到独立目录后
 * 仍读取恢复目录内的文件而非旧生产目录），仅在测试夹具等独立临时路径场景回退原绝对路径。
 */
export function resolveAssetPath(dataDir: string, storedPath: string): string {
  const rel = normalizeAssetRelativePath(storedPath, dataDir);
  if (rel && !path.isAbsolute(rel)) {
    const absData = path.resolve(dataDir);
    const inDataDir = path.resolve(absData, rel);
    if (inDataDir.startsWith(absData + path.sep) && fs.existsSync(inDataDir)) {
      return inDataDir;
    }
  }
  if (path.isAbsolute(storedPath) && fs.existsSync(storedPath)) {
    return storedPath;
  }
  return path.isAbsolute(rel) ? rel : path.resolve(dataDir, rel);
}

/** 将恢复库中仍保存历史绝对路径且在目标 dataDir 存在对应文件的记录重写为相对路径。 */
export function rewriteAbsoluteAssetPaths(db: Db, dataDir: string): { rewritten: number } {
  const rows = db.select().from(assets).all();
  let rewritten = 0;
  for (const row of rows) {
    if (!path.isAbsolute(row.path)) continue;
    const rel = normalizeAssetRelativePath(row.path, dataDir);
    if (!rel || path.isAbsolute(rel)) continue;
    const target = path.resolve(dataDir, rel);
    if (!fs.existsSync(target)) continue;
    db.update(assets)
      .set({ path: rel, updatedAt: new Date().toISOString() })
      .where(eq(assets.id, row.id))
      .run();
    rewritten += 1;
  }
  return { rewritten };
}

export function registerUploadedImage(
  db: Db,
  opts: AssetScope & {
    /** 兼容旧调用：仅唯一显式桥接时写入新关联，否则原值留在 provenance。 */
    contentId?: string | null;
    dataDir: string;
    code: string;
    filename: string;
    bytes: Buffer;
    selected?: boolean;
    /** 对应分镜页，如 "P1" */
    page?: string | null;
  },
) {
  const sha256 = createHash("sha256").update(opts.bytes).digest("hex");
  const safe = opts.filename.replace(/[^\w.\u4e00-\u9fff-]+/g, "_");
  const destRel = path.join("assets", "uploads", opts.code, `${sha256.slice(0, 10)}_${safe}`);
  const destAbs = path.join(opts.dataDir, destRel);
  fs.mkdirSync(path.dirname(destAbs), { recursive: true });
  fs.writeFileSync(destAbs, opts.bytes);

  const id = newId("asset");
  const scope = assertAssetScope(db, { ...opts, ...resolveLegacyAssetScope(db, opts.contentId) });
  db.insert(assets)
    .values({
      id,
      ...scope,
      kind: "image",
      path: destRel,
      page: opts.page ?? null,
      sha256,
      provenance: JSON.stringify({ source: "upload", filename: opts.filename, legacyContentId: opts.contentId ?? null }),
      selected: opts.selected ?? true,
    })
    .run();
  return db.select().from(assets).where(eq(assets.id, id)).get()!;
}

/**
 * 登记一张「IP 形象」参考图：账号级资产，不属于任何一期内容。
 * 与内容图片的区别：不绑定作品/适配、kind 固定为 ip_ref，落在 assets/ip-ref/{账号}/ 下。
 * 同一账号内按 sha256 去重，重复上传直接复用已有记录（调用方据此提示「已添加过」）。
 */
export function registerIpRefImage(
  db: Db,
  opts: {
    accountId: string;
    accountSlug: string;
    dataDir: string;
    filename: string;
    bytes: Buffer;
  },
) {
  const sha256 = createHash("sha256").update(opts.bytes).digest("hex");
  const existing = db
    .select()
    .from(assets)
    .where(
      and(
        eq(assets.accountId, opts.accountId),
        eq(assets.kind, "ip_ref"),
        eq(assets.sha256, sha256),
      ),
    )
    .get();
  if (existing) return { asset: existing, reused: true };

  const safe = opts.filename.replace(/[^\w.\u4e00-\u9fff-]+/g, "_") || "upload.png";
  const destRel = path.join(
    "assets",
    "ip-ref",
    opts.accountSlug,
    `${sha256.slice(0, 10)}_${safe}`,
  );
  const destAbs = path.join(opts.dataDir, destRel);
  fs.mkdirSync(path.dirname(destAbs), { recursive: true });
  fs.writeFileSync(destAbs, opts.bytes);

  const id = newId("asset");
  const scope = assertAssetScope(db, { accountId: opts.accountId });
  db.insert(assets)
    .values({
      id,
      ...scope,
      kind: "ip_ref",
      path: destRel,
      sha256,
      provenance: JSON.stringify({ source: "ip-ref-upload", filename: opts.filename }),
      selected: true,
    })
    .run();
  return { asset: db.select().from(assets).where(eq(assets.id, id)).get()!, reused: false };
}

/**
 * 登记一张模型生成的图。与上传的区别只在目录、provenance 和 ai_generated：
 * `ai_generated=true` 供 AI 标识合规检查使用（01 §5.2 assets）。
 */
export function registerGeneratedImage(
  db: Db,
  opts: AssetScope & {
    /** 兼容旧调用：仅唯一显式桥接时写入新关联，否则原值留在 provenance。 */
    contentId?: string | null;
    dataDir: string;
    code: string;
    bytes: Buffer;
    ext: string;
    page: string | null;
    provenance: {
      modelId: string;
      prompt: string;
      promptArtifactId?: string;
      size: string;
      costUsd: number | null;
      usedFallback: boolean;
      latencyMs: number;
      note?: string;
      attempt?: number;
      /** 视觉基准来源：spec=账号 design 规范，fallback=内置基线 */
      visualAnchor?: "spec" | "fallback";
      visualAnchorSpecVersion?: number | null;
      /** 本次实际传给模型生图接口的参考图张数 */
      referenceCount?: number;
      /** 参考图读取异常说明（文件缺失、超过体积上限等） */
      referenceNote?: string;
      /** 公众号封面专用：合成进去的标题 */
      coverTitle?: string;
      /** 公众号封面专用：标题上方的小字（期次 / 栏目） */
      coverKicker?: string;
      /** 公众号封面专用：标题排版位置 */
      coverLayout?: "left" | "bottom";
      /** 公众号封面专用：未合成的底图相对路径（改标题重排时复用，不重新出图） */
      coverBasePath?: string;
      coverWidth?: number;
      coverHeight?: number;
      /** 公众号封面专用：底图原始字节数 */
      coverSourceBytes?: number;
    };
    selected?: boolean;
  },
) {
  const sha256 = createHash("sha256").update(opts.bytes).digest("hex");
  const destRel = path.join(
    "assets",
    "generated",
    opts.code,
    `${sha256.slice(0, 10)}${opts.ext}`,
  );
  const destAbs = path.join(opts.dataDir, destRel);
  fs.mkdirSync(path.dirname(destAbs), { recursive: true });
  fs.writeFileSync(destAbs, opts.bytes);

  const id = newId("asset");
  const scope = assertAssetScope(db, { ...opts, ...resolveLegacyAssetScope(db, opts.contentId) });
  db.insert(assets)
    .values({
      id,
      ...scope,
      kind: "image",
      path: destRel,
      page: opts.page,
      sha256,
      provenance: JSON.stringify({ source: "generate", ...opts.provenance, legacyContentId: opts.contentId ?? null }),
      aiGenerated: true,
      selected: opts.selected ?? false,
    })
    .run();
  return db.select().from(assets).where(eq(assets.id, id)).get()!;
}

/** 把核字结果写进该图的 provenance，供质检和界面读取。 */
export function setAssetTextCheck(
  db: Db,
  assetId: string,
  check: {
    ok: boolean;
    modelId: string;
    summary: string;
    issues: Array<{ expected: string; actual: string; kind: string; detail: string }>;
    /** 不阻断发布的提示项（如画面里多出的文字） */
    warnings?: Array<{ expected: string; actual: string; kind: string; detail: string }>;
    checkedAt: string;
  },
) {
  const row = db.select().from(assets).where(eq(assets.id, assetId)).get();
  if (!row) throw new Error("图片不存在");
  let prov: Record<string, unknown> = {};
  try {
    prov = JSON.parse(row.provenance) as Record<string, unknown>;
  } catch {
    prov = {};
  }
  db.update(assets)
    .set({
      provenance: JSON.stringify({ ...prov, textCheck: check }),
      updatedAt: new Date().toISOString(),
    })
    .where(eq(assets.id, assetId))
    .run();
}

/**
 * 选中/取消一张图。
 *
 * 「每页只能选一张」是发布包的硬前提：同一页选两张，导出会把两张都复制进去，
 * 成品直接出现重复图。所以选中某张时，先把同一期、同一页的其他图取消选中。
 * 未标页码的图不参与互斥（发布时排在最后）。
 */
export function setAssetSelected(db: Db, assetId: string, selected: boolean) {
  const row = db.select().from(assets).where(eq(assets.id, assetId)).get();
  const nowIso = new Date().toISOString();

  if (selected && row?.page && row.workId) {
    db.update(assets)
      .set({ selected: false, updatedAt: nowIso })
      .where(
        and(
          eq(assets.workId, row.workId),
          eq(assets.page, row.page),
          eq(assets.kind, "image"),
          eq(assets.selected, true),
        ),
      )
      .run();
  }

  db.update(assets)
    .set({ selected, updatedAt: nowIso })
    .where(eq(assets.id, assetId))
    .run();
}

export function setAssetPage(db: Db, assetId: string, page: string | null) {
  db.update(assets)
    .set({ page, updatedAt: new Date().toISOString() })
    .where(eq(assets.id, assetId))
    .run();
}

type OrderableAsset = { page: string | null; createdAt: string; path: string };

/**
 * 按分镜页顺序排已选图片。同一页多张按创建时间；没标页码的排最后。
 * 返回排好的列表和问题清单（缺页、重复、未标页码），供发布清单提示。
 */
export function orderAssetsByStoryboard<T extends OrderableAsset>(
  selected: T[],
  pageOrder: string[],
): { ordered: T[]; missingPages: string[]; duplicatePages: string[]; unassigned: number } {
  const rank = new Map(pageOrder.map((p, i) => [p, i]));
  const byTime = (a: T, b: T) =>
    a.createdAt.localeCompare(b.createdAt) || a.path.localeCompare(b.path);
  const withPage = selected.filter((a) => a.page != null && rank.has(a.page));
  const without = selected.filter((a) => a.page == null || !rank.has(a.page));
  withPage.sort((a, b) => rank.get(a.page!)! - rank.get(b.page!)! || byTime(a, b));
  without.sort(byTime);

  const counts = new Map<string, number>();
  for (const a of withPage) counts.set(a.page!, (counts.get(a.page!) ?? 0) + 1);
  // 有分镜时才谈得上缺页
  const missingPages = pageOrder.length ? pageOrder.filter((p) => !counts.has(p)) : [];
  const duplicatePages = [...counts.entries()].filter(([, n]) => n > 1).map(([p]) => p);

  return {
    ordered: [...withPage, ...without],
    missingPages,
    duplicatePages,
    unassigned: without.length,
  };
}
