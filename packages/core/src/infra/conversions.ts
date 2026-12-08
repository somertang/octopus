import {
  accounts,
  contentWorks,
  workCampaigns,
  workMetricDaily,
  conversionDaily,
  settings,
  type Db,
} from "@ws/db";
import { and, desc, eq } from "drizzle-orm";
import crypto from "node:crypto";
import { resolveAccount } from "../accounts.js";
import { readAppSettings } from "../settings.js";
import { upsertWorkCampaign } from "../work-facts.js";
import { platformAdaptations } from "@ws/db";
import { workspaceIdForAccount } from "../specs.js";

function shopConfigKey(accountSlug: string) {
  return `conversion.shop.${accountSlug}`;
}

export type ConversionShopConfig = {
  accountSlug: string;
  expectedShopName: string;
  defaultLandingUrl: string;
  updatedAt: string;
};

export function readConversionShopConfig(db: Db, accountSlug: string): ConversionShopConfig {
  const raw = db
    .select()
    .from(settings)
    .where(eq(settings.key, shopConfigKey(accountSlug)))
    .get()?.value;
  const fallback: ConversionShopConfig = {
    accountSlug,
    expectedShopName: "",
    defaultLandingUrl: "",
    updatedAt: new Date(0).toISOString(),
  };
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as Partial<ConversionShopConfig>;
    return {
      accountSlug,
      expectedShopName:
        typeof parsed.expectedShopName === "string" ? parsed.expectedShopName.trim() : "",
      defaultLandingUrl:
        typeof parsed.defaultLandingUrl === "string" ? parsed.defaultLandingUrl.trim() : "",
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : fallback.updatedAt,
    };
  } catch {
    return fallback;
  }
}

export function writeConversionShopConfig(
  db: Db,
  accountSlug: string,
  patch: { expectedShopName?: string; defaultLandingUrl?: string },
): ConversionShopConfig {
  const current = readConversionShopConfig(db, accountSlug);
  const next: ConversionShopConfig = {
    accountSlug,
    expectedShopName:
      patch.expectedShopName !== undefined
        ? patch.expectedShopName.trim()
        : current.expectedShopName,
    defaultLandingUrl:
      patch.defaultLandingUrl !== undefined
        ? patch.defaultLandingUrl.trim()
        : current.defaultLandingUrl,
    updatedAt: new Date().toISOString(),
  };
  db.insert(settings)
    .values({ key: shopConfigKey(accountSlug), value: JSON.stringify(next) })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: JSON.stringify(next), updatedAt: next.updatedAt },
    })
    .run();
  return next;
}

/**
 * 店铺/站点身份强绑定校验（复刻麦田 xiaoe.mjs 防跨店铺串库红线）。
 * 若当前账号已配置 expectedShopName，则录入或导入的数据若携带了不匹配的 shopName，立即阻断写入。
 */
export function assertConversionShopIdentity(params: {
  expectedShopName: string;
  actualShopName?: string | null;
}): void {
  const expected = params.expectedShopName.trim();
  const actual = (params.actualShopName ?? "").trim();
  if (!expected || !actual) return;
  if (
    !actual.toLowerCase().includes(expected.toLowerCase()) &&
    !expected.toLowerCase().includes(actual.toLowerCase())
  ) {
    throw new Error(
      `店铺身份校验失败（防串库拦截）：当前账号绑定店铺为「${expected}」，但传入数据来自「${actual}」`,
    );
  }
}

/**
 * 生成带标准 UTM 参数的期次追踪链接（utm_campaign=<accountSlug>-<contentCode>）。
 */
export function buildUtmTrackedUrl(params: {
  targetUrl: string;
  accountSlug: string;
  contentCode: string;
  platform?: string;
}): { campaignKey: string; trackedUrl: string } {
  const rawTarget = params.targetUrl.trim();
  if (!rawTarget) {
    throw new Error("落地页 URL 不能为空");
  }
  const campaignKey = `${params.accountSlug}-${params.contentCode}`;
  let url: URL;
  try {
    url = new URL(rawTarget);
  } catch {
    throw new Error(`无效的落地页 URL：${rawTarget}`);
  }
  url.searchParams.set("utm_source", params.platform || params.accountSlug);
  url.searchParams.set("utm_medium", "social");
  url.searchParams.set("utm_campaign", campaignKey);
  return { campaignKey, trackedUrl: url.toString() };
}

