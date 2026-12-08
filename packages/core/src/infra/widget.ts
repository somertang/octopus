import { accountFollowers, accounts, contentWorks, pluginRuns, platformAdaptations, settings, workMetricDaily, workPublications, type Db } from "@ws/db";
import { and, desc, eq, gte } from "drizzle-orm";
import crypto from "node:crypto";
import { readAppSettings } from "../settings.js";
import { resolveAccount } from "../accounts.js";
import { workspaceIdForAccount } from "../specs.js";

const WIDGET_CONFIG_KEY = "widget.config";

export type WidgetConfig = {
  enabled: boolean;
  token: string;
  baseUrl: string;
  updatedAt: string;
};

export type WidgetPayload = {
  generatedAt: string;
  account: {
    id: string;
    slug: string;
    name: string;
    platform: string;
  };
  followers: {
    total: number | null;
    gain7d: number | null;
  };
  totals: {
    views: number;
    interactions: number;
    interactionRate: number | null;
  };
  tasks: {
    awaitingConfirm: number;
    readyToPublish: number;
  };
  latestEpisode: {
    code: string;
    displayCode: string;
    title: string;
    views: number;
    interactions: number;
    interactionRate: number | null;
    latestDay: string | null;
  } | null;
};

function generateToken(): string {
  return `wgt_${crypto.randomBytes(16).toString("hex")}`;
}

export function readWidgetConfig(db: Db): WidgetConfig {
  const raw = db
    .select()
    .from(settings)
    .where(eq(settings.key, WIDGET_CONFIG_KEY))
    .get()?.value;
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<WidgetConfig>;
      if (typeof parsed.token === "string" && parsed.token.startsWith("wgt_")) {
        return {
          enabled: parsed.enabled ?? true,
          token: parsed.token,
          baseUrl:
            typeof parsed.baseUrl === "string" && parsed.baseUrl.trim()
              ? parsed.baseUrl.trim().replace(/\/+$/, "")
              : "http://127.0.0.1:8787",
          updatedAt:
            typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
        };
      }
    } catch {
      // fallthrough to initialize
    }
  }
  const initial: WidgetConfig = {
    enabled: true,
    token: generateToken(),
    baseUrl: "http://127.0.0.1:8787",
    updatedAt: new Date().toISOString(),
  };
  db.insert(settings)
    .values({ key: WIDGET_CONFIG_KEY, value: JSON.stringify(initial) })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: JSON.stringify(initial), updatedAt: initial.updatedAt },
    })
    .run();
  return initial;
}

export function writeWidgetConfig(
  db: Db,
  patch: { enabled?: boolean; baseUrl?: string; rotateToken?: boolean },
): WidgetConfig {
  const current = readWidgetConfig(db);
  const next: WidgetConfig = {
    enabled: patch.enabled ?? current.enabled,
    token: patch.rotateToken ? generateToken() : current.token,
    baseUrl:
      typeof patch.baseUrl === "string" && patch.baseUrl.trim()
        ? patch.baseUrl.trim().replace(/\/+$/, "")
        : current.baseUrl,
    updatedAt: new Date().toISOString(),
  };
  db.insert(settings)
    .values({ key: WIDGET_CONFIG_KEY, value: JSON.stringify(next) })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: JSON.stringify(next), updatedAt: next.updatedAt },
    })
    .run();
  return next;
}

/**
 * 校验只读 widgetToken（仅用于 /api/widget*，绝不授予任何后台管理写权限）。
 */
export function verifyWidgetToken(db: Db, candidate: string | null | undefined): boolean {
  if (!candidate || typeof candidate !== "string") return false;
  const cfg = readWidgetConfig(db);
  if (!cfg.enabled) return false;
  return candidate.trim() === cfg.token;
}

/**
 * 构建 iOS Scriptable 小组件所需的只读聚合 JSON。
 */
