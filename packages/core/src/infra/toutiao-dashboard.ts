import { accounts, type Db } from "@ws/db";
import { eq } from "drizzle-orm";
import {
  assertAccountIdentity,
  evaluateReadOnlyCdpPage,
  launchDedicatedChrome,
  readChromeCollectConfig,
} from "./chrome-collect.js";
import { acquireLease, releaseLease } from "./task-lease.js";
import { saveDashboardSnapshot } from "./xhs-dashboard.js";

/**
 * 今日头条创作者数据中心（mp.toutiao.com）运营数据看板 CDP 只读采集。
 *
 * 两张看板（对齐小红书 / 抖音模式）：
 * - works  作品分析（profile_v4/analysis/works-overall/all）
 * - fans   粉丝概览（profile_v4/analysis/fans/overview）
 *
 * 复用 CDP 底座（专用 Chrome Profile + 防串号 + 快照落库）。
 *
 * ⚠️ 初版待校准：以下 URL 与 DOM 选择器基于头条创作中心已知结构编写，
 * 需在专用 Chrome 登录 mp.toutiao.com 后真机校准；
 * 未登录时脚本会正确返回「未登录」错误，绝不误判为采集成功。
 */

export type ToutiaoDashboardType = "works" | "fans";

export const TOUTIAO_DASHBOARD_LABELS: Record<ToutiaoDashboardType, string> = {
  works: "作品分析",
  fans: "粉丝概览",
};

export const TOUTIAO_DASHBOARD_URLS: Record<ToutiaoDashboardType, string> = {
  works: "https://mp.toutiao.com/profile_v4/analysis/works-overall/all",
  fans: "https://mp.toutiao.com/profile_v4/analysis/fans/overview",
};

const TOUTIAO_WORKS_SCRIPT = `(async () => {
  const text = document.body.innerText || '';
  // 头条未登录会 302 重定向到 /auth/page/login，这是最可靠的判定信号
  if (/\\/auth\\/page\\/login/.test(location.href) || /验证码登录|扫码登录|抖音登录|QQ登录|微信登录|密码登录/.test(text)) {
    return { error: '今日头条创作中心未登录，请先在专用 Chrome 登录' };
  }
  const nameEl = document.querySelector('[class*="nickname"], [class*="user-name"], [class*="account-name"]');
  const identity = nameEl ? nameEl.textContent.trim() : null;
  return { identity, rawText: text.replace(/\\s+/g, ' ').slice(0, 2000) };
})()`;

const TOUTIAO_FANS_SCRIPT = `(async () => {
  const text = document.body.innerText || '';
  if (/\\/auth\\/page\\/login/.test(location.href) || /验证码登录|扫码登录|抖音登录|QQ登录|微信登录|密码登录/.test(text)) {
    return { error: '今日头条创作中心未登录，请先在专用 Chrome 登录' };
  }
  const nameEl = document.querySelector('[class*="nickname"], [class*="user-name"], [class*="account-name"]');
  const identity = nameEl ? nameEl.textContent.trim() : null;
  return { identity, rawText: text.replace(/\\s+/g, ' ').slice(0, 2000) };
})()`;

const TOUTIAO_DASHBOARD_SCRIPTS: Record<ToutiaoDashboardType, string> = {
  works: TOUTIAO_WORKS_SCRIPT,
  fans: TOUTIAO_FANS_SCRIPT,
};

export type ToutiaoDashboardCollectResult = Record<
  ToutiaoDashboardType,
  { ok: boolean; error?: string; identity?: string | null }
>;

export async function collectToutiaoDashboards(
  db: Db,
  opts: { accountSlug: string; dataDir: string; owner?: string },
): Promise<{ accountSlug: string; results: ToutiaoDashboardCollectResult }> {
  const acct =
    db.select().from(accounts).where(eq(accounts.slug, opts.accountSlug)).get() ??
    db.select().from(accounts).where(eq(accounts.id, opts.accountSlug)).get();
  if (!acct) throw new Error(`未找到账号：${opts.accountSlug}`);
  if (acct.platform !== "toutiao") {
    throw new Error(`今日头条看板仅支持头条账号，当前账号平台为 ${acct.platform}`);
  }

  const taskKey = `dashboard-collect:${acct.slug}`;
  const owner = opts.owner ?? `pid-${process.pid}`;
  const lease = acquireLease(db, { taskKey, owner, ttlMs: 6 * 60_000 });
  if (!lease.acquired) {
    throw new Error(
      `账号「${acct.name}」正在采集看板数据（租约持有者：${lease.lease.owner}），请稍后再试`,
    );
  }

  const cfg = readChromeCollectConfig(db, acct.slug, opts.dataDir);
  try {
    await launchDedicatedChrome({ profileDir: cfg.profileDir, port: cfg.port });

    const results: ToutiaoDashboardCollectResult = {
      works: { ok: false },
      fans: { ok: false },
    };

    const order: ToutiaoDashboardType[] = ["works", "fans"];
    for (const type of order) {
      try {
        const raw = await evaluateReadOnlyCdpPage<
          { error?: string; identity?: string | null } & Record<string, unknown>
        >({
          port: cfg.port,
          url: TOUTIAO_DASHBOARD_URLS[type],
          expression: TOUTIAO_DASHBOARD_SCRIPTS[type],
          waitMs: 8000,
        });
        if (!raw || raw.error) {
          results[type] = { ok: false, error: raw?.error ?? "未读取到页面数据" };
          continue;
        }
        // 身份是防串号的唯一依据：读不到身份时也必须走校验，
        // 否则「登错号 + 页面改版导致读不到昵称」会把别的账号数据写进本账号。
        assertAccountIdentity(cfg.expectedIdentity, (raw.identity as string | undefined) ?? null);
        saveDashboardSnapshot(db, {
          accountId: acct.id,
          platform: acct.platform,
          dashboardType: type,
          payload: raw,
        });
        results[type] = { ok: true, identity: (raw.identity ?? null) as string | null };
      } catch (err) {
        results[type] = {
          ok: false,
          error: err instanceof Error ? err.message.slice(0, 220) : String(err),
        };
      }
    }
    return { accountSlug: acct.slug, results };
  } finally {
    releaseLease(db, taskKey, owner);
  }
}
