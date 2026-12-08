import { accounts, type Db } from "@ws/db";
import { eq } from "drizzle-orm";
import {
  assertPlatformIdentityMatch,
  evaluateReadOnlyCdpPageWithSniff,
  launchDedicatedChrome,
  readChromeCollectConfig,
  writeChromeCollectConfig,
} from "./chrome-collect.js";
import { acquireLease, releaseLease } from "./task-lease.js";
import { saveDashboardSnapshot } from "./xhs-dashboard.js";

/**
 * 抖音创作者中心（creator.douyin.com）运营数据看板 CDP 只读采集。
 *
 * 两张看板（对齐小红书三张模式，抖音取两张）：
 * - works  作品数据（播放 / 点赞 / 评论 / 分享 / 完播率）
 * - fans   粉丝数据（粉丝画像：性别 / 年龄 / 地域 + 增长趋势）
 *
 * 抖音创作者中心是重 SPA + 签名接口（X-Bogus/a_bogus），DOM 可读数据少，
 * 主要靠 CDP 网络抓包（evaluateReadOnlyCdpPageWithSniff）取数据中心接口响应。
 *
 * ⚠️ 初版待校准：以下 URL / 抓包关键词基于抖音创作者中心已知结构编写，
 * 需在专用 Chrome 登录 creator.douyin.com 后真机校准；
 * 未登录时脚本会正确返回「未登录」错误，绝不误判为采集成功。
 */

export type DouyinDashboardType = "works" | "fans";

export const DOUYIN_DASHBOARD_LABELS: Record<DouyinDashboardType, string> = {
  works: "作品数据",
  fans: "粉丝数据",
};

/**
 * 「作品数据 / 粉丝数据」都汇总在运营数据中心同一页（2026-12 实测），
 * 页面自上而下依次是：数据总览 → 作品数据 → 粉丝数据。
 * 因此两个 Tab 共用同一 URL，只是解析区块不同。
 */
const DOUYIN_OPERATION_URL = "https://creator.douyin.com/creator-micro/data-center/operation";

export const DOUYIN_DASHBOARD_URLS: Record<DouyinDashboardType, string> = {
  works: DOUYIN_OPERATION_URL,
  fans: DOUYIN_OPERATION_URL,
};

export type DouyinMetric = { label: string; value: number | null; unit: string | null };

/**
 * 页面文本解析脚本（先真机 dump 校准过标签，见 docs/34「抖音看板」）：
 * - 指标在 DOM 里是「标签 数值」的纯文本序列，没有 table/tbody 可读
 * - 「作品数据 / 粉丝数据」两个区块用标题位置切分，避免同名标签（如「粉丝净增」）串区
 * - 取不到就返回 null，由前端显示「—」，绝不把缺失补成 0
 */
function buildDouyinScript(type: DouyinDashboardType): string {
  const labels =
    type === "works"
      ? "['投稿量','总播放量','总点赞量','总分享量','总评论量','5秒完播率','2秒跳出率','封面点击率','平均播放时长']"
      : "['总粉丝量','粉丝净增','吸粉量','脱粉量','回访粉丝量']";
  return `(async () => {
  const text = (document.body.innerText || '').replace(/\\s+/g, ' ');
  if (/我是创作者|我是MCN机构|扫码登录|验证码登录|密码登录|登录超时|登录过期|请重新登录/.test(text)) {
    return { loggedIn: false, error: '抖音创作者中心未登录，请先在专用 Chrome 扫码登录' };
  }
  if (!/数据总览/.test(text) || !/作品数据/.test(text)) {
    return { loggedIn: false, error: '未能读取抖音数据中心（页面未加载完成，或后台已改版）' };
  }
  const pick = (src, label) => {
    const m = src.match(new RegExp(label + '\\\\s+([0-9]+(?:\\\\.[0-9]+)?)\\\\s*(%|秒)?'));
    return m ? { label, value: Number(m[1]), unit: m[2] || null } : null;
  };
  const periodMatch = text.match(/统计周期：([0-9]{4}[-./][0-9]{2}[-./][0-9]{2})\\s*至\\s*([0-9]{4}[-./][0-9]{2}[-./][0-9]{2})/);
  const worksStart = text.indexOf('作品数据');
  const fansStart = text.indexOf('粉丝数据');
  const overviewText = worksStart > 0 ? text.slice(0, worksStart) : text;
  const worksText = worksStart >= 0 ? text.slice(worksStart, fansStart > worksStart ? fansStart : undefined) : '';
  const fansText = fansStart >= 0 ? text.slice(fansStart) : '';
  const section = (src, labels) => {
    const items = labels.map(label => pick(src, label) || { label, value: null, unit: null });
    return items.some(item => item.value !== null) ? items : [];
  };
  const overview = section(overviewText, ['播放量', '互动率', '完播率', '作品数', '粉丝净增']);
  const metrics = section(${type === "works" ? "worksText" : "fansText"}, ${labels});
  const idMatch = text.match(/抖音号[：:]\\s*([A-Za-z0-9._-]+)(?=\\s|$)/);
  // 只相信当前页面明确标成「我的主页」的本人链接，不能从作品作者或接口推荐列表推断身份。
  const ownLinks = [...document.querySelectorAll('a[href]')].filter(a =>
    ['我的抖音主页', '我的主页'].includes((a.getAttribute('aria-label') || a.textContent || '').trim())
  );
  const ids = new Set(ownLinks.flatMap(a => {
    try {
      const u = new URL(a.href);
      const m = u.pathname.match(/^\\/user\\/([A-Za-z0-9_-]+)\\/?$/);
      return u.protocol === 'https:' && ['www.douyin.com', 'douyin.com'].includes(u.hostname) && m ? [m[1]] : [];
    } catch { return []; }
  }));
  return {
    loggedIn: true,
    period: periodMatch ? periodMatch[1] + ' 至 ' + periodMatch[2] : null,
    douyinId: idMatch ? idMatch[1] : null,
    source: { secUid: ids.size === 1 ? [...ids][0] : null, douyinId: idMatch ? idMatch[1] : null },
    overview,
    metrics,
    profileLocked: /粉丝数达到300可查看粉丝画像/.test(text),
    rawText: text.slice(0, 2000),
  };
})()`;
}