function parseMoneyToCents(val: number | string | null | undefined): number {
  if (val == null || val === "") return 0;
  if (typeof val === "number") {
    return Number.isFinite(val) ? Math.max(0, Math.round(val * 100)) : 0;
  }
  const cleaned = String(val).replace(/[¥￥,\s元]/g, "").trim();
  const num = Number(cleaned);
  return Number.isFinite(num) ? Math.max(0, Math.round(num * 100)) : 0;
}

function parseIntSafe(val: number | string | null | undefined): number {
  if (val == null || val === "") return 0;
  const num = typeof val === "number" ? val : Number(String(val).replace(/[,\s]/g, ""));
  return Number.isFinite(num) ? Math.max(0, Math.round(num)) : 0;
}

export function upsertContentCampaign(db: Db, input: { contentCode: string; targetUrl?: string; shopName?: string | null; clicks?: number | string | null; leads?: number | string | null; orders?: number | string | null; grossYuan?: number | string | null; refundYuan?: number | string | null; source?: string }) {
  const work = db.select().from(contentWorks).where(eq(contentWorks.id, input.contentCode)).get();
  if (!work) throw new Error(`未找到作品：${input.contentCode}`);
  const adaptation = db.select().from(platformAdaptations).where(eq(platformAdaptations.workId, work.id)).orderBy(desc(platformAdaptations.createdAt)).get();
  const account = db.select().from(accounts).where(and(eq(accounts.id, adaptation?.accountId ?? ""), eq(accounts.workspaceId, work.workspaceId))).get();
  if (!account) throw new Error("请先在平台适配中选择目标账号");
  const config = readConversionShopConfig(db, account.slug);
  assertConversionShopIdentity({ expectedShopName: config.expectedShopName, actualShopName: input.shopName });
  const targetUrl = input.targetUrl?.trim() || config.defaultLandingUrl;
  if (!targetUrl) throw new Error("缺少落地页 URL");
  const campaignKey = `work:${work.id}`;
  const tracked = new URL(targetUrl);
  tracked.searchParams.set("utm_campaign", campaignKey);
  const gross = Math.round(Number(input.grossYuan ?? 0) * 100);
  const refund = Math.round(Number(input.refundYuan ?? 0) * 100);
  return upsertWorkCampaign(db, {
    workspaceId: work.workspaceId, workId: work.id, accountId: account.id, platform: adaptation?.platform ?? account.platform,
    campaignKey, targetUrl, trackedUrl: tracked.toString(), shopName: input.shopName ?? config.expectedShopName,
    clicks: Number(input.clicks ?? 0), leads: Number(input.leads ?? 0), orders: Number(input.orders ?? 0),
    grossAmountCents: gross, refundAmountCents: refund, source: input.source ?? "manual",
  });
}

