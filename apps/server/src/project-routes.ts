/**
 * 内容项目 / 作品 / 版本 / 导出包 的 HTTP 接口（docs/36 S1）。
 *
 * 约定：
 * - 所有读写都要求 workspace（query 或 body），缺省回落到默认空间；
 * - 空间不匹配一律按「不存在」处理，不回显其他空间的数据；
 * - 草稿保存使用 expectedRevision 乐观并发，冲突返回 409。
 */
import type { Db } from "@ws/db";
import {
  addProjectMaterial,
  checkWorkCompliance,
  createProject,
  createWork,
  DEFAULT_WORKSPACE_ID,
  deleteProject,
  exportWorkPackage,
  finalizeWork,
  getPackageRow,
  getProject,
  getWork,
  importWorkJson,
  inspectProjectAssetOrphans,
  isProjectsEntryEnabled,
  listProjects,
  ProjectError,
  pruneProjectAssetOrphans,
  reconcileWorkPackages,
  removeProjectMaterial,
  saveWorkDraft,
  setProjectsEntryEnabled,
  updateProject,
  WORK_FORMS,
} from "@ws/core";
import type { Context, Hono } from "hono";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

/** 只接受真实图片字节，不信任扩展名；附录 C 要求按文件内容与大小校验。 */
const IMAGE_SIGNATURES: Array<{ ext: string; mime: string; test: (b: Buffer) => boolean }> = [
  {
    ext: ".png",
    mime: "image/png",
    test: (b) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  },
  {
    ext: ".jpg",
    mime: "image/jpeg",
    test: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  },
  {
    ext: ".webp",
    mime: "image/webp",
    test: (b) => b.length > 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP",
  },
];

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const PROJECT_ASSET_REF = /^asset:([a-f0-9]{64})\.(png|jpg|webp)$/;

function projectAssetDir(dataDir: string, projectId: string) {
  return path.join(dataDir, "project-assets", projectId);
}

const WorkspaceSchema = z.string().min(1).max(64);
const IdSchema = z.string().min(1).max(64);

function workspaceOf(c: Context, body?: unknown) {
  const fromQuery = c.req.query("workspace");
  const fromBody =
    body && typeof body === "object" && "workspace" in body
      ? (body as { workspace?: unknown }).workspace
      : undefined;
  const raw = fromQuery ?? (typeof fromBody === "string" ? fromBody : undefined);
  const parsed = WorkspaceSchema.safeParse(raw ?? DEFAULT_WORKSPACE_ID);
  return parsed.success ? parsed.data : DEFAULT_WORKSPACE_ID;
}

function statusOf(code: ProjectError["code"]) {
  switch (code) {
    case "not_found":
      return 404;
    case "forbidden":
      return 403;
    case "conflict":
      return 409;
    default:
      return 400;
  }
}

function respond<T>(c: Context, fn: () => T) {
  try {
    return c.json(fn() as never);
  } catch (err) {
    if (err instanceof ProjectError) {
      return c.json({ error: err.message, code: err.code }, statusOf(err.code) as never);
    }
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
}

async function respondAsync<T>(c: Context, fn: () => Promise<T>) {
  try {
    return c.json((await fn()) as never);
  } catch (err) {
    if (err instanceof ProjectError) {
      return c.json({ error: err.message, code: err.code }, statusOf(err.code) as never);
    }
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
}

const ProjectCreateSchema = z.object({
  title: z.string().trim().min(1, "项目标题不能为空。").max(200),
  intent: z.string().max(5000).optional(),
  topicId: z.string().max(64).nullish(),
  accountId: z.string().max(64).nullish(),
  workspace: z.string().max(64).optional(),
});

const ProjectPatchSchema = z.object({
  title: z.string().max(200).optional(),
  intent: z.string().max(5000).optional(),
  status: z.enum(["active", "archived"]).optional(),
  workspace: z.string().max(64).optional(),
});

const MaterialCreateSchema = z.object({
  sourceType: z.enum(["note", "reference", "asset"]),
  sourceId: z.string().max(128).nullish(),
  title: z.string().trim().min(1, "素材标题不能为空。").max(300),
  excerpt: z.string().max(20000).optional(),
  sourceUrl: z.string().max(2000).nullish(),
  provenance: z.unknown().optional(),
  workspace: z.string().max(64).optional(),
});

const WorkCreateSchema = z.object({
  form: z.enum(WORK_FORMS),
  title: z.string().max(300).optional(),
  workspace: z.string().max(64).optional(),
});

const ImportContentSchema = z.object({
  workspace: z.string().max(64).optional(),
});

const DraftSaveSchema = z.object({
  title: z.string().max(300).default(""),
  body: z.unknown(),
  expectedRevision: z.number().int().min(0),
  workspace: z.string().max(64).optional(),
});

const FinalizeSchema = z.object({
  expectedRevision: z.number().int().min(0),
  workspace: z.string().max(64).optional(),
});

const ExportSchema = z.object({
  revisionId: z.string().min(1).max(64),
  purpose: z.enum(["general", "production"]).optional(),
  workspace: z.string().max(64).optional(),
});

const ImportWorkJsonSchema = z.object({
  json: z.unknown(),
  expectedRevision: z.number().int().min(0),
  title: z.string().max(300).optional(),
  workspace: z.string().max(64).optional(),
});

const SpaceEntrySchema = z.object({
  enabled: z.boolean(),
});

/**
 * 孤儿图片清理参数。
 * olderThanMs 缺省由 core 取 1 小时保护期，这里只允许「更长」不允许「更短」，
 * 避免调用方传入 0 把刚上传、尚未保存草稿的图片删掉。
 */
const AssetPruneSchema = z.object({
  olderThanMs: z.number().int().min(60 * 60 * 1000).optional(),
  workspace: z.string().max(64).optional(),
});

const WorkComplianceSchema = z.object({
  title: z.string().max(300).optional(),
  body: z.unknown().optional(),
  platform: z.string().max(40).optional(),
  workspace: z.string().max(64).optional(),
});

async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return {};
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    const first = result.error.issues[0];
    throw new ProjectError("invalid", first?.message ?? "请求参数不正确。");
  }
  return result.data;
}

