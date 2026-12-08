/**
 * 平台适配稿与规则登记接口（docs/36 S4）。
 *
 * 约定：
 * - 规则必须带核验状态；未核实的规则可以导出通用适配包，但响应里明确标注；
 * - 适配稿只引用母稿版本，不修改母稿；已确认的适配稿不可直接改写；
 * - 所有读写要求 workspace，跨空间一律 404。
 */
import type { Db } from "@ws/db";
import {
  AdaptationError,
  adaptationDiff,
  confirmAdaptation,
  createAdaptation,
  DEFAULT_WORKSPACE_ID,
  ensureDefaultRules,
  exportAdaptationPackage,
  getAdaptation,
  getAdaptationPackage,
  listAdaptations,
  listPlatformRules,
  ProjectError,
  reconcileAdaptationPackages,
  updateAdaptation,
  upsertPlatformRule,
} from "@ws/core";
import type { Context, Hono } from "hono";
import fs from "node:fs";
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

function statusOf(code: AdaptationError["code"]) {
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

async function guard<T>(c: Context, fn: () => Promise<T> | T) {
  try {
    return c.json((await fn()) as never);
  } catch (err) {
    // ProjectError 与 AdaptationError 结构一致（code + message）；
    // 入口回退等跨模块守卫抛的是 ProjectError，这里一并映射，避免落到 500。
    if (err instanceof AdaptationError || err instanceof ProjectError) {
      return c.json({ error: err.message, code: err.code }, statusOf(err.code) as never);
    }
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
}

const RuleSchema = z.object({
  platform: z.string().min(1).max(32),
  contentType: z.string().min(1).max(64),
  accountCondition: z.string().max(300).optional(),
  requiredOutputs: z.array(z.string().max(64)).optional(),
  requiredFields: z.array(z.string().max(64)).optional(),
  constraints: z.record(z.string(), z.unknown()).optional(),
  status: z.enum(["verified", "unverified", "unsupported"]).optional(),
  source: z.string().max(500).optional(),
  verifiedAt: z.string().max(64).nullish(),
  version: z.string().max(32).optional(),
});

const CreateAdaptationSchema = z.object({
  revisionId: z.string().min(1).max(64),
  ruleId: z.string().min(1).max(64),
  accountId: z.string().max(64).nullish(),
  workspace: z.string().max(64).optional(),
});

const PatchAdaptationSchema = z.object({
  title: z.string().max(300).optional(),
  summary: z.string().max(2000).optional(),
  body: z.string().max(200_000).optional(),
  tags: z.array(z.string().max(64)).optional(),
  mediaRefs: z.array(z.string().max(300)).optional(),
  accountId: z.string().max(64).nullish(),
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
    throw new AdaptationError("invalid", result.error.issues[0]?.message ?? "请求参数不正确。");
  }
  return result.data;
}

export function mountAdaptationRoutes(app: Hono, db: Db, opts: { dataDir: string }) {
  try {
    ensureDefaultRules(db);
    reconcileAdaptationPackages(opts.dataDir);
  } catch {
    /* 首次启动表未建时忽略 */
  }

  app.get("/api/platform-rules", (c) => guard(c, () => ({ rules: listPlatformRules(db) })));

  app.post("/api/platform-rules", async (c) => {
    const body = parse(RuleSchema, await readJson(c));
    return guard(c, () => ({ rule: upsertPlatformRule(db, body) }));
  });

  app.get("/api/works/:id/adaptations", (c) => {
    const workspaceId = workspaceOf(c);
    const workId = IdSchema.parse(c.req.param("id"));
    return guard(c, () => ({ adaptations: listAdaptations(db, workId, workspaceId) }));
  });

  app.post("/api/works/:id/adaptations", async (c) => {
    const body = parse(CreateAdaptationSchema, await readJson(c));
    const workspaceId = workspaceOf(c, body);
    const workId = IdSchema.parse(c.req.param("id"));
    return guard(c, () =>
      createAdaptation(db, {
        workspaceId,
        workId,
        revisionId: body.revisionId,
        ruleId: body.ruleId,
        accountId: body.accountId ?? null,
      }),
    );
  });

  app.get("/api/adaptations/:id", (c) => {
    const workspaceId = workspaceOf(c);
    const adaptationId = IdSchema.parse(c.req.param("id"));
    return guard(c, () => getAdaptation(db, adaptationId, workspaceId));
  });

  app.patch("/api/adaptations/:id", async (c) => {
    const body = parse(PatchAdaptationSchema, await readJson(c));
    const workspaceId = workspaceOf(c, body);
    const adaptationId = IdSchema.parse(c.req.param("id"));
    return guard(c, () => updateAdaptation(db, { adaptationId, workspaceId, ...body }));
  });

  app.post("/api/adaptations/:id/confirm", async (c) => {
    const workspaceId = workspaceOf(c);
    const adaptationId = IdSchema.parse(c.req.param("id"));
    return guard(c, () => confirmAdaptation(db, adaptationId, workspaceId));
  });

  app.get("/api/adaptations/:id/diff", (c) => {
    const workspaceId = workspaceOf(c);
    const adaptationId = IdSchema.parse(c.req.param("id"));
    return guard(c, () => adaptationDiff(db, adaptationId, workspaceId));
  });

  app.post("/api/adaptations/:id/export", async (c) => {
    const workspaceId = workspaceOf(c);
    const adaptationId = IdSchema.parse(c.req.param("id"));
    return guard(c, () =>
      exportAdaptationPackage(db, { adaptationId, workspaceId, dataDir: opts.dataDir }),
    );
  });

  app.get("/api/adaptations/:id/download", (c) => {
    const workspaceId = workspaceOf(c);
    const adaptationId = IdSchema.parse(c.req.param("id"));
    try {
      const pkg = getAdaptationPackage(db, adaptationId, workspaceId);
      const data = fs.readFileSync(pkg.filePath);
      return c.body(new Uint8Array(data), 200, {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(pkg.fileName)}`,
        "X-Content-Type-Options": "nosniff",
      });
    } catch (err) {
      if (err instanceof AdaptationError) {
        return c.json({ error: err.message, code: err.code }, statusOf(err.code) as never);
      }
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
    }
  });
}
