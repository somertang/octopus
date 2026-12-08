import type { Db, Sqlite } from "@ws/db";
import {
  accountRelations,
  accounts,
  contentProjects,
  contentWorks,
  searchFts,
  specs,
  topics,
  topicTargets,
  radarItems,
  agentRuns,
  chatSessions,
} from "@ws/db";
import {
  createAccount,
  createAccountSpec,
  createIpCharacter,
  createTopic,
  resolveScene,
  updateAgentRunStatus,
  workspaceIdForAccount,
  decomposeReference,
  deleteAccount,
  deleteAccountSpec,
  deleteIpCharacter,
  estimateTextCost,
  launchTopic,
  launchTopicMulti,
  updateTopic,
  listAccountImageAssets,
  listAccountSpecs,
  listAccounts,
  listWorkspaces,
  createWorkspace,
  updateWorkspace,
  deleteWorkspace,
  getWorkspace,
  pickSpaceAccount,
  pruneAgentRuns,
  listGatewayModels,
  listIpCharacters,
  listSkills,
  loadActiveSpecContext,
  reorderAccountSpecs,
  reorderIpCharacters,
  resolveAccount,
  resolveAccountById,
  resolveAccountOrNull,
  setAccountSpecActive,
  setAccountStatus,
  setIpCharacterActive,
  setSkillStages,
  readAppSettings,
  readModelCatalogWithSecrets,
  readSearchConfig,
  registerIpRefImage,
  routeFromCatalog,
  streamHelloAgent,
  testGatewayConnection,
  updateAccount,
  updateAccountSpec,
  updateIpCharacter,
  webFetchWithFallback,
  webSearchWithFallback,
  writeGatewaySettings,
  writeLastAccount,
  generateAccountProfileDraft,
  getAgentRunStats,
  checkAccountConfigs,
  checkCsrfOrigin,
  isRemoteAuthExemptPath,
  readRemoteAuthConfig,
  verifyRemoteSessionToken,
  ProjectError,
  AdaptationError,
  PluginError,
} from "@ws/core";
import type { GatewayConfig, SearchConfig } from "@ws/core";
import {
  AccountKeySchema,
  DEFAULT_MODEL_ROUTES,
  ModelPricesSchema,
  ModelRoutesSchema,
  XHS_STAGE_LABELS,
  type XhsStage,
} from "@ws/shared";
import {
  convertToModelMessages,
  createUIMessageStreamResponse,
  tool,
  type UIMessage,
} from "ai";
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { Hono } from "hono";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { mountRadarRoutes } from "./radar-routes.js";
import { mountLayoutRoutes } from "./layout-routes.js";
import { createWechatResearchDeps, mountSourceRoutes } from "./source-routes.js";
import { mountModelRoutes } from "./model-routes.js";
import { mountOpsRoutes } from "./ops-routes.js";
import { mountWechatRoutes } from "./wechat-routes.js";
import { mountReferenceRoutes } from "./reference-routes.js";
import { mountDashboardRoutes } from "./dashboard-routes.js";
import { mountMpToolsRoutes } from "./mp-tools-routes.js";
import { mountMyWorksRoutes } from "./my-works-routes.js";
import { mountProjectRoutes } from "./project-routes.js";
import { mountPluginRoutes } from "./plugin-routes.js";
import { mountAdaptationRoutes } from "./adaptation-routes.js";
import { mountWorkFactRoutes } from "./work-fact-routes.js";

function redact(err: unknown) {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.replace(/sk-[A-Za-z0-9_-]+/g, "[redacted]");
}

function newId(prefix: string) {
  return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
}

/**
 * 对话级联网搜索工具。
 * 与流水线阶段用的是同一套检索实现（Tavily / Firecrawl / Keenable 自动降级），
 * 区别只是这里不依赖期次上下文，任何对话都能用。
 */
function conversationWebSearch(cfg: SearchConfig) {
  return tool({
    description:
      "联网搜索最新事实、官方规则、消费案例与数据出处（优先 Tavily/Firecrawl，未配 Key 自动走 Keenable 免密搜索）。只读不写库。",
    inputSchema: z.object({
      query: z.string().min(1).describe("搜索关键词，建议包含具体事件、平台规则或数据维度"),
      maxResults: z.number().int().min(1).max(10).optional().describe("返回条数，默认 5"),
    }),
    execute: async ({ query, maxResults }) => {
      return webSearchWithFallback(cfg, { query, maxResults });
    },
  });
}

/** 对话级网页正文抓取。 */
function conversationWebFetch(cfg: SearchConfig) {
  return tool({
    description:
      "抓取指定网页 URL 的正文内容，用于核实新闻原文、平台规则或案例细节。只读不写库。",
    inputSchema: z.object({
      url: z.string().url().describe("要读取正文的网页链接（http/https）"),
    }),
    execute: async ({ url }) => {
      return webFetchWithFallback(cfg, { url });
    },
  });
}