export function mountProjectRoutes(app: Hono, db: Db, opts: { dataDir: string }) {
  // 启动时对崩溃遗留的导出临时目录与未完成包进行对账，不覆盖既有成功包（A19）
  try {
    reconcileWorkPackages(db, opts.dataDir);
  } catch {
    /* 首次启动表尚未建立时忽略 */
  }

  app.get("/api/spaces/:id/entry", (c) => {
    const spaceId = IdSchema.parse(c.req.param("id"));
    return respond(c, () => ({ workspaceId: spaceId, enabled: isProjectsEntryEnabled(db, spaceId) }));
  });

  app.put("/api/spaces/:id/entry", async (c) => {
    const body = parse(SpaceEntrySchema, await readJson(c));
    const spaceId = IdSchema.parse(c.req.param("id"));
    return respond(c, () => setProjectsEntryEnabled(db, spaceId, body.enabled));
  });

  app.get("/api/projects", (c) => {
    const workspaceId = workspaceOf(c);
    return respond(c, () => ({ projects: listProjects(db, workspaceId) }));
  });

  /**
   * 项目图片孤儿盘点：只读，不删除任何文件。
   * 返回仍被引用的文件数、无人引用的孤儿清单，以及「引用了但磁盘缺失」的数据不一致项。
   */
  app.get("/api/projects/assets/orphans", (c) => {
    const workspaceId = workspaceOf(c);
    return respond(c, () => inspectProjectAssetOrphans(db, { dataDir: opts.dataDir, workspaceId }));
  });

  /**
   * 项目图片孤儿清理：只删除确认无任何引用的文件，且默认要求文件龄超过 1 小时，
   * 避免刚上传、尚未保存草稿的图片被误删。
   */
  app.post("/api/projects/assets/prune", async (c) => {
    const body = parse(AssetPruneSchema, await readJson(c));
    const workspaceId = workspaceOf(c, body);
    return respond(c, () => {
      const res = pruneProjectAssetOrphans(db, {
        dataDir: opts.dataDir,
        workspaceId,
        olderThanMs: body.olderThanMs,
      });
      return {
        deleted: res.deleted,
        skipped: res.skipped,
        totalFiles: res.report.totalFiles,
        referencedFiles: res.report.referencedFiles,
        missing: res.report.missing,
      };
    });
  });

  app.post("/api/projects", async (c) => {
    const body = parse(ProjectCreateSchema, await readJson(c));
    const workspaceId = workspaceOf(c, body);
    return respond(c, () => ({
      project: createProject(db, {
        workspaceId,
        title: body.title,
        intent: body.intent,
        topicId: body.topicId ?? null,
        accountId: body.accountId ?? null,
      }),
    }));
  });

  app.get("/api/projects/:id", (c) => {
    const workspaceId = workspaceOf(c);
    const project = getProject(db, IdSchema.parse(c.req.param("id")), workspaceId);
    if (!project) return c.json({ error: "项目不存在或不属于当前空间。", code: "not_found" }, 404);
    return c.json({ project });
  });

  app.patch("/api/projects/:id", async (c) => {
    const body = parse(ProjectPatchSchema, await readJson(c));
    const workspaceId = workspaceOf(c, body);
    return respond(c, () => ({
      project: updateProject(db, {
        projectId: IdSchema.parse(c.req.param("id")),
        workspaceId,
        title: body.title,
        intent: body.intent,
        status: body.status,
      }),
    }));
  });

  app.delete("/api/projects/:id", (c) => {
    const workspaceId = workspaceOf(c);
    return respond(c, () =>
      deleteProject(db, {
        projectId: IdSchema.parse(c.req.param("id")),
        workspaceId,
      }),
    );
  });

  app.post("/api/projects/:id/materials", async (c) => {
    const body = parse(MaterialCreateSchema, await readJson(c));
    const workspaceId = workspaceOf(c, body);
    return respond(c, () => ({
      material: addProjectMaterial(db, {
        projectId: IdSchema.parse(c.req.param("id")),
        workspaceId,
        sourceType: body.sourceType,
        sourceId: body.sourceId ?? null,
        title: body.title,
        excerpt: body.excerpt,
        sourceUrl: body.sourceUrl ?? null,
        provenance: body.provenance,
      }),
    }));
  });

  app.delete("/api/projects/:id/materials/:materialId", (c) => {
    const workspaceId = workspaceOf(c);
    return respond(c, () =>
      removeProjectMaterial(db, {
        projectId: IdSchema.parse(c.req.param("id")),
        materialId: IdSchema.parse(c.req.param("materialId")),
        workspaceId,
      }),
    );
  });

  /**
   * 图文作品的图片上传：项目级存储，按 sha256 去重。
   * 返回值里的 ref 直接写入图文条目的 imageRef，导出时会解析成包内文件。
   */
  app.post("/api/projects/:id/assets", async (c) => {
    const workspaceId = workspaceOf(c);
    const projectId = IdSchema.parse(c.req.param("id"));
    if (!getProject(db, projectId, workspaceId)) {
      return c.json({ error: "项目不存在或不属于当前空间。", code: "not_found" }, 404);
    }
    // 回退态为只读保全：历史作品与附件仍可下载，但不再接收新的图片写入（A12）
    if (!isProjectsEntryEnabled(db, workspaceId)) {
      return c.json(
        {
          error:
            "当前空间已关闭新创作入口（已回退至旧创作流程）；历史作品与附件仍保全可读，暂停新建项目、作品与插件调度。",
          code: "forbidden",
        },
        403,
      );
    }
    const contentType = c.req.header("content-type") ?? "";
    if (!contentType.includes("multipart/form-data")) {
      return c.json({ error: "需要 multipart/form-data" }, 400);
    }
    try {
      const form = await c.req.parseBody();
      const file = form.file;
      if (!file || typeof file === "string") return c.json({ error: "缺少 file" }, 400);
      const bytes = Buffer.from(await file.arrayBuffer());
      if (bytes.length === 0) return c.json({ error: "文件为空" }, 400);
      if (bytes.length > MAX_IMAGE_BYTES) return c.json({ error: "单张图片不能超过 10MB" }, 400);
      const matched = IMAGE_SIGNATURES.find((sig) => sig.test(bytes));
      if (!matched) return c.json({ error: "只支持 jpg / png / webp 图片" }, 400);

      const sha = crypto.createHash("sha256").update(bytes).digest("hex");
      const fileName = `${sha}${matched.ext}`;
      const dir = projectAssetDir(opts.dataDir, projectId);
      fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, fileName);
      const reused = fs.existsSync(target);
      if (!reused) fs.writeFileSync(target, bytes);
      return c.json({
        ok: true,
        reused,
        asset: {
          ref: `asset:${fileName}`,
          url: `/api/projects/${encodeURIComponent(projectId)}/assets/${fileName}?workspace=${encodeURIComponent(workspaceId)}`,
          sha256: sha,
          bytes: bytes.length,
        },
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
    }
  });

  app.get("/api/projects/:id/assets/:file", (c) => {
    const workspaceId = workspaceOf(c);
    const projectId = IdSchema.parse(c.req.param("id"));
    const file = c.req.param("file");
    if (!PROJECT_ASSET_REF.test(`asset:${file}`)) {
      return c.json({ error: "文件名不合法。" }, 400);
    }
    if (!getProject(db, projectId, workspaceId)) {
      return c.json({ error: "项目不存在或不属于当前空间。", code: "not_found" }, 404);
    }
    const dir = projectAssetDir(opts.dataDir, projectId);
    const target = path.join(dir, file);
    if (!fs.existsSync(dir) || !fs.existsSync(target) || fs.lstatSync(target).isSymbolicLink()) {
      return c.json({ error: "图片不存在。" }, 404);
    }
    const realDir = fs.realpathSync(dir);
    const realTarget = fs.realpathSync(target);
    if (!realTarget.startsWith(realDir + path.sep) || !fs.statSync(realTarget).isFile()) {
      return c.json({ error: "图片不存在。" }, 404);
    }
    const ext = path.extname(file).toLowerCase();
    const mime = IMAGE_SIGNATURES.find((sig) => sig.ext === ext)?.mime ?? "application/octet-stream";
    return c.body(new Uint8Array(fs.readFileSync(realTarget)), 200, {
      "Content-Type": mime,
      "Cache-Control": "private, max-age=86400",
      "X-Content-Type-Options": "nosniff",
    });
  });

  /** 把旧期次导入为新模型的内容项目 + 作品；旧期次本身不改动。 */


  app.post("/api/projects/:id/works", async (c) => {
    const body = parse(WorkCreateSchema, await readJson(c));
    const workspaceId = workspaceOf(c, body);
    return respond(c, () => ({
      work: createWork(db, {
        projectId: IdSchema.parse(c.req.param("id")),
        workspaceId,
        form: body.form,
        title: body.title,
      }),
    }));
  });

  app.get("/api/works/:id", (c) => {
    const workspaceId = workspaceOf(c);
    return respond(c, () => ({ work: getWork(db, IdSchema.parse(c.req.param("id")), workspaceId) }));
  });

  app.put("/api/works/:id/draft", async (c) => {
    const body = parse(DraftSaveSchema, await readJson(c));
    const workspaceId = workspaceOf(c, body);
    return respond(c, () => ({
      work: saveWorkDraft(db, {
        workId: IdSchema.parse(c.req.param("id")),
        workspaceId,
        title: body.title,
        body: body.body,
        expectedRevision: body.expectedRevision,
      }),
    }));
  });

  app.post("/api/works/:id/import-json", async (c) => {
    const body = parse(ImportWorkJsonSchema, await readJson(c));
    const workspaceId = workspaceOf(c, body);
    return respond(c, () => ({
      work: importWorkJson(db, {
        workId: IdSchema.parse(c.req.param("id")),
        workspaceId,
        rawJson: body.json,
        expectedRevision: body.expectedRevision,
        title: body.title,
      }),
    }));
  });

  app.post("/api/works/:id/finalize", async (c) => {
    const body = parse(FinalizeSchema, await readJson(c));
    const workspaceId = workspaceOf(c, body);
    return respond(c, () => ({
      result: finalizeWork(db, {
        workId: IdSchema.parse(c.req.param("id")),
        workspaceId,
        expectedRevision: body.expectedRevision,
      }),
    }));
  });

  app.post("/api/works/:id/compliance-check", async (c) => {
    const body = parse(WorkComplianceSchema, await readJson(c));
    const workspaceId = workspaceOf(c, body);
    return respond(c, () => ({
      compliance: checkWorkCompliance(db, {
        workId: IdSchema.parse(c.req.param("id")),
        workspaceId,
        title: body.title,
        body: body.body,
        platform: body.platform,
      }),
    }));
  });

  app.post("/api/works/:id/export", async (c) => {
    const body = parse(ExportSchema, await readJson(c));
    const workspaceId = workspaceOf(c, body);
    return respondAsync(c, async () => {
      const result = await exportWorkPackage(db, {
        workId: IdSchema.parse(c.req.param("id")),
        workspaceId,
        revisionId: body.revisionId,
        purpose: body.purpose,
        dataDir: opts.dataDir,
      });
      // 不回传服务端绝对路径：下载统一走带空间校验的 download 接口
      return {
        packageId: result.packageId,
        fileName: result.fileName,
        status: result.status,
        reused: result.reused,
        pending: result.pending ?? [],
        staleMaterials: result.staleMaterials ?? [],
      };
    });
  });

  app.get("/api/works/:id/packages/:packageId/download", (c) => {
    const workspaceId = workspaceOf(c);
    const workId = IdSchema.parse(c.req.param("id"));
    try {
      getWork(db, workId, workspaceId);
      const pkg = getPackageRow(db, IdSchema.parse(c.req.param("packageId")), workId);
      if (pkg.status !== "success" || !pkg.filePath || !fs.existsSync(pkg.filePath)) {
        return c.json({ error: "交付包文件不存在或尚未完成。" }, 404);
      }
      const data = fs.readFileSync(pkg.filePath);
      return c.body(new Uint8Array(data), 200, {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(pkg.fileName)}`,
        "X-Content-Type-Options": "nosniff",
      });
    } catch (err) {
      if (err instanceof ProjectError) {
        return c.json({ error: err.message }, statusOf(err.code) as never);
      }
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
    }
  });
}