export function recordConversionDaily(
  db: Db,
  input: {
    accountKey?: string;
    day?: string;
    shopName?: string;
    visitors?: number | string | null;
    leads?: number | string | null;
    orders?: number | string | null;
    grossYuan?: number | string | null;
    refundYuan?: number | string | null;
    source?: "manual" | "csv" | "xiaoe";
  },
) {
  const accountKey = input.accountKey ?? readAppSettings(db).lastAccount;
  const account = resolveAccount(db, accountKey);
  const shopCfg = readConversionShopConfig(db, account.slug);

  assertConversionShopIdentity({
    expectedShopName: shopCfg.expectedShopName,
    actualShopName: input.shopName,
  });

  const day =
    input.day?.trim() ||
    new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
  const visitors = parseIntSafe(input.visitors);
  const leads = parseIntSafe(input.leads);
  const orders = parseIntSafe(input.orders);
  const grossAmountCents = parseMoneyToCents(input.grossYuan);
  const refundAmountCents = parseMoneyToCents(input.refundYuan);
  const netAmountCents = Math.max(0, grossAmountCents - refundAmountCents);
  const nowIso = new Date().toISOString();

  const existing = db
    .select()
    .from(conversionDaily)
    .where(and(eq(conversionDaily.accountId, account.id), eq(conversionDaily.day, day)))
    .get();
  if (existing && input.shopName && existing.shopName && existing.shopName !== input.shopName) {
    throw new Error(`该账号当日已记录店铺「${existing.shopName}」，不能静默覆盖为「${input.shopName}」`);
  }

  if (existing) {
    db.update(conversionDaily)
      .set({
        shopName: input.shopName?.trim() || existing.shopName || shopCfg.expectedShopName,
        visitors,
        leads,
        orders,
        grossAmountCents,
        refundAmountCents,
        netAmountCents,
        source: input.source ?? existing.source,
        updatedAt: nowIso,
      })
      .where(eq(conversionDaily.id, existing.id))
      .run();
    return db.select().from(conversionDaily).where(eq(conversionDaily.id, existing.id)).get()!;
  }

  const id = `convd_${crypto.randomUUID().slice(0, 10)}`;
  db.insert(conversionDaily)
    .values({
      id,
      accountId: account.id,
      day,
      shopName: input.shopName?.trim() || shopCfg.expectedShopName,
      visitors,
      leads,
      orders,
      grossAmountCents,
      refundAmountCents,
      netAmountCents,
      source: input.source ?? "manual",
      createdAt: nowIso,
      updatedAt: nowIso,
    })
    .run();

  return db.select().from(conversionDaily).where(eq(conversionDaily.id, id)).get()!;
}

const CONV_CSV_MAP: Record<string, string> = {
  code: "code",
  期号: "code",
  utm_campaign: "campaign",
  campaign: "campaign",
  shop: "shop",
  店铺: "shop",
  店铺名: "shop",
  clicks: "clicks",
  点击: "clicks",
  leads: "leads",
  线索: "leads",
  注册: "leads",
  orders: "orders",
  订单: "orders",
  成交笔数: "orders",
  gross: "gross",
  成交额: "gross",
  销售额: "gross",
  refund: "refund",
  退款: "refund",
  退款额: "refund",
  url: "url",
  落地页: "url",
};