const DOUYIN_DASHBOARD_SCRIPTS: Record<DouyinDashboardType, string> = {
  works: buildDouyinScript("works"),
  fans: buildDouyinScript("fans"),
};

/**
 * 运营总览只覆盖当前统计周期（近 7 天）。若本期没有投稿，总览会全是 0，
 * 但「投稿分析」页仍保留历史作品的条均表现——作为作品看板的补充指标采集。
 */
const DOUYIN_CONTENT_URL = "https://creator.douyin.com/creator-micro/data-center/content";

const DOUYIN_CONTENT_SCRIPT = `(async () => {
  const text = (document.body.innerText || '').replace(/\\s+/g, ' ');
  if (/扫码登录|验证码登录|密码登录|登录超时|请重新登录/.test(text)) {
    return { loggedIn: false, error: '抖音创作者中心未登录' };
  }
  if (!/投稿概览/.test(text)) {
    return { loggedIn: false, error: '未能读取投稿分析页（页面未加载完成或后台改版）' };
  }
  const pick = (label) => {
    const m = text.match(new RegExp(label + '\\\\s+([0-9]+(?:\\\\.[0-9]+)?)\\\\s*(%|秒)?'));
    return m ? { label, value: Number(m[1]), unit: m[2] || null } : null;
  };
  const metrics = ['周期内投稿量','条均点击率','条均5s完播率','条均2s跳出率','条均播放时长','播放量中位数','条均点赞数','条均评论量','条均分享量']
    .map(pick).filter(Boolean);
  const avg = text.match(/均值：\\s*([0-9]+(?:\\.[0-9]+)?)/);
  const max = text.match(/最高：\\s*([0-9]+(?:\\.[0-9]+)?)/);
  if (avg) metrics.push({ label: '播放量均值', value: Number(avg[1]), unit: null });
  if (max) metrics.push({ label: '播放量最高', value: Number(max[1]), unit: null });
  return { loggedIn: true, metrics, rawText: text.slice(0, 1200) };
})()`;

/** 数据中心接口抓包关键词（以登录后 Network 面板实际路径为准，2026-12-06 真机校准） */
const DOUYIN_SNIFF_KEYWORDS: Record<DouyinDashboardType, string[]> = {
  works: ["/data/works", "/aweme/data", "creator/data/works"],
  fans: ["/data/fans", "/fans/portrait", "creator/data/fans"],
};

/**
 * 身份信息接口：抖音「数据中心」页面的 DOM 里没有昵称与抖音号，
 * 唯一可靠的来源是页面自己请求的用户信息接口（2026-12-06 真机抓包确认）。
 * 该接口在页面加载时必定被调用，因此把它加入 sniff 关键词即可稳定拿到。
 */
const DOUYIN_USER_INFO_URL = "/web/api/media/user/info";

/** 从 sniff 到的接口响应里提取登录账号身份（昵称）。 */
function extractIdentityFromSniffed(
  sniffed: Array<{ url: string; data: unknown }>,
): { identity: string | null; douyinId: string | null; secUid: string | null } {
  for (const item of sniffed) {
    if (!item.url.includes(DOUYIN_USER_INFO_URL)) continue;
    const data = item.data as { user?: Record<string, unknown> } | null;
    const user = data?.user;
    if (!user) continue;
    const nickname = typeof user.nickname === "string" ? user.nickname.trim() : "";
    const uniqueId = typeof user.unique_id === "string" ? user.unique_id.trim() : "";
    const secUid = typeof user.sec_uid === "string" ? user.sec_uid.trim() : "";
    return {
      identity: nickname || null,
      douyinId: uniqueId || (typeof user.short_id === "string" ? user.short_id.trim() : "") || null,
      secUid: secUid || null,
    };
  }
  return { identity: null, douyinId: null, secUid: null };
}

