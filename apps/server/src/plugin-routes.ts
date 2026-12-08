/**
 * 受控插件运行时的 HTTP 接口（docs/36 S3）。
 *
 * 约定：
 * - 所有读写要求 workspace，缺省回落默认空间；跨空间一律 404；
 * - 插件只产出候选；采用需要显式调用且校验 expectedDraftRevision；
 * - 验收夹具（failUnits 等）不通过 HTTP 暴露。
 */
import type { Db } from "@ws/db";
import { accounts, assets, pluginCandidates } from "@ws/db";
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  adoptRun,
  cancelRun,
  confirmOutline,
  deleteRun,
  createPluginRun,
  DEFAULT_WORKSPACE_ID,
  executeRun,
  getPlugin,
  getProject,
  getRun,
  inspectPluginCandidateOrphans,
  listRuns,
  PluginError,
  pluginStatus,
  PLUGIN_REGISTRY,
  prunePluginCandidateOrphans,
  recoverRuns,
  rejectCandidates,
  reconcileUnit,
  retryUnit,
  restoreOutlineOriginal,
  runOutline,
  setPluginEnabled,
  setPluginOutlineProvider,
  setPluginProvider,
  updateOutline,
} from "@ws/core";
import type { Context, Hono } from "hono";
import { z } from "zod";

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

function statusOf(code: PluginError["code"]) {
  switch (code) {
    case "not_found":
      return 404;
    case "forbidden":
      return 403;
    case "conflict":
      return 409;
    case "needs_review":
      return 409;
    default:
      return 400;
  }
}