export function importConversionsCsv(
  db: Db,
  input: { csv: string; shopName?: string },
): { imported: number; failed: Array<{ line: number; reason: string }> } {
  const lines = input.csv
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) {
    throw new Error("转化 CSV 至少需要 1 行表头和 1 行数据");
  }
  const rawHeaders = (lines[0] ?? "")
    .split(",")
    .map((h) => h.replace(/^﻿/, "").trim().toLowerCase());
  const headers = rawHeaders.map((h) => CONV_CSV_MAP[h] ?? h);
  if (!headers.includes("code") && !headers.includes("campaign")) {
    throw new Error("CSV 缺少必需列：code（作品 ID）或 utm_campaign");
  }

  let imported = 0;
  const failed: Array<{ line: number; reason: string }> = [];

  for (let i = 1; i < lines.length; i++) {
    const cols = (lines[i] ?? "").split(",").map((c) => c.trim());
    const row: Record<string, string> = {};
    headers.forEach((k, idx) => {
      row[k] = cols[idx] ?? "";
    });
    try {
      let code = row.code || "";
      if (!code && row.campaign) {
        const existing = db.select().from(workCampaigns).where(eq(workCampaigns.campaignKey, row.campaign)).get();
        code = existing?.workId ?? (row.campaign.startsWith("work:") ? row.campaign.slice(5) : "");
      }
      if (!code) throw new Error("作品 ID 或已登记 utm_campaign 为空/无法解析");
      upsertContentCampaign(db, {
        contentCode: code,
        targetUrl: row.url || undefined,
        shopName: row.shop || input.shopName || undefined,
        clicks: row.clicks || 0,
        leads: row.leads || 0,
        orders: row.orders || 0,
        grossYuan: row.gross || 0,
        refundYuan: row.refund || 0,
        source: "csv",
      });
      imported++;
    } catch (err) {
      failed.push({
        line: i + 1,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return { imported, failed };
}

export type ConversionOverviewResult = {
  account: { id: string; slug: string; name: string; platform: string };
  shopConfig: ConversionShopConfig;
  summary: {
    totalClicks: number;
    totalLeads: number;
    totalOrders: number;
    grossYuan: number;
    refundYuan: number;
    netYuan: number;
    /** 千次阅读净收入（元） */
    rpmYuan: number | null;
    /** 阅读转订单转化率 */
    viewToOrderRate: number | null;
  };
  campaigns: Array<{
    id: string;
    contentId: string;
    code: string;
    displayCode: string;
    title: string;
    campaignKey: string;
    targetUrl: string;
    trackedUrl: string;
    shopName: string | null;
    views: number;
    clicks: number;
    leads: number;
    orders: number;
    grossYuan: number;
    refundYuan: number;
    netYuan: number;
    rpmYuan: number | null;
    conversionRate: number | null;
    updatedAt: string;
  }>;
  daily: Array<{
    day: string;
    shopName: string;
    visitors: number;
    leads: number;
    orders: number;
    grossYuan: number;
    refundYuan: number;
    netYuan: number;
  }>;
};

export function getConversionOverview(
  db: Db,
  opts: { accountKey?: string } = {},
): ConversionOverviewResult {
  const accountKey = opts.accountKey ?? readAppSettings(db).lastAccount;
  const account = resolveAccount(db, accountKey);
  const shopConfig = readConversionShopConfig(db, account.slug);
  const workspaceId = workspaceIdForAccount(db, account.id);
  const rows = db.select().from(workCampaigns).where(eq(workCampaigns.accountId, account.id)).orderBy(desc(workCampaigns.netAmountCents)).all();
  const workMap = new Map(db.select().from(contentWorks).where(eq(contentWorks.workspaceId, workspaceId)).all().map((w) => [w.id, w]));
  let totalClicks = 0, totalLeads = 0, totalOrders = 0, grossCents = 0, refundCents = 0, netCents = 0, trackedViews = 0;
  const campaigns = rows.map((row) => {
    const work = workMap.get(row.workId);
    const latest = db.select().from(workMetricDaily).where(and(eq(workMetricDaily.workId, row.workId), eq(workMetricDaily.accountId, account.id))).all();
    const perPlatform = new Map<string, number>();
    for (const m of latest) perPlatform.set(m.platform, Math.max(perPlatform.get(m.platform) ?? 0, m.views ?? 0));
    const views = [...perPlatform.values()].reduce((a, b) => a + b, 0);
    totalClicks += row.clicks; totalLeads += row.leads; totalOrders += row.orders; grossCents += row.grossAmountCents; refundCents += row.refundAmountCents; netCents += row.netAmountCents; trackedViews += views;
    const netYuan = row.netAmountCents / 100, grossYuan = row.grossAmountCents / 100, refundYuan = row.refundAmountCents / 100;
    return { id: row.id, contentId: row.workId, code: row.workId, displayCode: row.workId, title: work?.title ?? row.workId, campaignKey: row.campaignKey, targetUrl: row.targetUrl, trackedUrl: row.trackedUrl, shopName: row.shopName, views, clicks: row.clicks, leads: row.leads, orders: row.orders, grossYuan, refundYuan, netYuan, rpmYuan: views > 0 ? Number(((netYuan / views) * 1000).toFixed(2)) : null, conversionRate: views > 0 ? row.orders / views : null, updatedAt: row.updatedAt };
  });
  const dailyRows = db.select().from(conversionDaily).where(eq(conversionDaily.accountId, account.id)).orderBy(desc(conversionDaily.day)).limit(30).all();
  const daily = dailyRows.map((d) => ({ day: d.day, shopName: d.shopName, visitors: d.visitors, leads: d.leads, orders: d.orders, grossYuan: d.grossAmountCents / 100, refundYuan: d.refundAmountCents / 100, netYuan: d.netAmountCents / 100 }));
  const netYuanTotal = netCents / 100;
  return {
    account: { id: account.id, slug: account.slug, name: account.name, platform: account.platform }, shopConfig,
    summary: { totalClicks, totalLeads, totalOrders, grossYuan: grossCents / 100, refundYuan: refundCents / 100, netYuan: netYuanTotal, rpmYuan: trackedViews > 0 ? Number(((netYuanTotal / trackedViews) * 1000).toFixed(2)) : null, viewToOrderRate: trackedViews > 0 ? totalOrders / trackedViews : null },
    campaigns, daily,
  };
}