export type DouyinDashboardCollectResult = Record<
  DouyinDashboardType,
  { ok: boolean; error?: string; identity?: string | null }
>;

export async function collectDouyinDashboards(
  db: Db,
  opts: { accountSlug: string; dataDir: string; owner?: string },
): Promise<{ accountSlug: string; results: DouyinDashboardCollectResult }> {
  const acct =
    db.select().from(accounts).where(eq(accounts.slug, opts.accountSlug)).get() ??
    db.select().from(accounts).where(eq(accounts.id, opts.accountSlug)).get();
  if (!acct) throw new Error(`未找到账号：${opts.accountSlug}`);
  if (acct.platform !== "douyin") {
    throw new Error(`抖音看板仅支持抖音账号，当前账号平台为 ${acct.platform}`);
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

    const results: DouyinDashboardCollectResult = {
      works: { ok: false },
      fans: { ok: false },
    };

    const order: DouyinDashboardType[] = ["works", "fans"];
    for (const type of order) {
      try {
        const sniffed = await evaluateReadOnlyCdpPageWithSniff<
          { error?: string; identity?: string | null } & Record<string, unknown>
        >({
          port: cfg.port,
          url: DOUYIN_DASHBOARD_URLS[type],
          expression: DOUYIN_DASHBOARD_SCRIPTS[type],
          sniffUrlKeywords: [...DOUYIN_SNIFF_KEYWORDS[type], DOUYIN_USER_INFO_URL],
          waitMs: 8000,
        });
        const raw = sniffed.evalResult;
        if (!raw || raw.error) {
          results[type] = { ok: false, error: raw?.error ?? "未读取到页面数据" };
          continue;
        }
        // 身份来自页面自己的用户信息接口（DOM 里没有昵称）；
        // 身份是防串号的唯一依据，读不到也必须中止写入。
        // 抖音昵称可随时修改，因此优先用账号记录里已绑定的 sec_uid 判定，
        // 昵称只作为「首次绑定」时的兜底与提示。
        const sniffedIdentity = extractIdentityFromSniffed(sniffed.sniffed);
        const identity = (raw.identity as string | undefined) ?? sniffedIdentity.identity;
        assertPlatformIdentityMatch({
          expectedName: cfg.expectedIdentity,
          expectedPlatformIds: [cfg.expectedPlatformId],
          actualName: identity,
          actualPlatformIds: [sniffedIdentity.secUid, sniffedIdentity.douyinId],
        });
        const payload: Record<string, unknown> = {
          ...raw,
          ...(sniffedIdentity.identity ? { identity: sniffedIdentity.identity } : {}),
          ...(sniffedIdentity.douyinId ? { douyinId: sniffedIdentity.douyinId } : {}),
          ...(sniffedIdentity.secUid ? { source: { secUid: sniffedIdentity.secUid, douyinId: sniffedIdentity.douyinId } } : {}),
          _sniffed: sniffed.sniffed,
        };
        // 作品看板补充「投稿分析」页的历史表现（本期无投稿时总览全为 0）
        if (type === "works") {
          try {
            const extra = await evaluateReadOnlyCdpPageWithSniff<{
              error?: string;
              metrics?: unknown[];
            }>({
              port: cfg.port,
              url: DOUYIN_CONTENT_URL,
              expression: DOUYIN_CONTENT_SCRIPT,
              sniffUrlKeywords: [],
              waitMs: 8000,
            });
            const extraRaw = extra.evalResult;
            if (extraRaw && !extraRaw.error && Array.isArray(extraRaw.metrics)) {
              payload.contentMetrics = extraRaw.metrics;
            }
          } catch {
            /* 补充指标失败不影响主看板：总览照常落库 */
          }
        }
        saveDashboardSnapshot(db, {
          accountId: acct.id,
          platform: acct.platform,
          dashboardType: type,
          payload,
        });
        // 首次绑定：把这次读到的稳定标识与昵称记下来，之后即使昵称被改也能防串号。
        if (!cfg.expectedPlatformId && sniffedIdentity.secUid) {
          writeChromeCollectConfig(db, acct.slug, opts.dataDir, {
            expectedPlatformId: sniffedIdentity.secUid,
            expectedIdentity: cfg.expectedIdentity || (identity ?? ""),
          });
        }
        results[type] = { ok: true, identity: identity ?? null };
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