export function createApp(
  db: Db,
  opts: { sqlite: Sqlite; repoRoot: string; dataDir?: string },
) {
  const app = new Hono();
  const { sqlite, repoRoot } = opts;
  // 隔离验收必须能指定临时目录，否则会写到仓库 data/ 下；resolve 同时兼容相对与绝对路径
  const dataDir = opts.dataDir ?? path.resolve(repoRoot, process.env.DATA_DIR ?? "data");

  /**
   * 全局错误映射：schema 校验与跨模块守卫抛出的 ProjectError / AdaptationError
   * 若不在各路由的 try/catch 内，就会落到 Hono 默认的 500，把「参数不合法」
   * 与「账号条件不满足」「入口已回退」混为一谈。此处统一还原成正确的 4xx。
   */
  app.onError((err, c) => {
    if (err && typeof err === "object" && "name" in err && err.name === "ZodError") {
      return c.json({ error: "请求参数校验失败", code: "invalid", details: (err as { issues?: unknown }).issues ?? [] }, 400);
    }
    if (err instanceof ProjectError || err instanceof AdaptationError || err instanceof PluginError) {
      const status =
        err.code === "not_found"
          ? 404
          : err.code === "forbidden"
            ? 403
            : err.code === "conflict" || err.code === "needs_review"
              ? 409
              : 400;
      return c.json({ error: err.message, code: err.code }, status as never);
    }
    return c.json({ error: redact(err) }, 500);
  });

  // M6: 远程安全访问中间件（严格遵循用户策略：仅手动开启开关 enabled=true 时生效）
  app.use("/api/*", async (c, next) => {
    const cfg = readRemoteAuthConfig(db);
    if (!cfg.enabled) {
      return next();
    }
    const pathname = new URL(c.req.url, "http://127.0.0.1").pathname;
    if (isRemoteAuthExemptPath(pathname)) {
      return next();
    }
    const csrf = checkCsrfOrigin({
      method: c.req.method,
      origin: c.req.header("origin"),
      host: c.req.header("host"),
      secFetchSite: c.req.header("sec-fetch-site"),
    });
    if (!csrf.ok) {
      return c.json({ error: csrf.reason ?? "CSRF 校验未通过" }, 403);
    }
    const authHeader = c.req.header("authorization") ?? "";
    const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    const cookieHeader = c.req.header("cookie") ?? "";
    const cookieMatch = cookieHeader.match(/(?:^|;\s*)ws_remote_token=([^;]+)/);
    const cookieToken = cookieMatch?.[1] ? decodeURIComponent(cookieMatch[1]) : "";
    const token = bearer || cookieToken || c.req.header("x-ws-remote-token") || "";
    if (!verifyRemoteSessionToken(db, token)) {
      return c.json(
        {
          error: "需要远程访问身份验证（请输入访问口令或企微/飞书动态验证码）",
          code: "REMOTE_AUTH_REQUIRED",
        },
        401,
      );
    }
    return next();
  });

  mountRadarRoutes(app, db, sqlite);
  mountLayoutRoutes(app, db, sqlite);
  mountSourceRoutes(app, db);
  mountModelRoutes(app, db);
  mountOpsRoutes(app, db, { sqlite, repoRoot, dataDir });
  mountWechatRoutes(app, db);
  mountReferenceRoutes(app, db, { dataDir, repoRoot });
  mountDashboardRoutes(app, db, { dataDir });
  mountMpToolsRoutes(app, db);
  mountMyWorksRoutes(app, db);
  mountProjectRoutes(app, db, { dataDir });
  mountPluginRoutes(app, db, { dataDir });
  mountAdaptationRoutes(app, db, { dataDir });
  mountWorkFactRoutes(app, db, sqlite);

  app.get("/api/health", (c) =>
    c.json({ ok: true, service: "self-media-workplace", ts: new Date().toISOString() }),
  );

  app.get("/api/settings", (c) => {
    const settings = readAppSettings(db);
    return c.json(settings);
  });

  app.patch("/api/settings", async (c) => {
    const body = await c.req.json();
    if (body.lastAccount) {
      const account = AccountKeySchema.parse(body.lastAccount);
      writeLastAccount(db, account);
    }
    if (body.gateway) {
      const routes = body.gateway.routes
        ? ModelRoutesSchema.parse({ ...DEFAULT_MODEL_ROUTES, ...body.gateway.routes })
        : undefined;
      writeGatewaySettings(db, {
        baseUrl: body.gateway.baseUrl,
        costApprovalThresholdUsd: body.gateway.costApprovalThresholdUsd,
        routes,
        modelPrices: body.gateway.modelPrices
          ? ModelPricesSchema.parse(body.gateway.modelPrices)
          : undefined,
      });
    }
    return c.json(readAppSettings(db));
  });

  app.get("/api/models", async (c) => {
    try {
      const settings = readAppSettings(db);
      // 拉清单也要走目录里的「文本生成」默认网关（多网关时以它为准）
      const gateway = routeFromCatalog(db, "text", {
        legacyModelId: settings.gateway.routes.writing.primary,
        timeoutMs: settings.gateway.routes.writing.timeoutMs,
      }).gateway;
      const models = await listGatewayModels(gateway);
      return c.json({ models });
    } catch (err) {
      return c.json({ models: [], error: redact(err) }, 502);
    }
  });

  app.post("/api/settings/test-connection", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const started = Date.now();
    try {
      const settings = readAppSettings(db);
      // 测试连接：默认测目录里的文本默认模型；显式传 model 时测那个。
      // 配置解析失败必须与上游调用失败分开，避免把“未配置模型”报成网络问题。
      let baseRoute;
      try {
        baseRoute = routeFromCatalog(db, "text", {
          legacyModelId: settings.gateway.routes.writing.primary,
          timeoutMs: settings.gateway.routes.writing.timeoutMs,
        });
      } catch (err) {
        return c.json({
          ok: false,
          latencyMs: Date.now() - started,
          stage: "configuration",
          message: redact(err),
        });
      }
      const result = await testGatewayConnection(
        { gateway: baseRoute.gateway, routes: settings.gateway.routes },
        typeof body.model === "string" && body.model.trim() ? body.model.trim() : baseRoute.modelId,
      );
      return c.json(result);
    } catch (err) {
      return c.json(
        {
          ok: false,
          latencyMs: Date.now() - started,
          stage: "configuration",
          message: redact(err),
        },
        500,
      );
    }
  });

  // --- M1: read & workspace/account APIs ---
  /** 账号配置体检：只查配置完整性，不做真实平台登录检查 */
  app.get("/api/accounts/config-health", (c) => {
    try {
      return c.json({ accounts: checkAccountConfigs(db) });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  // --- 创作空间（Space）API：空间 ⊃ 多平台账号 ---
  // 与旧的 /api/workspaces/tabs（1 账号 = 1 页签）区分，空间层统一走 /api/spaces。
  app.get("/api/spaces", (c) => {
    return c.json({ spaces: listWorkspaces(db) });
  });

  app.get("/api/spaces/:id", (c) => {
    const space = getWorkspace(db, c.req.param("id"));
    if (!space) return c.json({ error: "空间不存在" }, 404);
    return c.json({ space });
  });

  app.post("/api/spaces", async (c) => {
    try {
      const space = createWorkspace(db, await c.req.json());
      return c.json({ ok: true, space });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.patch("/api/spaces/:id", async (c) => {
    try {
      const space = updateWorkspace(db, c.req.param("id"), await c.req.json());
      return c.json({ ok: true, space });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.delete("/api/spaces/:id", (c) => {
    try {
      const result = deleteWorkspace(db, c.req.param("id"));
      return c.json({ ok: true, ...result });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  /** 前端跨平台自动定位：给定空间与平台，返回该平台账号（无则 null）。 */
  app.get("/api/spaces/:id/account", (c) => {
    const platform = c.req.query("platform");
    if (platform !== "xhs" && platform !== "wechat_mp" && platform !== "undecided") {
      return c.json({ error: "platform 不合法" }, 400);
    }
    const account = pickSpaceAccount(db, c.req.param("id"), platform, {
      includeInactive: c.req.query("includeInactive") === "1",
    });
    return c.json({ account });
  });

  app.get("/api/accounts", (c) => {
    const includeInactive = c.req.query("includeInactive") === "1";
    const rows = listAccounts(db, { includeInactive });
    // 账号被删除后，关系表里可能留下指向已不存在账号的孤儿记录：
    // 只返回两端都真实存在的关系，避免前端拿到「和幽灵账号的关系」。
    const existingIds = new Set(
      db.select({ id: accounts.id }).from(accounts).all().map((r) => r.id),
    );
    const relations = db
      .select()
      .from(accountRelations)
      .all()
      .filter((r) => existingIds.has(r.accountA) && existingIds.has(r.accountB));
    return c.json({ accounts: rows, relations });
  });

  app.post("/api/accounts", async (c) => {
    try {
      const body = await c.req.json();
      const created = createAccount(db, body);
      return c.json({ ok: true, ...created });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  /**
   * 为刚创建的账号生成「账号定位画像」初稿，避免新账号是空壳、Agent 没有上下文。
   * 失败不阻塞账号创建，前端会提示可稍后手动新增。
   */
  app.post("/api/accounts/:id/bootstrap-profile", async (c) => {
    try {
      const id = c.req.param("id");
      const settings = readAppSettings(db);
      const baseRoute = routeFromCatalog(db, "text", {
        legacyModelId: settings.gateway.routes.writing.primary,
        timeoutMs: settings.gateway.routes.writing.timeoutMs,
      });
      const draft = await generateAccountProfileDraft(db, id, {
        gateway: baseRoute.gateway,
        modelId: baseRoute.modelId,
        timeoutMs: 45_000,
      });
      return c.json({ ok: true, spec: draft.spec, mode: draft.mode });
    } catch (err) {
      return c.json({ error: redact(err) }, 500);
    }
  });

  app.patch("/api/accounts/:id", async (c) => {
    try {
      const body = await c.req.json();
      const account = updateAccount(db, c.req.param("id"), body);
      return c.json({ ok: true, account });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.post("/api/accounts/:id/status", async (c) => {
    try {
      const body = z
        .object({ status: z.enum(["active", "inactive"]) })
        .parse(await c.req.json());
      const result = setAccountStatus(db, c.req.param("id"), body.status);
      return c.json({ ok: true, ...result });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  /**
   * 删除账号（不可逆）。删除前用 better-sqlite3 backup 做一致性快照，
   * 备份失败则中止删除，避免「删了但没备份」的裸奔状态。
   */
  app.delete("/api/accounts/:id", async (c) => {
    try {
      const id = c.req.param("id");
      try {
        await sqlite.backup(path.join(dataDir, `app.db.bak-delete-${Date.now()}`));
      } catch (err) {
        return c.json({ error: `快照备份失败，已中止删除：${redact(err)}` }, 500);
      }
      const result = deleteAccount(db, id, { dataDir });
      return c.json({ ok: true, ...result });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.get("/api/specs", (c) => {
    const key = AccountKeySchema.safeParse(c.req.query("account"));
    const accountKey = key.success ? key.data : undefined;
    const includeArchived = c.req.query("includeArchived") === "true";
    const includeWorkspace = c.req.query("includeWorkspace") === "true";
    const workspaceId = c.req.query("workspace") || null;
    const rows = listAccountSpecs(db, {
      accountKey,
      workspaceId,
      includeArchived,
      includeWorkspace,
    });
    return c.json({
      specs: rows.map((r) => ({
        ...r,
        // 兼容旧字段
        bodyPreview: r.body.slice(0, 400),
      })),
    });
  });

  app.post("/api/specs", async (c) => {
    try {
      const body = await c.req.json();
      const spec = createAccountSpec(db, body, sqlite);
      return c.json({ ok: true, spec });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  // 必须注册在 PUT /api/specs/:id 之前，否则 "reorder" 会被当成 :id 匹配。
  app.put("/api/specs/reorder", async (c) => {
    try {
      const body = z
        .object({ account: AccountKeySchema, specIds: z.array(z.string().min(1)) })
        .parse(await c.req.json());
      const specs = reorderAccountSpecs(db, body.account, body.specIds);
      return c.json({ ok: true, specs });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.put("/api/specs/:id", async (c) => {
    try {
      const body = await c.req.json();
      const spec = updateAccountSpec(db, c.req.param("id"), body, sqlite, c.req.query("workspace"));
      return c.json({ ok: true, spec });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.patch("/api/specs/:id/active", async (c) => {
    try {
      const body = z.object({ active: z.boolean() }).parse(await c.req.json());
      const spec = setAccountSpecActive(db, c.req.param("id"), body.active, sqlite, c.req.query("workspace"));
      return c.json({ ok: true, spec });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.delete("/api/specs/:id", (c) => {
    try {
      deleteAccountSpec(db, c.req.param("id"), sqlite, c.req.query("workspace"));
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  /**
   * 爆款拆解：把一篇「参考素材」拆成可执行选题候选，写入当前账号选题池。
   * 只拆解 kind=reference 的素材；模型输出解析失败或为空时不落库。
   */
  app.post("/api/specs/:id/decompose", async (c) => {
    try {
      const id = c.req.param("id");
      const body = await c.req.json().catch(() => ({}));
      const settings = readAppSettings(db);
      const baseRoute = routeFromCatalog(db, "text", {
        legacyModelId: settings.gateway.routes.writing.primary,
        timeoutMs: settings.gateway.routes.writing.timeoutMs,
      });
      const result = await decomposeReference(db, {
        specId: id,
        accountKey: typeof body.account === "string" ? body.account : settings.lastAccount,
        gateway: baseRoute.gateway,
        modelId: baseRoute.modelId,
        timeoutMs: 45_000,
      });
      return c.json({ ok: true, ...result });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.get("/api/ip-characters", (c) => {
    const key = AccountKeySchema.safeParse(c.req.query("account"));
    const accountKey = key.success ? key.data : undefined;
    const workspaceId = c.req.query("workspace") || null;
    const characters = listIpCharacters(db, { accountKey, workspaceId });
    return c.json({ characters });
  });

  app.post("/api/ip-characters", async (c) => {
    try {
      const body = await c.req.json();
      const character = createIpCharacter(db, body);
      return c.json({ ok: true, character });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  // 同上：必须早于 PUT /api/ip-characters/:id 注册。
  app.put("/api/ip-characters/reorder", async (c) => {
    try {
      const body = z
        .object({ account: AccountKeySchema, characterIds: z.array(z.string().min(1)) })
        .parse(await c.req.json());
      const characters = reorderIpCharacters(db, body.account, body.characterIds);
      return c.json({ ok: true, characters });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.put("/api/ip-characters/:id", async (c) => {
    try {
      const body = await c.req.json();
      const character = updateIpCharacter(db, c.req.param("id"), body, c.req.query("workspace"));
      return c.json({ ok: true, character });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.patch("/api/ip-characters/:id/active", async (c) => {
    try {
      const body = z.object({ active: z.boolean() }).parse(await c.req.json());
      const character = setIpCharacterActive(db, c.req.param("id"), body.active, c.req.query("workspace"));
      return c.json({ ok: true, character });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.delete("/api/ip-characters/:id", (c) => {
    try {
      deleteIpCharacter(db, c.req.param("id"), c.req.query("workspace"));
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  /**
   * 账户页判断「小助手能否工作」：只检查文本模型路由与密钥是否配置，
   * 不做真实调用。未配置时前端把 IP 形象引导降级为手动路径。
   */
  app.get("/api/agent/availability", (c) => {
    try {
      const s = readAppSettings(db);
      const route = routeFromCatalog(db, "text", {
        legacyModelId: s.gateway.routes.writing.primary,
        timeoutMs: s.gateway.routes.writing.timeoutMs,
      });
      const available = Boolean(route.gateway.apiKey?.trim());
      return c.json({ ok: true, available, modelId: available ? route.modelId : null });
    } catch {
      return c.json({ ok: true, available: false, modelId: null });
    }
  });

  /**
   * 后台任务消耗统计：今日 / 近 7 天 / 全部，按能力分组 + 最近明细。
   * 顺带清理 90 天前的旧记录，防本地账本无限膨胀。
   */
  app.get("/api/agent-runs/stats", (c) => {
    pruneAgentRuns(db);
    return c.json({ stats: getAgentRunStats(db) });
  });

  /**
   * 上传一张「IP 形象」参考图（账号级，不属于任何一期内容）。
   * 供账户页「形象」Tab 与 IP 形象弹窗使用；同一账号内按 sha256 去重。
   */
  app.post("/api/assets/upload", async (c) => {
    const key = AccountKeySchema.safeParse(c.req.query("account"));
    if (!key.success) return c.json({ error: "missing or invalid account" }, 400);
    const acct = resolveAccount(db, key.data);

    const contentType = c.req.header("content-type") ?? "";
    if (!contentType.includes("multipart/form-data")) {
      return c.json({ error: "需要 multipart/form-data" }, 400);
    }

    try {
      const form = await c.req.parseBody();
      const file = form.file;
      if (!file || typeof file === "string") {
        return c.json({ error: "缺少 file" }, 400);
      }
      const filename = file.name || "upload.png";
      const ext = path.extname(filename).toLowerCase();
      if (![".jpg", ".jpeg", ".png", ".webp"].includes(ext)) {
        return c.json({ error: "只支持 jpg / png / webp" }, 400);
      }
      const bytes = Buffer.from(await file.arrayBuffer());
      if (bytes.length === 0) return c.json({ error: "文件为空" }, 400);
      if (bytes.length > 10 * 1024 * 1024) {
        return c.json({ error: "单张不能超过 10MB" }, 400);
      }

      const { asset, reused } = registerIpRefImage(db, {
        accountId: acct.id,
        accountSlug: acct.slug,
        dataDir,
        filename,
        bytes,
      });
      return c.json({
        ok: true,
        reused,
        asset: { id: asset.id, path: asset.path, sha256: asset.sha256 },
      });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.get("/api/accounts/reference-assets", (c) => {
    const key = AccountKeySchema.safeParse(c.req.query("account"));
    if (!key.success) return c.json({ error: "missing or invalid account" }, 400);
    const assets = listAccountImageAssets(db, key.data);
    return c.json({ assets });
  });

  app.get("/api/skills", (c) => {
    return c.json({ skills: listSkills(db) });
  });

  // 挂载：把技能指派到某个或某几个生产阶段（传空数组 = 取消挂载）
  app.put("/api/skills/:id/stages", async (c) => {
    const body = z
      .object({ stages: z.array(z.string()) })
      .parse(await c.req.json());
    try {
      const r = setSkillStages(db, c.req.param("id"), body.stages);
      return c.json({ ok: true, ...r });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  // 选题池：默认「当前账号 + 未分配」；scope=space 时「空间内全部账号 + 未分配」。
  // 未分配（account_id IS NULL）是全局的，跨空间可见；空间级隔离需加字段（见 docs/27 ③）。
  app.get("/api/topics", (c) => {
    const key = AccountKeySchema.safeParse(c.req.query("account"));
    const scope = c.req.query("scope") === "space" ? "space" : "account";
    /** L1：按工作空间查询。未分配账号的选题靠 topics.workspace_id 归属，不能全局混用 */
    const workspaceParam = c.req.query("workspace") || null;
    const accountId = key.success ? resolveAccountOrNull(db, key.data)?.id : undefined;
    const rows = (() => {
      if (workspaceParam) {
        const allAccts = listAccounts(db, { includeInactive: true });
        const spaceAccountIds = allAccts
          .filter((a) => a.workspaceId === workspaceParam)
          .map((a) => a.id);
        const conds = [eq(topics.workspaceId, workspaceParam)];
        if (spaceAccountIds.length) conds.push(inArray(topics.accountId, spaceAccountIds));
        return db
          .select()
          .from(topics)
          .where(or(...conds))
          .all();
      }
      if (!accountId) return db.select().from(topics).all();
      if (scope === "space") {
        const allAccts = listAccounts(db, { includeInactive: true });
        const current = allAccts.find((a) => a.id === accountId);
        const spaceId = current?.workspaceId ?? listWorkspaces(db)[0]?.id ?? null;
        const spaceAccountIds = allAccts
          .filter((a) => a.workspaceId === spaceId)
          .map((a) => a.id);
        const conds = spaceId ? [eq(topics.workspaceId, spaceId)] : [];
        if (spaceAccountIds.length) conds.push(inArray(topics.accountId, spaceAccountIds));
        if (!conds.length) return [];
        return db
          .select()
          .from(topics)
          .where(or(...conds))
          .all();
      }
      /* 单账号视图：本账号的选题 + 本空间内未分配账号的选题（不再跨空间） */
      const acct = listAccounts(db, { includeInactive: true }).find((a) => a.id === accountId);
      const accountConds = [eq(topics.accountId, accountId)];
      if (acct?.workspaceId) {
        accountConds.push(
          and(isNull(topics.accountId), eq(topics.workspaceId, acct.workspaceId))!,
        );
      }
      return db
        .select()
        .from(topics)
        .where(or(...accountConds))
        .all();
    })();
    /**
     * 「为什么值得写」来源：热点打分时给出的理由（radar_items.scoreReason）。
     * 选题池卡片要能回答「这条凭什么进池」，否则只有一句角度、无法判断该不该立项。
     * 用 topics.id ← radar_items.topicId 反向关联，一条选题最多对应一条热点。
     */
    const originByTopic = new Map<string, { why: string | null; source: string | null }>();
    if (rows.length) {
      const origins = db
        .select({
          topicId: radarItems.topicId,
          why: radarItems.scoreReason,
          source: radarItems.sourceName,
        })
        .from(radarItems)
        .where(
          inArray(
            radarItems.topicId,
            rows.map((t) => t.id),
          ),
        )
        .all();
      for (const o of origins) {
        if (!o.topicId) continue;
        originByTopic.set(o.topicId, { why: o.why, source: o.source });
      }
    }
    /**
     * 立项分发目标（topic_targets）：一题多号时在卡片上显性化「主次/双原生」。
     * 单平台选题也写一行（role=primary），所以已立项的选题 targets.length >= 1。
     */
    const targetsByTopic = new Map<string, { accountId: string; role: string; status: string }[]>();
    if (rows.length) {
      const tts = db
        .select({
          topicId: topicTargets.topicId,
          accountId: topicTargets.accountId,
          role: topicTargets.role,
          status: topicTargets.status,
        })
        .from(topicTargets)
        .where(inArray(topicTargets.topicId, rows.map((t) => t.id)))
        .all();
      for (const tt of tts) {
        const arr = targetsByTopic.get(tt.topicId) ?? [];
        arr.push({ accountId: tt.accountId, role: tt.role, status: tt.status });
        targetsByTopic.set(tt.topicId, arr);
      }
    }
    const contentByTopic = new Map<string, { code: string; status: string; updatedAt: string }>();
    if (rows.length > 0) {
      const projects = db.select({ id: contentProjects.id, topicId: contentProjects.topicId, status: contentProjects.status, updatedAt: contentProjects.updatedAt })
        .from(contentProjects).where(inArray(contentProjects.topicId, rows.map((t) => t.id))).all();
      const projectIds = projects.map((p) => p.id);
      const firstWorks = projectIds.length > 0
        ? db.select({ id: contentWorks.id, projectId: contentWorks.projectId, title: contentWorks.title, status: contentWorks.status, updatedAt: contentWorks.updatedAt })
          .from(contentWorks).where(inArray(contentWorks.projectId, projectIds)).all()
        : [];
      for (const project of projects) {
        const work = firstWorks.filter((item) => item.projectId === project.id)
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
        const display = work ?? project;
        if (!project.topicId) continue;
        contentByTopic.set(project.topicId, {
          code: project.id,
          status: display.status,
          updatedAt: display.updatedAt,
        });
      }
    }
    return c.json({
      topics: rows
        .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))
        .map((t) => ({
          id: t.id,
          accountId: t.accountId,
          title: t.title,
          angle: t.angle,
          score: t.score,
          status: t.status,
          plannedDate: t.plannedDate,
          strategy: t.strategy,
          /** 进池理由（来自热点打分），没有来源热点时为 null */
          why: originByTopic.get(t.id)?.why ?? null,
          sourceName: originByTopic.get(t.id)?.source ?? null,
          /** 已立项内容的期次与状态，供日历角标使用；未立项为 null */
          contentCode: contentByTopic.get(t.id)?.code ?? null,
          contentStatus: contentByTopic.get(t.id)?.status ?? null,
          /** 立项分发目标（topic_targets），一题多号时用于显性化 */
          targets: targetsByTopic.get(t.id) ?? [],
        })),
    });
  });

  // 手动新建选题（01 §7.1 第 4 项）
  app.post("/api/topics", async (c) => {
    const body = z
      .object({
        account: AccountKeySchema.nullable().optional(),
        workspace: z.string().trim().min(1).nullable().optional(),
        title: z.string().min(1),
        angle: z.string().optional(),
        plannedDate: z.string().nullable().optional(),
      })
      .parse(await c.req.json());
    try {
      const topic = createTopic(db, {
        account: body.account ?? null,
        workspaceId: body.workspace ?? null,
        title: body.title,
        angle: body.angle,
        plannedDate: body.plannedDate ?? null,
      });
      return c.json({ topic });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  // 更新选题（内容日历拖拽改期）
  app.patch("/api/topics/:id", async (c) => {
    const body = z
      .object({
        plannedDate: z.string().nullable().optional(),
        title: z.string().min(1).optional(),
        angle: z.string().nullable().optional(),
      })
      .parse(await c.req.json());
    try {
      const topic = updateTopic(db, c.req.param("id"), body);
      return c.json({ topic });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  // 选题立项：创建一期内容，回到内容页的立项阶段（默认回填初始 brief 草稿）
  app.post("/api/topics/:id/launch", async (c) => {
    const body = z
      .object({
        account: AccountKeySchema.nullable().optional(),
        title: z.string().optional(),
        angle: z.string().optional(),
        prefillBrief: z.boolean().optional(),
      })
      .parse(await c.req.json());
    try {
      const r = launchTopic(db, {
        topicId: c.req.param("id"),
        account: body.account ?? null,
        title: body.title,
        angle: body.angle,
        prefillBrief: body.prefillBrief ?? true,
      });
      return c.json({ ok: true, created: r.created, projectId: r.projectId, workId: r.workId, notes: r.notes });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  // 一题多号立项：同一选题在多个平台账号各开一期（各期独立 native，写 topic_targets 多行）
  app.post("/api/topics/:id/launch-multi", async (c) => {
    const body = z
      .object({
        accounts: z.array(AccountKeySchema).min(1),
        prefillBrief: z.boolean().optional(),
      })
      .parse(await c.req.json());
    try {
      const r = launchTopicMulti(db, {
        topicId: c.req.param("id"),
        accounts: body.accounts,
        prefillBrief: body.prefillBrief ?? true,
      });
      return c.json({ ok: true, results: r.results, codes: r.codes, projectId: r.projectId, workId: r.workId });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.get("/api/search", (c) => {
    const q = c.req.query("q") ?? "";
    const key = AccountKeySchema.safeParse(c.req.query("account"));
    const accountId = key.success ? resolveAccountOrNull(db, key.data)?.id : undefined;
    try {
      const hits = searchFts(sqlite, q, { accountId, workspaceId: c.req.query("workspace") ?? undefined, limit: 40 });
      return c.json({ hits });
    } catch (err) {
      return c.json({ hits: [], error: redact(err) }, 400);
    }
  });

  app.get("/api/chat/session", (c) => {
    const key = AccountKeySchema.safeParse(c.req.query("account"));
    const accountKey = key.success
      ? (resolveAccountOrNull(db, key.data)?.slug ?? key.data)
      : undefined;
    const contentCode = c.req.query("contentCode")?.trim() || null;

    const conds = [eq(chatSessions.status, "active")];
    if (contentCode) {
      conds.push(eq(chatSessions.contentCode, contentCode));
    } else {
      conds.push(isNull(chatSessions.contentCode));
      if (accountKey) conds.push(eq(chatSessions.accountKey, accountKey));
    }

    const rows = db
      .select()
      .from(chatSessions)
      .where(and(...conds))
      .all();
    const row = rows.sort((a, b) =>
      (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
    )[0];
    if (!row) {
      return c.json({ id: null, messages: [] });
    }
    return c.json({
      id: row.id,
      messages: JSON.parse(row.messages) as UIMessage[],
    });
  });

  app.post("/api/chat/session/reset", async (c) => {
    const body = z
      .object({
        account: AccountKeySchema.optional(),
        contentCode: z.string().nullable().optional(),
      })
      .parse(await c.req.json().catch(() => ({})));
    const contentCode = body.contentCode?.trim() || null;
    const accountKey = body.account
      ? (resolveAccountOrNull(db, body.account)?.slug ?? body.account)
      : undefined;
    const conds = [eq(chatSessions.status, "active")];
    if (contentCode) {
      conds.push(eq(chatSessions.contentCode, contentCode));
    } else {
      conds.push(isNull(chatSessions.contentCode));
      if (accountKey) conds.push(eq(chatSessions.accountKey, accountKey));
    }
    db.update(chatSessions)
      .set({ status: "archived", updatedAt: new Date().toISOString() })
      .where(and(...conds))
      .run();
    return c.json({ ok: true });
  });

  app.post("/api/chat", async (c) => {
    const body = z
      .object({
        id: z.string().optional(),
        messages: z.array(z.any()),
        accountKey: AccountKeySchema.optional(),
        contentCode: z.string().optional(),
        /** 热点广场的条目 id：带上它时挂载 radar 只读工具（混合式方案） */
        radarItemId: z.string().trim().min(1).optional(),
        /** 界面上点了「换模型」重试 */
        preferFallback: z.boolean().optional(),
        /** 对话框里显式选的模型 key（`<gatewayId>:<modelId>`，多网关同名时精确路由） */
        modelKey: z.string().trim().min(1).optional(),
        /** 对话框里显式选的模型 ID（覆盖默认模型） */
        modelId: z.string().trim().min(1).optional(),
        /** 思考档位：none / low / medium / high / xhigh / max */
        reasoningEffort: z.string().trim().min(1).optional(),
        /** 是否把联网搜索工具挂给 Agent */
        webSearch: z.boolean().optional(),
        /** 账号页场景：ip-character = 首次创建 IP 形象的对话引导（无 content） */
        scene: z.string().trim().min(1).optional(),
      })
      .parse(await c.req.json());

    const settings = readAppSettings(db);
    let acct = resolveAccount(db, body.accountKey ?? settings.lastAccount);
    let gateway: GatewayConfig;
    /** 目录解析出的「文本生成」默认模型（显式选择时会被覆盖） */
    let catalogDefaultModelId: string;
    /** 目录解析出的同网关备用模型；同网关只有这一个模型时为空 */
    let catalogFallbackModelId: string | undefined;
    try {
      // 起点：模型目录「文本生成」的默认网关（目录没配时才回退 .env）
      const baseRoute = routeFromCatalog(db, "text", {
        legacyModelId: settings.gateway.routes.writing.primary,
        timeoutMs: settings.gateway.routes.writing.timeoutMs,
      });
      gateway = baseRoute.gateway;
      catalogDefaultModelId = baseRoute.modelId;
      catalogFallbackModelId = baseRoute.route.fallback;
    } catch (err) {
      return c.json({ error: redact(err) }, 500);
    }

    /**
     * 模型解析顺序（需求：agent 每次运行首先使用默认模型）：
     *   1. 用户在对话框里显式选的模型（modelKey 优先，其次 modelId）
     *   2. 「文本生成」类配置的默认网关 + 默认模型
     *   3. 旧的 writing 路由主模型（兼容期兜底）
     */
    const catalog = readModelCatalogWithSecrets(db);
    const explicitModelKey: string | null = body.modelKey?.trim() || null;
    /** 用户在对话框里显式选的模型：优先级最高，失败也不自动换 */
    let explicitModelId: string | null = body.modelId?.trim() || null;
    /** 最终实际要用的模型（显式选择优先，其次目录默认） */
    let selectedModelId: string | null = explicitModelId;
    const textDefaults = catalog.defaults.text;

    const applyGateway = (gatewayId: string) => {
      const gw = catalog.gateways.find((g) => g.id === gatewayId);
      if (!gw) return false;
      gateway = {
        baseUrl: gw.baseUrl,
        apiKey: catalog.gatewaySecrets[gw.id]?.trim() || gateway.apiKey,
        protocol: gw.protocol,
        requestProtocol: gw.requestProtocol,
      };
      return true;
    };

    // 1. 显式选择：优先按 modelKey 精确匹配网关与模型，其次按 modelId 匹配
    if (explicitModelKey) {
      const hitByKey = catalog.models.find((m) => m.key === explicitModelKey);
      if (hitByKey && applyGateway(hitByKey.gatewayId)) {
        explicitModelId = hitByKey.modelId;
        selectedModelId = hitByKey.modelId;
      }
    }
    if (explicitModelId && !explicitModelKey) {
      const hit = catalog.models.find(
        (m) => m.modelId === explicitModelId && m.category === "text",
      );
      if (hit) {
        applyGateway(hit.gatewayId);
      } else {
        // 目录里没有这个模型（可能是旧配置里的裸模型 ID）：按裸 ID 处理
        const legacyHit = catalog.models.find((m) => m.modelId === explicitModelId);
        if (legacyHit) applyGateway(legacyHit.gatewayId);
      }
    }

    // 2. 文本生成的默认模型（用户在对话框没选时用它）
    if (!explicitModelId && textDefaults.modelKey) {
      const m = catalog.models.find((x) => x.key === textDefaults.modelKey);
      if (m && applyGateway(m.gatewayId)) {
        selectedModelId = m.modelId;
      }
    }
    // 2b. 只配了默认网关（或默认模型已失效）→ 取该网关下的第一个文本模型
    if (!explicitModelId && !selectedModelId && textDefaults.gatewayId) {
      const first = catalog.models.find(
        (m) => m.category === "text" && m.gatewayId === textDefaults.gatewayId,
      );
      if (first && applyGateway(first.gatewayId)) {
        selectedModelId = first.modelId;
      }
    }

    const targetCode = null;
    const content = null;
    const accountKey = acct.slug;

    let sessionId = body.id ?? newId("chat");
    let existing = db
      .select()
      .from(chatSessions)
      .where(eq(chatSessions.id, sessionId))
      .get();
    // 防止旧会话 ID 跨期次或跨账号串写
    if (
      existing &&
      ((existing.contentCode ?? null) !== targetCode ||
        (!targetCode && existing.accountKey !== accountKey))
    ) {
      sessionId = newId("chat");
      existing = undefined;
    }
    if (!existing) {
      db.insert(chatSessions)
        .values({
          id: sessionId,
          accountKey,
          contentCode: targetCode,
          title: targetCode ? `${targetCode} 会话` : "Hello Agent",
          messages: JSON.stringify(body.messages),
        })
        .run();
    } else {
      db.update(chatSessions)
        .set({
          messages: JSON.stringify(body.messages),
          accountKey,
          contentCode: targetCode,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(chatSessions.id, sessionId))
        .run();
    }

    const runId = newId("run");
    db.insert(agentRuns)
      .values({
        id: runId,
        workspaceId: workspaceIdForAccount(db, acct.id),
        agent: "hello",
        stage: null,
        model: selectedModelId ?? catalogDefaultModelId,
        messages: JSON.stringify(body.messages),
        status: "running",
      })
      .run();

    try {
      const modelMessages = await convertToModelMessages(body.messages as UIMessage[]);
      let usedModel = selectedModelId ?? catalogDefaultModelId;
      let usedFallback = false;
      let failoverReason: string | undefined;
      let streamError: string | undefined;
      const specContext = loadActiveSpecContext(db, accountKey);

      let system: string | undefined;
      let tools: Record<string, unknown> | undefined;
      /**
       * 非期次场景（热点单条 / 热点浏览 / IP 形象引导）统一走声明式注册表。
       * 新增场景只需在 `packages/core/src/kernel/scenes.ts` 注册，不再改本文件的分支。
       */
      const sceneResult = resolveScene({
        db,
        account: { name: acct.name, slug: acct.slug },
        specContext,
        hasContent: false,
        radarItemId: body.radarItemId,
        scene: body.scene,
      });
      if (sceneResult) {
        if (sceneResult.tools) tools = { ...(tools ?? {}), ...sceneResult.tools };
        system = sceneResult.system;
      }

      // 对话框里的「联网搜索」开关：给会话挂上 web_search / web_fetch
      if (body.webSearch) {
        // 流水线阶段已挂了 web_search 就不重复挂
        const hasSearch = tools ? "web_search" in tools : false;
        if (!hasSearch) {
          const searchCfg = readSearchConfig(db);
          tools = {
            ...(tools ?? {}),
            web_search: conversationWebSearch(searchCfg),
            web_fetch: conversationWebFetch(searchCfg),
          };
        }
      }

      /**
       * 路由**只从模型目录派生**。
       * - writing.primary = 用户在对话框选的模型（若有），否则目录默认模型
       * - writing.fallback = 同网关同类的第二个模型（由 `routeFromCatalog` 解析）。
       *   用户**显式选了模型**时不带：自己选的模型失败不该被偷偷换掉，
       *   这种情况下 router 的 `!override` 条件也会直接跳过切换。
       * vision / image / qc 在别的接口各自按目录解析，这里只保留结构完整。
       */
      const effectiveRoutes = {
        writing: {
          primary: selectedModelId ?? catalogDefaultModelId,
          // 用 explicitModelId（用户真的点选过）判断，而不是 selectedModelId——
          // 后者在目录有默认网关时会被自动填成"该类第一个模型"，不是用户选择。
          ...(explicitModelId || !catalogFallbackModelId
            ? {}
            : { fallback: catalogFallbackModelId }),
          timeoutMs: settings.gateway.routes.writing.timeoutMs,
        },
        vision: {
          primary: selectedModelId ?? catalogDefaultModelId,
          timeoutMs: settings.gateway.routes.vision.timeoutMs,
        },
        image: {
          primary: selectedModelId ?? catalogDefaultModelId,
          timeoutMs: settings.gateway.routes.image.timeoutMs,
        },
        qc: {
          primary: selectedModelId ?? catalogDefaultModelId,
          timeoutMs: settings.gateway.routes.qc.timeoutMs,
        },
      };

      /**
       * IP 形象引导的 6 轮硬上限：从第 5 条用户消息起进入收敛模式，
       * 强制本次回复内调用 propose_ip_character，避免无限追问。
       * （第 5 条回答后就是第 6 轮回复，此时必须出草案。）
       */
      const isIpScene = body.scene === "ip-character";
      const ipUserTurns = isIpScene
        ? (body.messages as Array<{ role?: string }>).filter((m) => m.role === "user").length
        : 0;
      const ipConverge = isIpScene && ipUserTurns >= 5;
      if (ipConverge && system) {
        system +=
          "\n\n【最后一轮】这是第 6 轮，必须立即调用 propose_ip_character 提交草案：先用一句简短的中文说明（例如「我按目前的信息整理了一版」），再调用工具；缺失的信息用「可稍后补充」占位，不要再追问。";
      }

      const terminalToolName = ipConverge ? "propose_ip_character" : undefined;
      const maxSteps = ipConverge ? 3 : tools ? 8 : 3;

      const result = await streamHelloAgent({
        ctx: { gateway, routes: effectiveRoutes },
        messages: modelMessages,
        specContext,
        accountLabel: acct.name,
        system,
        tools,
        maxSteps,
        terminalToolName,
        maxOutputTokens: 1200,
        preferFallback: body.preferFallback,
        // 只有用户显式选的模型才覆盖路由；目录默认模型仍走路由以保留备用切换
        modelOverride: explicitModelId,
        reasoningEffort: body.reasoningEffort,
        onResolvedModel: (info) => {
          usedModel = info.modelId;
          usedFallback = info.usedFallback;
          failoverReason = info.failoverReason;
        },
      });

      result.consumeStream();

      // 结束后写运行记录：真实 token 用量、按单价表估算的费用（无单价 = 未知）
      const finalizeRun = async (messages: unknown[], finishReason?: string) => {
        let usage = null;
        try {
          usage = await result.totalUsage;
        } catch {
          usage = null;
        }
        const cost = estimateTextCost(settings.gateway.modelPrices, usedModel, usage);
        const runFailed = Boolean(streamError);
        updateAgentRunStatus(
          db,
          runId,
          runFailed ? "failed" : "done",
          {
            model: usedModel,
            messages: JSON.stringify(messages),
            usage: JSON.stringify({
              usedFallback,
              failoverReason: failoverReason ?? null,
              error:
                streamError ??
                null,
              finishReason: finishReason ?? null,
              inputTokens: cost.inputTokens,
              outputTokens: cost.outputTokens,
              costUsd: cost.costUsd,
            }),
            cost: cost.costUsd ?? 0,
          },
        );
      };

      return createUIMessageStreamResponse({
        stream: result.toUIMessageStream({
          originalMessages: body.messages as UIMessage[],
          // 输出到一半断掉：不能无缝续上，标为失败，前端给「重试 / 换模型」
          onError: (error) => {
            streamError = redact(error);
            return `生成中断：${streamError}`;
          },
          onFinish: ({ messages, finishReason }) => {
            db.update(chatSessions)
              .set({
                messages: JSON.stringify(messages),
                updatedAt: new Date().toISOString(),
              })
              .where(eq(chatSessions.id, sessionId))
              .run();
            void finalizeRun(messages, finishReason);
          },
        }),
        headers: {
          "X-Chat-Session-Id": sessionId,
          "X-Agent-Run-Id": runId,
          // 已切到备用模型时告诉前端（中文需编码）
          "X-Model-Used": encodeURIComponent(usedModel),
          ...(usedFallback ? { "X-Model-Fallback": "1" } : {}),
        },
      });
    } catch (err) {
      updateAgentRunStatus(db, runId, "failed", {
        usage: JSON.stringify({ error: redact(err) }),
      });
      return c.json({ error: redact(err) }, 502);
    }
  });

  app.post("/api/chat/tool-result", async (c) => {
    const body = z
      .object({
        runId: z.string().optional(),
        toolName: z.string(),
        approved: z.boolean(),
        contentCode: z.string().optional(),
        input: z.record(z.string(), z.unknown()).optional(),
        output: z.unknown().optional(),
      })
      .parse(await c.req.json());

    const id = body.runId ?? newId("run");

    const approvalNote = body.approved ? "已记录（旧期次审批已退役）" : "已拒绝，未写入任何数据";
    const approvalApplyOk: boolean | null = null;

    db.insert(agentRuns)
      .values({
        id,
        agent: "hello",
        stage: "tool",
        model: null,
        messages: JSON.stringify([body]),
        status: body.approved ? "done" : "rejected",
        usage: JSON.stringify({ toolName: body.toolName, note: approvalNote }),
        cost: 0,
      })
      .run();

    return c.json({
      ok: true,
      id,
      note: approvalNote,
    });
  });

  return app;
}