async function guard<T>(c: Context, fn: () => Promise<T> | T) {
  try {
    return c.json((await fn()) as never);
  } catch (err) {
    if (err instanceof PluginError) {
      return c.json({ error: err.message, code: err.code }, statusOf(err.code) as never);
    }
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
}

const CreateRunSchema = z.object({
  pluginId: z.string().min(1).max(80),
  materialIds: z.array(z.string().min(1).max(64)),
  characterAssetIds: z.array(z.string().min(1).max(64)).optional(),
  workspace: z.string().max(64).optional(),
});

const AdoptSchema = z.object({
  expectedDraftRevision: z.number().int().min(0),
  mode: z.enum(["merge", "branch"]).optional(),
  unitIds: z.array(z.string().max(32)).optional(),
  workspace: z.string().max(64).optional(),
});

const RejectSchema = z.object({
  unitIds: z.array(z.string().max(32)).optional(),
  workspace: z.string().max(64).optional(),
});

const RetrySchema = z.object({
  unitId: z.string().min(1).max(32),
  workspace: z.string().max(64).optional(),
});

const ReconcileSchema = z.object({
  unitId: z.string().min(1).max(32),
  verdict: z.enum(["confirmed_succeeded", "confirmed_failed"]),
  note: z.string().max(1000).optional(),
  providerTaskId: z.string().max(200).optional(),
  workspace: z.string().max(64).optional(),
});

const CandidatePruneSchema = z.object({
  workspace: z.string().max(64).optional(),
  /** 保护期：最少 1 小时（3600000 ms），避免刚生成还在对比采用的候选被误删 */
  olderThanMs: z.number().int().min(3_600_000).max(365 * 24 * 3600 * 1000).optional(),
});

const PluginPatchSchema = z
  .object({
    enabled: z.boolean().optional(),
    provider: z.enum(["mock", "real"]).optional(),
    imageModelKey: z.string().max(160).nullable().optional(),
    outlineProvider: z.enum(["template", "llm"]).optional(),
    outlineModelKey: z.string().max(160).nullable().optional(),
  })
  .refine(
    (v) =>
      v.enabled !== undefined ||
      v.provider !== undefined ||
      v.imageModelKey !== undefined ||
      v.outlineProvider !== undefined ||
      v.outlineModelKey !== undefined,
    { message: "需要 enabled、provider、imageModelKey、outlineProvider 或 outlineModelKey 中的一个。" },
  );

const OutlineUpdateSchema = z.object({
  pages: z
    .array(
      z.object({
        index: z.number().int().min(1).max(64),
        heading: z.string().max(400),
        body: z.string().max(2000),
      }),
    )
    .min(1)
    .max(64),
  workspace: z.string().max(64).optional(),
});

const OutlineRestoreSchema = z.object({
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
    throw new PluginError("invalid", result.error.issues[0]?.message ?? "请求参数不正确。");
  }
  return result.data;
}

export function mountPluginRoutes(app: Hono, db: Db, opts: { dataDir: string }) {
  // 启动时把中断的运行标成待核对，避免刷新后误以为还在跑
  try {
    recoverRuns(db);
  } catch {
    /* 首次启动表尚未建立时忽略 */
  }

  app.get("/api/plugins", (c) =>
    guard(c, () => ({
      plugins: PLUGIN_REGISTRY.map((plugin) => pluginStatus(db, plugin.id)),
    })),
  );

  app.get("/api/plugins/candidates/orphans", (c) => {
    const workspaceId = workspaceOf(c);
    return guard(c, () => inspectPluginCandidateOrphans(db, { dataDir: opts.dataDir, workspaceId }));
  });

  app.post("/api/plugins/candidates/prune", async (c) => {
    const body = parse(CandidatePruneSchema, await readJson(c));
    const workspaceId = workspaceOf(c, body);
    return guard(c, () => {
      const res = prunePluginCandidateOrphans(db, {
        dataDir: opts.dataDir,
        workspaceId,
        olderThanMs: body.olderThanMs,
      });
      return {
        deleted: res.deleted,
        skipped: res.skipped,
        totalFiles: res.report.totalFiles,
        protectedFiles: res.report.protectedFiles,
      };
    });
  });

  app.patch("/api/plugins/:id", async (c) => {
    const body = parse(PluginPatchSchema, await readJson(c));
    const pluginId = c.req.param("id");
    return guard(c, () => {
      if (body.provider) setPluginProvider(db, pluginId, body.provider, body.imageModelKey);
      if (body.outlineProvider) {
        setPluginOutlineProvider(db, pluginId, body.outlineProvider, body.outlineModelKey);
      } else if (body.outlineModelKey !== undefined) {
        // 只换模型、不动来源开关
        setPluginOutlineProvider(db, pluginId, pluginStatus(db, pluginId).outlineProvider, body.outlineModelKey);
      }
      if (body.enabled !== undefined) setPluginEnabled(db, pluginId, body.enabled);
      return { status: pluginStatus(db, pluginId) };
    });
  });

  app.get("/api/works/:id/plugin-runs", (c) => {
    const workspaceId = workspaceOf(c);
    const workId = IdSchema.parse(c.req.param("id"));
    return guard(c, () => ({
      runs: listRuns(db, workId, workspaceId).map((run) => ({
        ...run,
        pluginName: getPlugin(run.pluginId)?.name ?? run.pluginId,
        unitCount: getPlugin(run.pluginId)?.unitCount ?? 0,
      })),
    }));
  });

  app.post("/api/works/:id/plugin-runs", async (c) => {
    const body = parse(CreateRunSchema, await readJson(c));
    const workspaceId = workspaceOf(c, body);
    const workId = IdSchema.parse(c.req.param("id"));
    return guard(c, () =>
      createPluginRun({
        db,
        workspaceId,
        workId,
        pluginId: body.pluginId,
        materialIds: body.materialIds,
        characterAssetIds: body.characterAssetIds ?? [],
        dataDir: opts.dataDir,
      }),
    );
  });

  /** 当前空间可用的角色参考图（IP 形象资产），供启动前选择。 */
  app.get("/api/projects/:id/character-assets", (c) => {
    const workspaceId = workspaceOf(c);
    const projectId = IdSchema.parse(c.req.param("id"));
    return guard(c, () => {
      const project = getProject(db, projectId, workspaceId);
      if (!project) throw new PluginError("not_found", "项目不存在或不属于当前空间。");
      // 只列出本空间账号的资产；没有账号归属的资产也视为本空间可用
      const spaceAccountIds = db
        .select({ id: accounts.id })
        .from(accounts)
        .where(eq(accounts.workspaceId, workspaceId))
        .all()
        .map((row) => row.id);
      const rows = db
        .select()
        .from(assets)
        .where(
          and(
            eq(assets.kind, "ip_ref"),
            spaceAccountIds.length > 0
              ? or(isNull(assets.accountId), inArray(assets.accountId, spaceAccountIds))
              : isNull(assets.accountId),
          ),
        )
        .all();
      return {
        assets: rows.map((row) => ({
          id: row.id,
          accountId: row.accountId,
          path: path.basename(row.path),
          sha256: row.sha256,
          createdAt: row.createdAt,
        })),
      };
    });
  });

  /** 当前项目可读取的角色参考图；路径按数据库登记值解析并限制在 DATA_DIR 内。 */
  app.get("/api/projects/:id/character-assets/:assetId/file", (c) => {
    const workspaceId = workspaceOf(c);
    const projectId = IdSchema.parse(c.req.param("id"));
    const assetId = IdSchema.parse(c.req.param("assetId"));
    try {
      if (!getProject(db, projectId, workspaceId)) throw new PluginError("not_found", "项目不存在或不属于当前空间。");
      const spaceAccountIds = db.select({ id: accounts.id }).from(accounts).where(eq(accounts.workspaceId, workspaceId)).all().map((row) => row.id);
      const row = db.select().from(assets).where(and(
        eq(assets.id, assetId),
        eq(assets.kind, "ip_ref"),
        spaceAccountIds.length > 0 ? or(isNull(assets.accountId), inArray(assets.accountId, spaceAccountIds)) : isNull(assets.accountId),
      )).get();
      if (!row) throw new PluginError("not_found", "角色参考图不存在。");
      const root = path.resolve(opts.dataDir);
      const target = path.resolve(root, row.path);
      if (!target.startsWith(root + path.sep) || !fs.existsSync(target) || fs.lstatSync(target).isSymbolicLink() || !fs.statSync(target).isFile()) {
        throw new PluginError("not_found", "角色参考图不存在。");
      }
      const ext = path.extname(target).toLowerCase();
      const mime = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : ext === ".jpg" || ext === ".jpeg" ? "image/jpeg" : "application/octet-stream";
      return c.body(new Uint8Array(fs.readFileSync(target)), 200, { "Content-Type": mime });
    } catch (err) {
      if (err instanceof PluginError) return c.json({ error: err.message, code: err.code }, statusOf(err.code) as never);
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
    }
  });

  /** 候选文件：只允许本次运行且属于当前空间的读取。 */
  app.get("/api/plugin-runs/:runId/candidates/:candidateId/file", (c) => {
    const workspaceId = workspaceOf(c);
    const runId = IdSchema.parse(c.req.param("runId"));
    const candidateId = IdSchema.parse(c.req.param("candidateId"));
    try {
      getRun(db, runId, workspaceId);
      const row = db
        .select()
        .from(pluginCandidates)
        .where(and(eq(pluginCandidates.id, candidateId), eq(pluginCandidates.runId, runId)))
        .get();
      if (!row || row.kind !== "image") return c.json({ error: "候选不存在。" }, 404);
      if (!row.relativePath || path.isAbsolute(row.relativePath)) {
        return c.json({ error: "候选文件路径不合法。" }, 404);
      }
      const base = path.resolve(opts.dataDir, "plugin-runs", runId, "output");
      const target = path.resolve(base, row.relativePath);
      if (!target.startsWith(base + path.sep)) {
        return c.json({ error: "候选文件路径不合法。" }, 404);
      }
      if (!fs.existsSync(base) || !fs.existsSync(target)) {
        return c.json({ error: "候选文件不存在。" }, 404);
      }
      if (fs.lstatSync(target).isSymbolicLink()) {
        return c.json({ error: "候选文件路径不合法。" }, 404);
      }
      // 词法路径前缀不足以阻止 output 内的符号链接指向隔离目录外。
      // 同时校验真实路径，避免候选读取越界。
      const realBase = fs.realpathSync(base);
      const realTarget = fs.realpathSync(target);
      if (!realTarget.startsWith(realBase + path.sep)) {
        return c.json({ error: "候选文件路径不合法。" }, 404);
      }
      const stat = fs.statSync(realTarget);
      if (!stat.isFile()) return c.json({ error: "候选文件不存在。" }, 404);
      const bytes = fs.readFileSync(realTarget);
      const mime = row.mime || "image/png";
      const validImage =
        (mime === "image/png" && bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) ||
        (mime === "image/jpeg" && bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) ||
        (mime === "image/webp" && bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP");
      const digest = crypto.createHash("sha256").update(bytes).digest("hex");
      if (!validImage || stat.size !== row.bytes || digest !== row.sha256) {
        return c.json({ error: "候选文件与登记的类型、大小或摘要不一致。" }, 404);
      }
      return c.body(new Uint8Array(bytes), 200, {
        "Content-Type": mime,
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      });
    } catch (err) {
      if (err instanceof PluginError) {
        return c.json({ error: err.message, code: err.code }, statusOf(err.code) as never);
      }
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
    }
  });

  app.get("/api/plugin-runs/:runId", (c) => {
    const workspaceId = workspaceOf(c);
    const runId = IdSchema.parse(c.req.param("runId"));
    return guard(c, () => getRun(db, runId, workspaceId));
  });

  app.post("/api/plugin-runs/:runId/outline", async (c) => {
    const workspaceId = workspaceOf(c);
    const runId = IdSchema.parse(c.req.param("runId"));
    return guard(c, () => runOutline(db, runId, workspaceId, opts.dataDir));
  });

  app.patch("/api/plugin-runs/:runId/outline", async (c) => {
    const body = parse(OutlineUpdateSchema, await readJson(c));
    const workspaceId = workspaceOf(c, body);
    const runId = IdSchema.parse(c.req.param("runId"));
    return guard(c, () => updateOutline(db, runId, workspaceId, body.pages));
  });

  app.post("/api/plugin-runs/:runId/outline/restore", async (c) => {
    const body = parse(OutlineRestoreSchema, await readJson(c));
    const workspaceId = workspaceOf(c, body);
    const runId = IdSchema.parse(c.req.param("runId"));
    return guard(c, () => restoreOutlineOriginal(db, runId, workspaceId));
  });

  app.post("/api/plugin-runs/:runId/confirm", async (c) => {
    const workspaceId = workspaceOf(c);
    const runId = IdSchema.parse(c.req.param("runId"));
    return guard(c, () => confirmOutline(db, runId, workspaceId));
  });

  app.post("/api/plugin-runs/:runId/execute", async (c) => {
    const workspaceId = workspaceOf(c);
    const runId = IdSchema.parse(c.req.param("runId"));
    return guard(c, () => executeRun(db, runId, workspaceId, opts.dataDir));
  });

  app.post("/api/plugin-runs/:runId/retry", async (c) => {
    const body = parse(RetrySchema, await readJson(c));
    const workspaceId = workspaceOf(c, body);
    const runId = IdSchema.parse(c.req.param("runId"));
    return guard(c, () => retryUnit(db, runId, workspaceId, opts.dataDir, body.unitId));
  });

  app.post("/api/plugin-runs/:runId/reconcile", async (c) => {
    const body = parse(ReconcileSchema, await readJson(c));
    const workspaceId = workspaceOf(c, body);
    const runId = IdSchema.parse(c.req.param("runId"));
    return guard(c, () =>
      reconcileUnit(db, runId, workspaceId, body.unitId, body.verdict, body.note ?? "", body.providerTaskId),
    );
  });

  app.post("/api/plugin-runs/:runId/cancel", async (c) => {
    const workspaceId = workspaceOf(c);
    const runId = IdSchema.parse(c.req.param("runId"));
    return guard(c, () => cancelRun(db, runId, workspaceId));
  });

  app.post("/api/plugin-runs/:runId/adopt", async (c) => {
    const body = parse(AdoptSchema, await readJson(c));
    const workspaceId = workspaceOf(c, body);
    const runId = IdSchema.parse(c.req.param("runId"));
    return guard(c, () =>
      adoptRun({
        db,
        runId,
        workspaceId,
        dataDir: opts.dataDir,
        expectedDraftRevision: body.expectedDraftRevision,
        mode: body.mode,
        unitIds: body.unitIds,
      }),
    );
  });

  app.delete("/api/plugin-runs/:runId", (c) => {
    const workspaceId = workspaceOf(c);
    const runId = IdSchema.parse(c.req.param("runId"));
    return guard(c, () => deleteRun(db, runId, workspaceId, opts.dataDir));
  });

  app.post("/api/plugin-runs/:runId/reject", async (c) => {
    const body = parse(RejectSchema, await readJson(c));
    const workspaceId = workspaceOf(c, body);
    const runId = IdSchema.parse(c.req.param("runId"));
    return guard(c, () => rejectCandidates(db, runId, workspaceId, body.unitIds));
  });
}