export function buildWidgetPayload(
  db: Db,
  opts: { accountKey?: string } = {},
): WidgetPayload {
  const accountKey = opts.accountKey ?? readAppSettings(db).lastAccount;
  let account;
  try { account = resolveAccount(db, accountKey); }
  catch {
    return {
      generatedAt: new Date().toISOString(),
      account: { id: "", slug: accountKey, name: "未绑定账号", platform: "" },
      followers: { total: null, gain7d: null },
      totals: { views: 0, interactions: 0, interactionRate: null },
      tasks: { awaitingConfirm: 0, readyToPublish: 0 }, latestEpisode: null,
    };
  }
  const workspaceId = workspaceIdForAccount(db, account.id);
  const since = new Date(Date.now() - 7 * 86400_000).toISOString().slice(0, 10);
  const followerRows = db.select().from(accountFollowers).where(and(
    eq(accountFollowers.accountId, account.id), gte(accountFollowers.day, since),
  )).orderBy(accountFollowers.day).all();
  const latestFollowers = followerRows.at(-1);
  const earliestFollowers = followerRows[0];
  const metricRows = db.select().from(workMetricDaily).where(and(
    eq(workMetricDaily.workspaceId, workspaceId), eq(workMetricDaily.accountId, account.id),
  )).orderBy(desc(workMetricDaily.day)).all();
  const views = metricRows.reduce((sum, row) => sum + (row.views ?? 0), 0);
  const interactions = metricRows.reduce((sum, row) => sum + (row.likes ?? 0) + (row.comments ?? 0) + (row.favorites ?? 0) + (row.shares ?? 0), 0);
  const awaitingConfirm = db.select({ id: platformAdaptations.id }).from(platformAdaptations).where(and(
    eq(platformAdaptations.workspaceId, workspaceId), eq(platformAdaptations.accountId, account.id), eq(platformAdaptations.status, "draft"),
  )).all().length + db.select({ id: pluginRuns.id }).from(pluginRuns).where(and(
    eq(pluginRuns.workspaceId, workspaceId), eq(pluginRuns.status, "awaiting_confirm"),
  )).all().length;
  const publishedWorkIds = db.select({ workId: workPublications.workId }).from(workPublications).where(and(
    eq(workPublications.workspaceId, workspaceId), eq(workPublications.accountId, account.id), eq(workPublications.state, "published"),
  )).all().map((r) => r.workId);
  const readyToPublish = db.select({ id: platformAdaptations.id, workId: platformAdaptations.workId }).from(platformAdaptations).where(and(
    eq(platformAdaptations.workspaceId, workspaceId), eq(platformAdaptations.accountId, account.id), eq(platformAdaptations.status, "confirmed"),
  )).all().filter((row) => !publishedWorkIds.includes(row.workId)).length;
  const withData = metricRows[0];
  return {
    generatedAt: new Date().toISOString(),
    account: { id: account.id, slug: account.slug, name: account.name, platform: account.platform },
    followers: {
      total: latestFollowers?.total ?? null,
      gain7d: latestFollowers && earliestFollowers ? latestFollowers.total - earliestFollowers.total : null,
    },
    totals: { views, interactions, interactionRate: views > 0 ? interactions / views : null },
    tasks: { awaitingConfirm, readyToPublish },
    latestEpisode: withData ? {
      code: withData.workId, displayCode: withData.workId, title: db.select({ title: contentWorks.title }).from(contentWorks).where(eq(contentWorks.id, withData.workId)).get()?.title ?? "",
      views: withData.views ?? 0,
      interactions: (withData.likes ?? 0) + (withData.comments ?? 0) + (withData.favorites ?? 0) + (withData.shares ?? 0),
      interactionRate: (withData.views ?? 0) > 0 ? ((withData.likes ?? 0) + (withData.comments ?? 0) + (withData.favorites ?? 0) + (withData.shares ?? 0)) / (withData.views ?? 1) : null,
      latestDay: withData.day,
    } : null,
  };
}

/**
 * 生成 iOS Scriptable 24 行自动更新 Loader（复刻麦田 web.mjs /widget 架构）。
 * 手机端仅需粘贴一次，后续小组件 UI 升级由服务端 /api/widget/code 自动下发并带本地离线缓存。
 */
