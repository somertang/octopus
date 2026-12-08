/**
 * 平台适配（docs/36 S4）
 *
 * 边界：
 * - 适配稿引用确定的母稿版本，只写目标副本，不改母稿；
 * - 规则必须带核验状态：未核实的规则可以导出通用适配包，但不得宣称「可投」；
 * - 缺少必需产物时明确列出缺项，不伪造成片。
 */
import type { Db } from "@ws/db";
import {
  accounts,
  contentWorkRevisions,
  contentWorks,
  platformAdaptations,
  platformRules,
  workspaces,
} from "@ws/db";
import { ZipArchive } from "archiver";
import { and, desc, eq } from "drizzle-orm";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { renderWorkBody, markdownToHtml, type WorkForm } from "./projects.js";
import { assertProjectsEntryEnabled } from "./projects.js";
import { checkTextCompliance } from "./kernel/rules.js";

export type PlatformRuleStatus = "verified" | "unverified" | "unsupported";

export const ADAPTATION_PLATFORM_LABELS: Record<string, string> = {
  xhs: "小红书",
  wechat_mp: "微信公众号",
  douyin: "抖音",
  toutiao: "今日头条",
};

export class AdaptationError extends Error {
  code: "not_found" | "forbidden" | "conflict" | "invalid";
  constructor(code: AdaptationError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

function newId(prefix: string) {
  return `${prefix}_${crypto.randomUUID().slice(0, 9)}`;
}

function sha256(text: string) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

function sqlNow() {
  return new Date().toISOString().replace("T", " ").slice(0, 19);
}

function escapeHtml(text: string) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/* ------------------------------------------------------------------ *
 * 规则登记
 * ------------------------------------------------------------------ */

export interface UpsertRuleInput {
  platform: string;
  contentType: string;
  accountCondition?: string;
  requiredOutputs?: string[];
  requiredFields?: string[];
  constraints?: Record<string, unknown>;
  status?: PlatformRuleStatus;
  source?: string;
  verifiedAt?: string | null;
  version?: string;
}

export function upsertPlatformRule(db: Db, input: UpsertRuleInput) {
  const version = input.version ?? "v0";
  const existing = db
    .select()
    .from(platformRules)
    .where(
      and(
        eq(platformRules.platform, input.platform),
        eq(platformRules.contentType, input.contentType),
        eq(platformRules.version, version),
      ),
    )
    .get();
  const values = {
    platform: input.platform,
    contentType: input.contentType,
    accountCondition: input.accountCondition ?? "",
    requiredOutputs: JSON.stringify(input.requiredOutputs ?? []),
    requiredFields: JSON.stringify(input.requiredFields ?? []),
    constraints: JSON.stringify(input.constraints ?? {}),
    status: input.status ?? "unverified",
    source: input.source ?? "待核验",
    verifiedAt: input.verifiedAt ?? null,
    version,
    updatedAt: sqlNow(),
  };
  if (existing) {
    db.update(platformRules).set(values).where(eq(platformRules.id, existing.id)).run();
    return db.select().from(platformRules).where(eq(platformRules.id, existing.id)).get()!;
  }
  const id = newId("prule");
  db.insert(platformRules).values({ id, ...values }).run();
  return db.select().from(platformRules).where(eq(platformRules.id, id)).get()!;
}

export function listPlatformRules(db: Db) {
  return db.select().from(platformRules).orderBy(desc(platformRules.updatedAt)).all();
}

/**
 * 首版基线规则：
 * - 微信两条来自官方「新增草稿」文档，字段与长度限制可逐条核对，标 verified；
 * - 小红书没有公开的发布接口文档，只有第三方实现，标 unverified 并写明来源。
 */
const DEFAULT_RULES: UpsertRuleInput[] = [
  {
    platform: "wechat_mp",
    contentType: "图文（news）",
    version: "v2026-12-04",
    requiredOutputs: ["content", "thumb_media_id"],
    requiredFields: ["title", "content"],
    constraints: {
      titleMaxChars: 32,
      authorMaxChars: 16,
      digestMaxChars: 120,
      digestDefaultChars: 54,
      contentMaxChars: 20000,
      contentMaxBytes: 1048576,
      contentSourceUrlMaxBytes: 1024,
      imagesMustBeHostedAsset: true,
    },
    status: "verified",
    source:
      "微信开放文档「新增草稿」https://developers.weixin.qq.com/doc/subscription/api/draftbox/draftmanage/api_draft_add.html（文档最后编辑 2026-07-14，读取 2026-12-04）",
    verifiedAt: "2026-12-04",
  },
  {
    platform: "wechat_mp",
    contentType: "图片消息（newspic）",
    version: "v2026-12-04",
    requiredOutputs: ["image_list"],
    requiredFields: ["title", "image_list"],
    constraints: { imageListMax: 20, firstImageIsCover: true, productMax: 50, imagesMustBeHostedAsset: true },
    status: "verified",
    source:
      "微信开放文档「新增草稿」newspic 分支 https://developers.weixin.qq.com/doc/subscription/api/draftbox/draftmanage/api_draft_add.html（读取 2026-12-04）",
    verifiedAt: "2026-12-04",
  },
  {
    platform: "xhs",
    contentType: "图文笔记",
    version: "v2026-12-04",
    requiredOutputs: ["images"],
    requiredFields: ["title", "content"],
    constraints: {
      titleMaxChars: 20,
      contentMaxChars: 1000,
      imagesMin: 1,
      scheduleHoursMin: 1,
      scheduleHoursMax: 336,
      visibility: ["公开可见", "仅自己可见", "仅互关好友可见"],
    },
    status: "unverified",
    source:
      "第三方 xiaohongshu-mcp README「小红书基础运营知识」（2026-12-04 读取，非官方）；需在创作者后台核对",
    verifiedAt: null,
  },
];

export function ensureDefaultRules(db: Db) {
  const count = db.select().from(platformRules).all().length;
  if (count > 0) return { created: 0 };
  for (const seed of DEFAULT_RULES) upsertPlatformRule(db, seed);
  return { created: DEFAULT_RULES.length };
}

/* ------------------------------------------------------------------ *
 * 适配稿
 * ------------------------------------------------------------------ */

function getWorkRow(db: Db, workId: string, workspaceId: string) {
  const work = db
    .select()
    .from(contentWorks)
    .where(and(eq(contentWorks.id, workId), eq(contentWorks.workspaceId, workspaceId)))
    .get();
  if (!work) throw new AdaptationError("not_found", "作品不存在或不属于当前空间。");
  return work;
}

export function listAdaptations(db: Db, workId: string, workspaceId: string) {
  getWorkRow(db, workId, workspaceId);
  return db
    .select()
    .from(platformAdaptations)
    .where(eq(platformAdaptations.workId, workId))
    .orderBy(desc(platformAdaptations.createdAt))
    .all();
}

export type AccountConditionStatus = "satisfied" | "unsatisfied" | "unknown";

export interface AdaptationReadiness {
  ruleStatus: PlatformRuleStatus;
  accountStatus: AccountConditionStatus;
  accountMessage: string;
  missing: string[];
  warnings: string[];
  reasons: string[];
  publishable: false;
  readyForManualSubmit: boolean;
}

/**
 * 综合判断适配稿在「规则核验 / 账号条件 / 所需产物」三个维度的就绪状态（A04）：
 * - 未核实规则、账号条件不满足/未知、或只含脚本/台本缺少音视频成片时，分别给出明确原因；
 * - 即使未就绪仍允许导出通用适配包或制作包，但绝不显示可投或发起平台提交。
 */
export function evaluateAdaptationReadiness(
  db: Db,
  adaptation: typeof platformAdaptations.$inferSelect,
  rule: typeof platformRules.$inferSelect,
): AdaptationReadiness {
  const ruleStatus = rule.status as PlatformRuleStatus;
  const requiredOutputs = parseJson<string[]>(rule.requiredOutputs, []);
  const reasons: string[] = [];
  const missing: string[] = [];

  if (ruleStatus === "unsupported") {
    reasons.push("该投稿类型明确不支持通过当前适配路径交付。");
  } else if (ruleStatus !== "verified") {
    reasons.push("规则未核实：尚未取得官方核验依据，仅可导出通用适配包，不能宣称平台可投。");
  }

  let accountStatus: AccountConditionStatus = "unknown";
  let accountMessage = "未选择目标账号，账号条件未知。";
  if (adaptation.accountId) {
    const acct = db.select().from(accounts).where(eq(accounts.id, adaptation.accountId)).get();
    if (!acct || acct.workspaceId !== adaptation.workspaceId) {
      accountStatus = "unsatisfied";
      accountMessage = "目标账号已解绑或不属于当前空间，请重新绑定后再评估。";
    } else if (acct.status !== "active") {
      accountStatus = "unsatisfied";
      accountMessage = `目标账号「${acct.name}」已停用，不满足投稿账号条件。`;
    } else if (acct.platform !== rule.platform) {
      accountStatus = "unsatisfied";
      accountMessage = `目标账号平台（${acct.platform}）与规则目标平台（${rule.platform}）不一致。`;
    } else if (rule.accountCondition.trim()) {
      const cond = rule.accountCondition.trim();
      if (acct.description?.includes("不满足") || (cond.includes("绑定") && !acct.platformUserId)) {
        accountStatus = "unsatisfied";
        accountMessage = `目标账号「${acct.name}」未满足账号条件：${cond}`;
      } else if (acct.description?.includes(cond) || (cond === "已绑定" && acct.platformUserId)) {
        accountStatus = "satisfied";
        accountMessage = `账号「${acct.name}」满足条件：${cond}`;
      } else {
        accountStatus = "unknown";
        accountMessage = `账号「${acct.name}」是否满足「${cond}」当前未知，需在平台后台核对。`;
      }
    } else {
      accountStatus = "satisfied";
      accountMessage = `目标账号「${acct.name}」状态正常。`;
    }
  } else if (rule.accountCondition.trim()) {
    accountStatus = "unsatisfied";
    accountMessage = `未选择目标账号，无法满足账号条件：${rule.accountCondition.trim()}`;
  }

  if (accountStatus !== "satisfied") {
    reasons.push(accountMessage);
  }

  if (requiredOutputs.includes("video_file")) {
    missing.push("此投稿类型需要可播放视频，当前只有脚本或图文");
  }
  if (requiredOutputs.includes("audio_file")) {
    missing.push("此投稿类型需要可播放音频，当前只有台本");
  }
  const constraints = parseJson<Record<string, unknown>>(rule.constraints, {});
  const compliance = checkTextCompliance({
    title: adaptation.title,
    summary: adaptation.summary,
    body: adaptation.body,
    platform: rule.platform,
    constraints,
  });
  missing.push(...compliance.errors);
  reasons.push(...missing);

  const readyForManualSubmit =
    ruleStatus === "verified" && accountStatus === "satisfied" && missing.length === 0;

  return {
    ruleStatus,
    accountStatus,
    accountMessage,
    missing,
    warnings: compliance.warnings,
    reasons,
    publishable: false,
    readyForManualSubmit,
  };
}

export function createAdaptation(
  db: Db,
  opts: {
    workspaceId: string;
    workId: string;
    revisionId: string;
    ruleId: string;
    accountId?: string | null;
  },
) {
  assertProjectsEntryEnabled(db, opts.workspaceId);
  const work = getWorkRow(db, opts.workId, opts.workspaceId);
  const revision = db
    .select()
    .from(contentWorkRevisions)
    .where(and(eq(contentWorkRevisions.id, opts.revisionId), eq(contentWorkRevisions.workId, work.id)))
    .get();
  if (!revision) throw new AdaptationError("not_found", "母稿版本不存在或不属于该作品。");

  const rule = db.select().from(platformRules).where(eq(platformRules.id, opts.ruleId)).get();
  if (!rule) throw new AdaptationError("not_found", "适配规则不存在。");

  if (opts.accountId) {
    const acct = db.select().from(accounts).where(eq(accounts.id, opts.accountId)).get();
    if (!acct || acct.workspaceId !== opts.workspaceId) {
      throw new AdaptationError("forbidden", "所选目标账号不存在或不属于当前空间。");
    }
  }

  const body = parseJson<Record<string, unknown>>(revision.body, {});
  const rendered = renderWorkBody(work.form as WorkForm, revision.title, body);

  const id = newId("padapt");
  db.insert(platformAdaptations)
    .values({
      id,
      workspaceId: opts.workspaceId,
      workId: work.id,
      revisionId: revision.id,
      ruleId: rule.id,
      platform: rule.platform,
      contentType: rule.contentType,
      accountId: opts.accountId ?? null,
      title: revision.title,
      summary: "",
      body: rendered.markdown,
      tags: "[]",
      mediaRefs: "[]",
      status: "draft",
    })
    .run();
  return getAdaptation(db, id, opts.workspaceId);
}

export function getAdaptation(db: Db, adaptationId: string, workspaceId: string) {
  const row = db
    .select()
    .from(platformAdaptations)
    .where(
      and(
        eq(platformAdaptations.id, adaptationId),
        eq(platformAdaptations.workspaceId, workspaceId),
      ),
    )
    .get();
  if (!row) throw new AdaptationError("not_found", "适配稿不存在或不属于当前空间。");
  const rule = db.select().from(platformRules).where(eq(platformRules.id, row.ruleId)).get()!;
  const readiness = evaluateAdaptationReadiness(db, row, rule);
  return { adaptation: row, rule, readiness };
}

export function updateAdaptation(
  db: Db,
  opts: {
    adaptationId: string;
    workspaceId: string;
    title?: string;
    summary?: string;
    body?: string;
    tags?: string[];
    mediaRefs?: string[];
    /** 目标账号；显式传 null 表示改为「不指定账号（条件未知）」 */
    accountId?: string | null;
  },
) {
  assertProjectsEntryEnabled(db, opts.workspaceId);
  const { adaptation } = getAdaptation(db, opts.adaptationId, opts.workspaceId);
  if (adaptation.status === "confirmed") {
    throw new AdaptationError("conflict", "已确认的适配稿不能直接改写；请新建一份。");
  }
  const accountId =
    opts.accountId === undefined ? adaptation.accountId : opts.accountId?.trim() || null;
  if (accountId) {
    const acct = db.select().from(accounts).where(eq(accounts.id, accountId)).get();
    if (!acct || acct.workspaceId !== adaptation.workspaceId) {
      throw new AdaptationError("invalid", "目标账号不存在或不属于当前空间。");
    }
  }
  db.update(platformAdaptations)
    .set({
      title: opts.title ?? adaptation.title,
      summary: opts.summary ?? adaptation.summary,
      body: opts.body ?? adaptation.body,
      tags: opts.tags ? JSON.stringify(opts.tags) : adaptation.tags,
      mediaRefs: opts.mediaRefs ? JSON.stringify(opts.mediaRefs) : adaptation.mediaRefs,
      accountId,
      updatedAt: sqlNow(),
    })
    .where(eq(platformAdaptations.id, adaptation.id))
    .run();
  return getAdaptation(db, adaptation.id, opts.workspaceId);
}

/** 确认：冻结适配稿内容，后续导出只认确认版。 */
export function confirmAdaptation(db: Db, adaptationId: string, workspaceId: string) {
  assertProjectsEntryEnabled(db, workspaceId);
  const { adaptation } = getAdaptation(db, adaptationId, workspaceId);
  if (!adaptation.title.trim()) throw new AdaptationError("invalid", "适配稿标题不能为空。");
  if (!adaptation.body.trim()) throw new AdaptationError("invalid", "适配稿正文不能为空。");
  db.update(platformAdaptations)
    .set({ status: "confirmed", updatedAt: sqlNow() })
    .where(eq(platformAdaptations.id, adaptation.id))
    .run();
  return getAdaptation(db, adaptation.id, workspaceId);
}

/* ------------------------------------------------------------------ *
 * 适配包
 * ------------------------------------------------------------------ */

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
 * 复用旧适配包前读取其 manifest：
 * - formatVersion<2 的旧包未打包图片，必须失效重建；
 * - 读回 missing/reasons/readyForManualSubmit，保证复用提示与首次导出一致。
 */
function readReusableAdaptationManifest(packagePath: string): {
  reusable: boolean;
  missing?: string[];
  reasons?: string[];
  readyForManualSubmit?: boolean;
  packagedImages?: string[];
} {
  const manifestPath = path.join(path.dirname(packagePath), "files", "manifest.json");
  if (!fs.existsSync(manifestPath)) return { reusable: false };
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      formatVersion?: number;
      missing?: unknown;
      reasons?: unknown;
      readyForManualSubmit?: unknown;
      packagedImages?: unknown;
    };
    if ((parsed.formatVersion ?? 1) < 2) return { reusable: false };
    const strings = (value: unknown): string[] | undefined =>
      Array.isArray(value)
        ? value.filter((item): item is string => typeof item === "string")
        : undefined;
    return {
      reusable: true,
      missing: strings(parsed.missing),
      reasons: strings(parsed.reasons),
      readyForManualSubmit:
        typeof parsed.readyForManualSubmit === "boolean" ? parsed.readyForManualSubmit : undefined,
      packagedImages: strings(parsed.packagedImages),
    };
  } catch {
    return { reusable: false };
  }
}

