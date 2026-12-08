import { jobs, type Db, type Sqlite } from "@ws/db";
import {
  attachNotificationBus,
  buildEpisodeReview,
  buildWeeklyReport,
  CREATOR_LOGIN_URLS,
  detectLocalChromeBin,
  dispatchNotification,
  getMetricsOverview,
  importMetricsCsv,
  launchDedicatedChrome,
  listAccounts,
  listPublications,
  PUBLICATION_STATES,
  readAppSettings,
  readChromeCollectConfig,
  readNotificationConfig,
  readSystemSchedules,
  recordContentMetric,
  recordFollowerSnapshot,
  runChromeReadOnlyCollect,
  runSystemDoctor,
  testNotificationChannel,
  upsertPublication,
  capturePublicationSnapshot,
  writeChromeCollectConfig,
  writeNotificationConfig,
  writeSystemSchedules,
  getRemoteAuthPublicStatus,
  issueRemoteSession,
  requestRemoteOtp,
  revokeAllRemoteSessions,
  verifyRemoteLogin,
  verifyRemoteSessionToken,
  writeRemoteAuthConfig,
  buildScriptableLoaderSnippet,
  buildScriptableWidgetCode,
  buildWidgetPayload,
  readWidgetConfig,
  verifyWidgetToken,
  writeWidgetConfig,
  getConversionOverview,
  importConversionsCsv,
  recordConversionDaily,
  upsertContentCampaign,
  writeConversionShopConfig,
  resetWorkspaceData,
  ResetFailure,
} from "@ws/core";
import type { Hono } from "hono";
import { z } from "zod";
import { isJobSchedulerRunning, reloadJobScheduler, syncSystemScheduleJobs } from "./job-scheduler.js";

function redact(err: unknown) {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.replace(/sk-[A-Za-z0-9_-]+/g, "[redacted]");
}

/**
 * 运营与监控路由（对标麦田 M1–M5）：
 * - M1: /api/metrics/* 数据表现、同龄复盘与周报
 * - M2: /api/notifications/* 企微/飞书 Webhook 通知中心
 * - M3: /api/contents/:code/publications* 多平台发布记录与防重锁
 * - M4: /api/system/doctor, /api/system/schedules 体检与调度热配置
 * - M5: /api/collect/chrome/* 只读浏览器数据回采
 */