export function buildScriptableLoaderSnippet(params: {
  baseUrl: string;
  token: string;
  accountSlug?: string;
}): string {
  const base = params.baseUrl.replace(/\/+$/, "");
  const acct = params.accountSlug || "xhs";
  return [
    "// Octopus 自媒体工作台 · iOS Scriptable 自动更新小组件 Loader",
    `const BASE = ${JSON.stringify(base)};`,
    `const TOKEN = ${JSON.stringify(params.token)};`,
    `const ACCOUNT = (args.widgetParameter || ${JSON.stringify(acct)}).trim();`,
    "const fm = FileManager.local();",
    "const cachePath = fm.joinPath(fm.documentsDirectory(), 'octopus-widget-core.js');",
    "let code = null;",
    "try {",
    "  const req = new Request(`${BASE}/api/widget/code?token=${encodeURIComponent(TOKEN)}`);",
    "  req.timeoutInterval = 8;",
    "  const fetched = await req.loadString();",
    "  if (fetched && fetched.includes('renderOctopusWidget')) {",
    "    code = fetched;",
    "    fm.writeString(cachePath, code);",
    "  }",
    "} catch (e) {}",
    "if (!code && fm.fileExists(cachePath)) code = fm.readString(cachePath);",
    "if (!code) {",
    "  const w = new ListWidget();",
    "  w.addText('Octopus 离线：请检查服务地址与 Token');",
    "  Script.setWidget(w);",
    "} else {",
    "  const run = new Function('BASE', 'TOKEN', 'ACCOUNT', `return (async () => { ${code}\\nreturn await renderOctopusWidget(BASE, TOKEN, ACCOUNT); })()`);",
    "  Script.setWidget(await run(BASE, TOKEN, ACCOUNT));",
    "}",
    "Script.complete();",
  ].join("\n");
}

/**
 * 服务端下发给 Scriptable 的渲染核心脚本。
 */
export function buildScriptableWidgetCode(): string {
  return [
    "async function renderOctopusWidget(BASE, TOKEN, ACCOUNT) {",
    "  const req = new Request(`${BASE}/api/widget?token=${encodeURIComponent(TOKEN)}&account=${encodeURIComponent(ACCOUNT)}`);",
    "  req.timeoutInterval = 8;",
    "  const data = await req.loadJSON();",
    "  const w = new ListWidget();",
    "  const grad = new LinearGradient();",
    "  grad.colors = [new Color('#141413'), new Color('#1f1e1b')];",
    "  grad.locations = [0, 1];",
    "  w.backgroundGradient = grad;",
    "  w.setPadding(12, 14, 12, 14);",
    "  const head = w.addStack();",
    "  head.layoutHorizontally();",
    "  const title = head.addText(`🐙 ${data.account?.name || 'Octopus'}`);",
    "  title.font = Font.boldSystemFont(13);",
    "  title.textColor = new Color('#faf9f5');",
    "  head.addSpacer();",
    "  const badge = head.addText(`待确认 ${data.tasks?.awaitingConfirm ?? 0}`);",
    "  badge.font = Font.mediumSystemFont(11);",
    "  badge.textColor = (data.tasks?.awaitingConfirm > 0) ? new Color('#f59e0b') : new Color('#9c9a92');",
    "  w.addSpacer(8);",
    "  const fansRow = w.addStack();",
    "  fansRow.layoutHorizontally();",
    "  const fansNum = data.followers?.total != null ? String(data.followers.total) : '–';",
    "  const gain = data.followers?.gain7d;",
    "  const gainStr = gain != null ? ` (${gain >= 0 ? '+' : ''}${gain})` : '';",
    "  const fansText = fansRow.addText(`粉丝 ${fansNum}${gainStr}  ·  总曝光 ${data.totals?.views ?? 0}`);",
    "  fansText.font = Font.systemFont(12);",
    "  fansText.textColor = new Color('#d4d2c8');",
    "  w.addSpacer(6);",
    "  if (data.latestEpisode) {",
    "    const ep = w.addText(`${data.latestEpisode.displayCode}｜${data.latestEpisode.title}`);",
    "    ep.font = Font.mediumSystemFont(12);",
    "    ep.textColor = new Color('#faf9f5');",
    "    ep.lineLimit = 1;",
    "    w.addSpacer(2);",
    "    const epSub = w.addText(`曝光 ${data.latestEpisode.views} · 互动 ${data.latestEpisode.interactions}`);",
    "    epSub.font = Font.systemFont(11);",
    "    epSub.textColor = new Color('#9c9a92');",
    "  } else {",
    "    const empty = w.addText('暂无近期作品数据');",
    "    empty.font = Font.systemFont(11);",
    "    empty.textColor = new Color('#9c9a92');",
    "  }",
    "  return w;",
    "}",
  ].join("\n");
}