export interface AdaptationExportResult {
  packageId: string;
  fileName: string;
  filePath: string;
  reused: boolean;
  /** 未核实的规则只导出通用适配包，界面不得宣称可投 */
  ruleStatus: PlatformRuleStatus;
  accountStatus: AccountConditionStatus;
  accountMessage: string;
  missing: string[];
  reasons: string[];
  publishable: false;
  readyForManualSubmit: boolean;
  /** 实际打进包的图片（包内相对路径）；图文适配非空，便于界面明确告知是否带图 */
  packagedImages: string[];
}

export async function exportAdaptationPackage(
  db: Db,
  opts: { adaptationId: string; workspaceId: string; dataDir: string },
): Promise<AdaptationExportResult> {
  const { adaptation, rule, readiness } = getAdaptation(db, opts.adaptationId, opts.workspaceId);
  if (adaptation.status !== "confirmed") {
    throw new AdaptationError("invalid", "只有已确认的适配稿可以导出。");
  }
  const work = getWorkRow(db, adaptation.workId, opts.workspaceId);
  const revision = db
    .select()
    .from(contentWorkRevisions)
    .where(eq(contentWorkRevisions.id, adaptation.revisionId))
    .get();
  if (!revision) throw new AdaptationError("not_found", "母稿版本不存在。");

  if (adaptation.packageId && adaptation.packagePath && fs.existsSync(adaptation.packagePath)) {
    const cached = readReusableAdaptationManifest(adaptation.packagePath);
    if (cached.reusable) {
      return {
        packageId: adaptation.packageId,
        fileName: path.basename(adaptation.packagePath),
        filePath: adaptation.packagePath,
        reused: true,
        ruleStatus: readiness.ruleStatus,
        accountStatus: readiness.accountStatus,
        accountMessage: readiness.accountMessage,
        missing: cached.missing ?? readiness.missing,
        reasons: cached.reasons ?? readiness.reasons,
        publishable: false,
        readyForManualSubmit: cached.readyForManualSubmit ?? readiness.readyForManualSubmit,
        packagedImages: cached.packagedImages ?? [],
      };
    }
    // 旧版适配包未打包图片：不复用，继续走下面的重建流程覆盖登记。
  }

  const packageId = newId("apkg");
  const adaptationRoot = path.join(opts.dataDir, "adaptation-exports", adaptation.id);
  const dir = path.join(adaptationRoot, packageId);
  const tmpDir = path.join(adaptationRoot, `.tmp-${packageId}`);
  const filesDir = path.join(tmpDir, "files");
  const platformLabel = ADAPTATION_PLATFORM_LABELS[adaptation.platform] ?? adaptation.platform;
  const fileName = `${platformLabel}-${adaptation.contentType}-v${revision.revisionNo}-适配包.zip`;
  const tmpFilePath = path.join(tmpDir, fileName);
  const filePath = path.join(dir, fileName);

  try {
    fs.mkdirSync(filesDir, { recursive: true });
    const files: Array<{ path: string; sha256: string }> = [];
    const write = (name: string, content: string) => {
      fs.writeFileSync(path.join(filesDir, name), content, "utf8");
      files.push({ path: name, sha256: sha256(content) });
    };

    /**
     * 图文适配包必须带图：适配稿正文里的 `asset:<sha256>.<ext>` 引用与通用作品包同源，
     * 存在 dataDir/project-assets/{projectId}/ 下。这里复制进包内 images/ 并把引用改写为
     * 包内相对路径；缺失的图片明确记入 missing，不静默产出「正文引用了不存在的图」的残包。
     */
    const ASSET_REF = /asset:([a-f0-9]{64}\.(?:png|jpg|webp))/g;
    const imageSourceDir = path.join(opts.dataDir, "project-assets", work.projectId);
    const missingImages: string[] = [];
    const packagedImages: string[] = [];
    let imageSeq = 0;
    const adaptationBody = adaptation.body.replace(ASSET_REF, (whole, imageFile: string) => {
      imageSeq += 1;
      const source = path.join(imageSourceDir, imageFile);
      if (!fs.existsSync(source)) {
        missingImages.push(`适配稿第 ${imageSeq} 张图片缺失（${whole}）`);
        return whole;
      }
      const target = `images/${String(imageSeq).padStart(2, "0")}-${imageFile}`;
      if (!files.some((f) => f.path === target)) {
        fs.mkdirSync(path.join(filesDir, "images"), { recursive: true });
        fs.copyFileSync(source, path.join(filesDir, target));
        files.push({ path: target, sha256: sha256(fs.readFileSync(source).toString("base64")) });
        packagedImages.push(target);
      }
      return target;
    });

    const exportMissing = [...readiness.missing, ...missingImages];
    const exportReasons = [...readiness.reasons, ...missingImages];
    // 仅当正文里有 asset 引用却没打包成功时才否决；纯文字作品无图片引用，不受影响。
    const exportReady = readiness.readyForManualSubmit && missingImages.length === 0;

    const bodyMd = adaptation.summary.trim()
      ? `# ${adaptation.title}\n\n> ${adaptation.summary}\n\n${adaptationBody}`
      : `# ${adaptation.title}\n\n${adaptationBody}`;
    write("adaptation.md", bodyMd);
    write(
      "adaptation.txt",
      bodyMd.replace(/^#{1,6}\s+/gm, "").replace(/[*_`>]/g, "").replace(/\n{3,}/g, "\n\n").trim(),
    );
    write(
      "index.html",
      `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(
        adaptation.title,
      )}</title><style>body{font-family:system-ui,-apple-system,"PingFang SC",sans-serif;max-width:760px;margin:40px auto;padding:0 20px;line-height:1.75;color:#1f2937}blockquote{border-left:3px solid #c7d2fe;margin:16px 0;padding:4px 16px;color:#4b5563}</style></head><body>${markdownToHtml(
        bodyMd,
      )}</body></html>`,
    );

    const manifest = {
      purpose: "adaptation",
      formatVersion: 2,
      platform: adaptation.platform,
      platformLabel,
      contentType: adaptation.contentType,
      accountId: adaptation.accountId,
      accountStatus: readiness.accountStatus,
      accountMessage: readiness.accountMessage,
      ruleId: rule.id,
      ruleVersion: rule.version,
      ruleStatus: rule.status,
      ruleSource: rule.source,
      ruleVerifiedAt: rule.verifiedAt,
      master: {
        workId: work.id,
        form: work.form,
        revisionId: revision.id,
        revisionNo: revision.revisionNo,
        frozenAt: revision.createdAt,
        contentHash: revision.contentHash,
      },
      title: adaptation.title,
      summary: adaptation.summary,
      tags: parseJson<string[]>(adaptation.tags, []),
      mediaRefs: parseJson<string[]>(adaptation.mediaRefs, []),
      /** 实际打进包的图片（包内相对路径）；图文适配时非空 */
      packagedImages,
      files,
      missing: exportMissing,
      reasons: exportReasons,
      readyForManualSubmit: exportReady,
      publishable: false,
      note:
        exportReady
          ? "已按核验规则与账号状态生成适配包；首期不自动提交发布。"
          : `不可宣称平台可投：${exportReasons.join("；")}`,
    };
    write("manifest.json", JSON.stringify(manifest, null, 2));

    await createZip(filesDir, tmpFilePath);
    if (!fs.existsSync(tmpFilePath)) {
      throw new Error("适配包 ZIP 构建失败：临时产物缺失");
    }
    fs.renameSync(tmpDir, dir);
    if (!fs.existsSync(filePath)) {
      throw new Error("适配包发布失败：目标 ZIP 不存在");
    }
    db.update(platformAdaptations)
      .set({ packageId, packagePath: filePath, updatedAt: sqlNow() })
      .where(eq(platformAdaptations.id, adaptation.id))
      .run();

    return {
      packageId,
      fileName,
      filePath,
      reused: false,
      ruleStatus: readiness.ruleStatus,
      accountStatus: readiness.accountStatus,
      accountMessage: readiness.accountMessage,
      missing: exportMissing,
      reasons: exportReasons,
      publishable: false,
      readyForManualSubmit: exportReady,
      packagedImages,
    };
  } catch (err) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw new AdaptationError(
      "invalid",
      `适配包导出失败：${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/** 启动时清理异常退出遗留的 .tmp-* 适配包临时构建目录，不动既有成功包。 */
export function reconcileAdaptationPackages(dataDir: string) {
  let cleanedTempDirs = 0;
  const root = path.join(dataDir, "adaptation-exports");
  if (!fs.existsSync(root)) return { cleanedTempDirs };

  for (const adaptEntry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!adaptEntry.isDirectory()) continue;
    const adaptDir = path.join(root, adaptEntry.name);
    for (const pkgEntry of fs.readdirSync(adaptDir, { withFileTypes: true })) {
      if (!pkgEntry.isDirectory()) continue;
      if (pkgEntry.name.startsWith(".tmp-")) {
        fs.rmSync(path.join(adaptDir, pkgEntry.name), { recursive: true, force: true });
        cleanedTempDirs += 1;
      }
    }
  }
  return { cleanedTempDirs };
}

export function getAdaptationPackage(
  db: Db,
  adaptationId: string,
  workspaceId: string,
) {
  const { adaptation } = getAdaptation(db, adaptationId, workspaceId);
  if (!adaptation.packagePath || !fs.existsSync(adaptation.packagePath)) {
    throw new AdaptationError("not_found", "适配包文件不存在或尚未生成。");
  }
  return {
    filePath: adaptation.packagePath,
    fileName: path.basename(adaptation.packagePath),
  };
}

export function adaptationDiff(
  db: Db,
  adaptationId: string,
  workspaceId: string,
) {
  const { adaptation } = getAdaptation(db, adaptationId, workspaceId);
  const revision = db
    .select()
    .from(contentWorkRevisions)
    .where(eq(contentWorkRevisions.id, adaptation.revisionId))
    .get();
  if (!revision) throw new AdaptationError("not_found", "母稿版本不存在。");
  const work = getWorkRow(db, adaptation.workId, workspaceId);
  const master = renderWorkBody(
    work.form as WorkForm,
    revision.title,
    parseJson<Record<string, unknown>>(revision.body, {}),
  );
  return {
    master: { title: revision.title, markdown: master.markdown },
    target: { title: adaptation.title, summary: adaptation.summary, markdown: adaptation.body },
    changed: {
      title: adaptation.title !== revision.title,
      body: adaptation.body.trim() !== master.markdown.trim(),
      summary: adaptation.summary.trim().length > 0,
    },
    ruleStatus: db.select().from(platformRules).where(eq(platformRules.id, adaptation.ruleId)).get()!.status,
  };
}

/** 供测试夹具与首次启动使用：确认工作空间存在。 */
export function ensureWorkspace(db: Db, workspaceId: string) {
  const row = db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).get();
  if (!row) throw new AdaptationError("not_found", "空间不存在。");
  return row;
}