export function mountOpsRoutes(
  app: Hono,
  db: Db,
  opts: { sqlite: Sqlite; repoRoot: string; dataDir: string },
) {
  const { dataDir } = opts;

  // ---------------- P8: 清空重置工作台（保留模型/数据源配置） ----------------
  app.post("/api/system/reset", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const confirm = String((body as { confirm?: unknown }).confirm ?? "").trim();
    if (confirm !== "重置工作台") {
      return c.json({ error: "确认文本不正确，请输入「重置工作台」" }, 400);
    }
    try {
      const result = resetWorkspaceData(db, dataDir);
      return c.json({ ok: true, ...result });
    } catch (err) {
      if (err instanceof ResetFailure) {
        return c.json({ ok: false, ...err.result }, 500);
      }
      return c.json({ ok: false, error: redact(err) }, 500);
    }
  });

  // ---------------- M1: 真实数据与同龄复盘 ----------------
  app.get("/api/metrics/overview", (c) => {
    try {
      const accountKey = c.req.query("account") ?? readAppSettings(db).lastAccount;
      return c.json(getMetricsOverview(db, { accountKey }));
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.post("/api/metrics/record", async (c) => {
    try {
      const body = z
        .object({
          contentCode: z.string().min(1).optional(),
          accountId: z.string().nullable().optional(),
          workId: z.string().min(1).optional(),
          platform: z.string().optional(),
          day: z.string().optional(),
          views: z.union([z.number(), z.string()]).nullable().optional(),
          likes: z.union([z.number(), z.string()]).nullable().optional(),
          comments: z.union([z.number(), z.string()]).nullable().optional(),
          favorites: z.union([z.number(), z.string()]).nullable().optional(),
          shares: z.union([z.number(), z.string()]).nullable().optional(),
          /** 注册数（可选）：存入 extra.registrations，供「每万播放注册」使用 */
          registrations: z.union([z.number(), z.string()]).nullable().optional(),
          collectedAt: z.string().optional(),
        })
        .parse(await c.req.json());
      if (!body.contentCode && !body.workId) return c.json({ error: "缺少 contentCode 或 workId" }, 400);
      const { registrations, workId, ...rest } = body;
      const metric = recordContentMetric(db, {
        ...rest,
        contentCode: body.contentCode ?? workId!,
        source: "manual",
        extra:
          registrations == null || registrations === ""
            ? {}
            : { registrations: Number(registrations) },
      });
      return c.json({ ok: true, metric });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.post("/api/metrics/import-csv", async (c) => {
    try {
      const body = z
        .object({
          csv: z.string().min(1),
          defaultPlatform: z.string().optional(),
        })
        .parse(await c.req.json());
      const result = importMetricsCsv(db, {
        csv: body.csv,
        defaultPlatform: body.defaultPlatform,
        source: "csv",
      });
      return c.json({ ok: true, ...result });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.post("/api/metrics/followers", async (c) => {
    try {
      const body = z
        .object({
          accountKey: z.string().optional(),
          platform: z.string().optional(),
          day: z.string().optional(),
          total: z.union([z.number(), z.string()]),
          gain: z.union([z.number(), z.string()]).nullable().optional(),
          loss: z.union([z.number(), z.string()]).nullable().optional(),
          source: z.enum(["live", "backfill", "manual"]).optional(),
        })
        .parse(await c.req.json());
      const accountKey = body.accountKey ?? readAppSettings(db).lastAccount;
      const result = recordFollowerSnapshot(db, { ...body, accountKey });
      return c.json({ ok: true, ...result });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.get("/api/metrics/review/:code", (c) => {
    try {
      const code = c.req.param("code");
      const age = Number(c.req.query("age") ?? "1");
      const review = buildEpisodeReview(db, code, Number.isFinite(age) ? age : 1);
      return c.json({ ok: true, review });
    } catch (err) {
      return c.json({ error: redact(err) }, 404);
    }
  });

  app.get("/api/metrics/weekly", (c) => {
    try {
      const accountKey = c.req.query("account") || undefined;
      const report = buildWeeklyReport(db, { accountKey });
      return c.json({ ok: true, report });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  // ---------------- M2: 企微 + 飞书 Webhook 通知中心 ----------------
  attachNotificationBus(db);

  app.get("/api/notifications/config", (c) => {
    return c.json({ ok: true, config: readNotificationConfig(db) });
  });

  app.put("/api/notifications/config", async (c) => {
    try {
      const body = z
        .object({
          enabled: z.boolean().optional(),
          wecomWebhook: z.string().optional(),
          feishuWebhook: z.string().optional(),
          events: z
            .object({
              awaitingConfirm: z.boolean().optional(),
              published: z.boolean().optional(),
              error: z.boolean().optional(),
              digest: z.boolean().optional(),
            })
            .optional(),
        })
        .parse(await c.req.json());
      const config = writeNotificationConfig(db, body);
      return c.json({ ok: true, config });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.post("/api/notifications/test", async (c) => {
    try {
      const body = z
        .object({
          channel: z.enum(["wecom", "feishu"]),
          webhook: z.string().optional(),
        })
        .parse(await c.req.json());
      const result = await testNotificationChannel(db, body.channel, body.webhook);
      return c.json({ ok: result.ok, result, config: readNotificationConfig(db) });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.post("/api/notifications/send-weekly", async (c) => {
    try {
      const body = z
        .object({ accountKey: z.string().optional() })
        .parse(await c.req.json().catch(() => ({})));
      const report = buildWeeklyReport(db, { accountKey: body.accountKey });
      const res = await dispatchNotification(db, report.summaryText, {
        eventKind: "digest",
        force: true,
      });
      return c.json({ ok: true, report, dispatch: res });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  // ---------------- M3: 多平台发布记录 + 防重锁 + 链接回填 ----------------
  app.get("/api/contents/:code/publications", (c) => {
    try {
      const items = listPublications(db, c.req.param("code"));
      return c.json({ ok: true, publications: items });
    } catch (err) {
      return c.json({ error: redact(err) }, 404);
    }
  });

  app.put("/api/contents/:code/publications/:platform", async (c) => {
    try {
      const body = z
        .object({
          state: z.enum(PUBLICATION_STATES),
          plannedAt: z.string().nullable().optional(),
          publishedAt: z.string().nullable().optional(),
          publishedTitle: z.string().nullable().optional(),
          url: z.string().nullable().optional(),
          detail: z.string().nullable().optional(),
          screenshotPath: z.string().nullable().optional(),
          force: z.boolean().optional(),
        })
        .parse(await c.req.json());
      const publication = upsertPublication(db, {
        contentCode: c.req.param("code"),
        platform: c.req.param("platform"),
        ...body,
      });
      return c.json({ ok: true, publication });
    } catch (err) {
      const msg = redact(err);
      const status = msg.includes("防重锁") ? 409 : 400;
      return c.json({ error: msg }, status);
    }
  });

  /**
   * F5：用当前最新草稿覆盖该平台的发布文案快照。
   * 正常流程下快照在平台首次进入已填好/待点发布/已定时/已发布时自动捕获；
   * 这里是「确认以现在这版为准」的手动入口。
   */
  app.post("/api/contents/:code/publications/:platform/snapshot", (c) => {
    try {
      const publication = capturePublicationSnapshot(
        db,
        c.req.param("code"),
        c.req.param("platform"),
      );
      return c.json({ ok: true, publication });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  // ---------------- M4: 系统体检（Doctor）+ 自动调度热配置 ----------------
  app.get("/api/system/doctor", (c) => {
    try {
      const report = runSystemDoctor(db, {
        schedulerActive: isJobSchedulerRunning(),
      });
      return c.json({ ok: true, report });
    } catch (err) {
      return c.json({ error: redact(err) }, 500);
    }
  });

  app.get("/api/system/schedules", (c) => {
    return c.json({
      ok: true,
      schedules: readSystemSchedules(db),
      running: isJobSchedulerRunning(),
    });
  });

  /**
   * 最近任务执行（借鉴麦田系统页的「已处理到」）。
   *
   * 回答的是用户真正会问的那句：「我的日报到底跑了没？」
   * 按 type 取最近一条——同一类任务会不断入队，全量列出来只会淹没重点。
   * 注意 lastRunAt 只在成功时写（失败走重试分支），所以界面上要写「上次成功」。
   */
  app.get("/api/system/jobs", (c) => {
    const rows = db.select().from(jobs).all();
    const latest = new Map<string, (typeof rows)[number]>();
    for (const r of rows) {
      const ts = r.lastRunAt ?? r.nextRunAt ?? r.updatedAt ?? "";
      const prev = latest.get(r.type);
      const prevTs = prev ? (prev.lastRunAt ?? prev.nextRunAt ?? prev.updatedAt ?? "") : "";
      if (!prev || ts > prevTs) latest.set(r.type, r);
    }
    return c.json({
      ok: true,
      running: isJobSchedulerRunning(),
      jobs: [...latest.values()].map((j) => ({
        id: j.id,
        type: j.type,
        status: j.status,
        mode: j.mode,
        lastRunAt: j.lastRunAt,
        nextRunAt: j.nextRunAt,
        error: j.error,
        attempts: j.attempts,
      })),
    });
  });

  app.put("/api/system/schedules", async (c) => {
    try {
      const ruleSchema = z.union([
        z.object({ mode: z.literal("interval"), minutes: z.number().int().min(1).max(1440) }),
        z.object({ mode: z.literal("daily"), times: z.array(z.string()).min(1) }),
      ]);
      const body = z
        .object({
          enabled: z.boolean(),
          radar: ruleSchema,
          metricsCollect: ruleSchema,
          weeklyDigest: z.object({
            enabled: z.boolean(),
            weekday: z.number().int().min(0).max(6),
            time: z.string(),
          }),
          expectedUpdatedAt: z.string().nullable().optional(),
        })
        .parse(await c.req.json());

      const input = {
        enabled: body.enabled,
        radar: body.radar,
        metricsCollect: body.metricsCollect,
        weeklyDigest: body.weeklyDigest,
      };
      const schedules = writeSystemSchedules(db, input, {
        expectedUpdatedAt: body.expectedUpdatedAt,
        beforeCommit: () => syncSystemScheduleJobs(db, { ...input, updatedAt: new Date().toISOString() }),
      });
      const { running } = reloadJobScheduler(db);
      return c.json({ ok: true, schedules, running });
    } catch (err) {
      const status =
        typeof err === "object" && err && "status" in err && Number((err as { status: unknown }).status) === 409
          ? 409
          : 400;
      return c.json({ error: redact(err) }, status);
    }
  });

  // ---------------- M5: 小红书 / 公众号只读自动采数（独立 Chrome Profile + CDP） ----------------
  app.get("/api/collect/chrome/status", (c) => {
    const accountSlug = c.req.query("account") ?? readAppSettings(db).lastAccount;
    const acct = listAccounts(db).find((a) => a.slug === accountSlug || a.id === accountSlug);
    const chromeBin = detectLocalChromeBin();
    const config = readChromeCollectConfig(db, acct?.slug ?? accountSlug, dataDir);
    return c.json({
      ok: true,
      chromeAvailable: Boolean(chromeBin),
      chromeBin,
      platform: acct?.platform ?? "xhs",
      loginUrl: CREATOR_LOGIN_URLS[acct?.platform ?? "xhs"] ?? CREATOR_LOGIN_URLS.xhs,
      config,
    });
  });

  app.put("/api/collect/chrome/config", async (c) => {
    try {
      const body = z
        .object({
          account: z.string().optional(),
          enabled: z.boolean().optional(),
          port: z.number().int().min(1024).max(65535).optional(),
          expectedIdentity: z.string().optional(),
        })
        .parse(await c.req.json());
      const accountSlug = body.account ?? readAppSettings(db).lastAccount;
      const config = writeChromeCollectConfig(db, accountSlug, dataDir, {
        enabled: body.enabled,
        port: body.port,
        expectedIdentity: body.expectedIdentity,
      });
      return c.json({ ok: true, config });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.post("/api/collect/chrome/open-login", async (c) => {
    try {
      const body = z
        .object({ account: z.string().optional() })
        .parse(await c.req.json().catch(() => ({})));
      const accountSlug = body.account ?? readAppSettings(db).lastAccount;
      const acct = listAccounts(db).find((a) => a.slug === accountSlug || a.id === accountSlug);
      const cfg = readChromeCollectConfig(db, acct?.slug ?? accountSlug, dataDir);
      const loginUrl = CREATOR_LOGIN_URLS[acct?.platform ?? "xhs"] ?? CREATOR_LOGIN_URLS.xhs!;
      const launched = await launchDedicatedChrome({
        profileDir: cfg.profileDir,
        port: cfg.port,
        openUrl: loginUrl,
      });
      return c.json({ ok: true, ...launched, loginUrl });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.post("/api/collect/chrome/run", async (c) => {
    try {
      const body = z
        .object({ account: z.string().optional() })
        .parse(await c.req.json().catch(() => ({})));
      const accountSlug = body.account ?? readAppSettings(db).lastAccount;
      const result = await runChromeReadOnlyCollect(db, {
        accountSlug,
        dataDir,
      });
      return c.json({ ok: true, result });
    } catch (err) {
      const msg = redact(err);
      const status = msg.includes("正在采集中") ? 409 : 400;
      return c.json({ error: msg }, status);
    }
  });

  // ---------------- M6: 远程安全访问（口令 / 企微或飞书验证码登录 + 隧道状态） ----------------
  app.get("/api/auth/remote/status", (c) => {
    const authHeader = c.req.header("authorization") ?? "";
    const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    const cookieHeader = c.req.header("cookie") ?? "";
    const cookieMatch = cookieHeader.match(/(?:^|;\s*)ws_remote_token=([^;]+)/);
    const cookieToken = cookieMatch?.[1] ? decodeURIComponent(cookieMatch[1]) : "";
    const token = bearer || cookieToken || c.req.header("x-ws-remote-token") || "";
    const status = getRemoteAuthPublicStatus(db);
    const authenticated = !status.enabled || verifyRemoteSessionToken(db, token);
    return c.json({ ok: true, status, authenticated });
  });

  app.put("/api/auth/remote/config", async (c) => {
    try {
      const body = z
        .object({
          enabled: z.boolean().optional(),
          passcode: z.string().optional(),
          clearPasscode: z.boolean().optional(),
          allowWebhookOtp: z.boolean().optional(),
          sessionTtlDays: z.number().int().min(1).max(90).optional(),
          tunnelEnabled: z.boolean().optional(),
          tunnelTargetUrl: z.string().optional(),
        })
        .parse(await c.req.json());
      writeRemoteAuthConfig(db, body);
      // 若开启鉴权，为当前操作者自动签发一个有效会话，避免开启瞬间把自己踢出
      let issued: { token: string; expiresAt: string } | null = null;
      if (body.enabled) {
        const status = getRemoteAuthPublicStatus(db);
        if (status.enabled) {
          issued = issueRemoteSession(db, { ip: "config-operator" });
          c.header(
            "Set-Cookie",
            `ws_remote_token=${encodeURIComponent(issued.token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${status.sessionTtlDays * 86400}`,
          );
        }
      }
      return c.json({
        ok: true,
        status: getRemoteAuthPublicStatus(db),
        ...(issued ? { token: issued.token, expiresAt: issued.expiresAt } : {}),
      });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.post("/api/auth/remote/request-otp", async (c) => {
    try {
      const ip =
        c.req.header("cf-connecting-ip") ??
        c.req.header("x-forwarded-for") ??
        "127.0.0.1";
      const res = await requestRemoteOtp(db, { ip });
      return c.json(res);
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.post("/api/auth/remote/login", async (c) => {
    try {
      const body = z
        .object({
          mode: z.enum(["passcode", "otp"]),
          secret: z.string().min(1),
        })
        .parse(await c.req.json());
      const ip =
        c.req.header("cf-connecting-ip") ??
        c.req.header("x-forwarded-for") ??
        "127.0.0.1";
      const session = verifyRemoteLogin(db, {
        mode: body.mode,
        secret: body.secret,
        ip,
      });
      const status = getRemoteAuthPublicStatus(db);
      c.header(
        "Set-Cookie",
        `ws_remote_token=${encodeURIComponent(session.token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${status.sessionTtlDays * 86400}`,
      );
      return c.json({ ok: true, token: session.token, expiresAt: session.expiresAt });
    } catch (err) {
      return c.json({ error: redact(err) }, 401);
    }
  });

  app.post("/api/auth/remote/logout", (c) => {
    revokeAllRemoteSessions(db);
    c.header("Set-Cookie", "ws_remote_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
    return c.json({ ok: true, status: getRemoteAuthPublicStatus(db) });
  });

  // ---------------- M7: iOS Scriptable 只读数据小组件 ----------------
  app.get("/api/widget", (c) => {
    const token =
      c.req.query("token") ??
      c.req.header("x-widget-token") ??
      (c.req.header("authorization")?.replace(/^Bearer\s+/i, "") || "");
    if (!verifyWidgetToken(db, token)) {
      return c.json({ error: "无效或未启用的只读 widgetToken" }, 401);
    }
    try {
      const accountKey = c.req.query("account") ?? readAppSettings(db).lastAccount;
      return c.json(buildWidgetPayload(db, { accountKey }));
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.get("/api/widget/code", (c) => {
    const token =
      c.req.query("token") ??
      c.req.header("x-widget-token") ??
      (c.req.header("authorization")?.replace(/^Bearer\s+/i, "") || "");
    if (!verifyWidgetToken(db, token)) {
      return c.text("// Unauthorized widgetToken", 401);
    }
    c.header("Content-Type", "application/javascript; charset=utf-8");
    return c.body(buildScriptableWidgetCode());
  });

  app.get("/api/widget/config", (c) => {
    const accountKey = c.req.query("account") ?? readAppSettings(db).lastAccount;
    const cfg = readWidgetConfig(db);
    const loaderCode = buildScriptableLoaderSnippet({
      baseUrl: cfg.baseUrl,
      token: cfg.token,
      accountSlug: accountKey,
    });
    return c.json({
      ok: true,
      config: cfg,
      loaderCode,
      preview: buildWidgetPayload(db, { accountKey }),
    });
  });

  app.put("/api/widget/config", async (c) => {
    try {
      const body = z
        .object({
          enabled: z.boolean().optional(),
          baseUrl: z.string().optional(),
          rotateToken: z.boolean().optional(),
          account: z.string().optional(),
        })
        .parse(await c.req.json());
      const cfg = writeWidgetConfig(db, body);
      const accountKey = body.account ?? readAppSettings(db).lastAccount;
      const loaderCode = buildScriptableLoaderSnippet({
        baseUrl: cfg.baseUrl,
        token: cfg.token,
        accountSlug: accountKey,
      });
      return c.json({
        ok: true,
        config: cfg,
        loaderCode,
        preview: buildWidgetPayload(db, { accountKey }),
      });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  // ---------------- M9: 商业转化归因（UTM Campaign / 店铺防串库 / 销售转化看板） ----------------
  app.get("/api/conversions/overview", (c) => {
    try {
      const accountKey = c.req.query("account") ?? readAppSettings(db).lastAccount;
      return c.json({ ok: true, ...getConversionOverview(db, { accountKey }) });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.put("/api/conversions/shop-config", async (c) => {
    try {
      const body = z
        .object({
          account: z.string().optional(),
          expectedShopName: z.string().optional(),
          defaultLandingUrl: z.string().optional(),
        })
        .parse(await c.req.json());
      const accountSlug = body.account ?? readAppSettings(db).lastAccount;
      const acct = listAccounts(db).find((a) => a.slug === accountSlug || a.id === accountSlug);
      const shopConfig = writeConversionShopConfig(db, acct?.slug ?? accountSlug, {
        expectedShopName: body.expectedShopName,
        defaultLandingUrl: body.defaultLandingUrl,
      });
      return c.json({ ok: true, shopConfig });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.post("/api/conversions/campaign", async (c) => {
    try {
      const body = z
        .object({
          contentCode: z.string().min(1).optional(),
          workId: z.string().min(1).optional(),
          targetUrl: z.string().optional(),
          shopName: z.string().nullable().optional(),
          clicks: z.union([z.number(), z.string()]).nullable().optional(),
          leads: z.union([z.number(), z.string()]).nullable().optional(),
          orders: z.union([z.number(), z.string()]).nullable().optional(),
          grossYuan: z.union([z.number(), z.string()]).nullable().optional(),
          refundYuan: z.union([z.number(), z.string()]).nullable().optional(),
        })
        .parse(await c.req.json());
      if (!body.contentCode && !body.workId) return c.json({ error: "缺少 contentCode 或 workId" }, 400);
      const campaign = upsertContentCampaign(db, { ...body, contentCode: body.contentCode ?? body.workId!, source: "manual" });
      return c.json({ ok: true, campaign });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.post("/api/conversions/daily", async (c) => {
    try {
      const body = z
        .object({
          accountKey: z.string().optional(),
          day: z.string().optional(),
          shopName: z.string().optional(),
          visitors: z.union([z.number(), z.string()]).nullable().optional(),
          leads: z.union([z.number(), z.string()]).nullable().optional(),
          orders: z.union([z.number(), z.string()]).nullable().optional(),
          grossYuan: z.union([z.number(), z.string()]).nullable().optional(),
          refundYuan: z.union([z.number(), z.string()]).nullable().optional(),
        })
        .parse(await c.req.json());
      const record = recordConversionDaily(db, { ...body, source: "manual" });
      return c.json({ ok: true, record });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.post("/api/conversions/import-csv", async (c) => {
    try {
      const body = z
        .object({
          csv: z.string().min(1),
          shopName: z.string().optional(),
        })
        .parse(await c.req.json());
      const res = importConversionsCsv(db, body);
      return c.json({ ok: true, ...res });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });
}
