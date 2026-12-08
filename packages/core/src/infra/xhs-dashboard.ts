import { randomUUID } from "node:crypto";
import { accounts, dashboardSnapshots, type Db } from "@ws/db";
import { desc, eq } from "drizzle-orm";
import {
  assertAccountIdentity,
  evaluateReadOnlyCdpPage,
  evaluateReadOnlyCdpPageWithSniff,
  launchDedicatedChrome,
  readChromeCollectConfig,
} from "./chrome-collect.js";
import { chinaDay } from "./metrics.js";
import { acquireLease, releaseLease } from "./task-lease.js";

/**
 * M11：小红书创作者后台「数据看板」三个页面的只读采集。
 *
 * - account  /statistics/account/v2      账号概览
 * - content  /statistics/data-analysis   内容分析
 * - fans     /statistics/fans-data       粉丝数据
 *
 * 复用既有 CDP 专用 Chrome（独立 Profile + 防串号），三个页面依次打开读取已渲染 DOM，
 * 每页采集结果按 (账号, 看板类型, 日期) 存整页 JSON 快照，同一天重复采集即覆盖更新。
 * 严格只读：不写小红书后台任何数据，不代点发布，失败不覆盖旧快照。
 */

export type XhsDashboardType = "account" | "content" | "fans";

export const XHS_DASHBOARD_LABELS: Record<XhsDashboardType, string> = {
  account: "账号概览",
  content: "内容分析",
  fans: "粉丝数据",
};

export const XHS_DASHBOARD_URLS: Record<XhsDashboardType, string> = {
  account: "https://creator.xiaohongshu.com/statistics/account/v2",
  content: "https://creator.xiaohongshu.com/statistics/data-analysis",
  fans: "https://creator.xiaohongshu.com/statistics/fans-data",
};

/**
 * 账号概览：账号诊断 5 项 + 数据总览 6 项 + 观看来源/观看时段。
 * 观看来源、观看时段是 canvas 图表，DOM 读不到，改为直接取 galaxy 数据接口
 *（页面已登录，fetch 自动带 cookie）；接口失败不影响 DOM 字段。
 */
const XHS_ACCOUNT_SCRIPT = `(async () => {
  const text = document.body.innerText || '';
  if ((/\\/login(?:[/?#]|$)/.test(location.href) || /扫码登录|手机号登录|验证码登录/.test(text)) && !/账号概览|数据看板/.test(text)) {
    return { error: '小红书创作者后台未登录，请先在专用 Chrome 扫码登录' };
  }
  const nameEl = document.querySelector('.name-box, .account-name, .user-name, [class*="nick"]');
  const identity = nameEl ? nameEl.textContent.trim() : null;
  const flat = text.replace(/\\s+/g, ' ');
  const periodMatch = flat.match(/统计周期\\s*([\\d\\-]+\\s*至\\s*[\\d\\-]+)/);
  const period = periodMatch ? periodMatch[1].trim() : null;
  // 数据总览：.indicators-header 后的 .creator-block（title + number-container + tendency）
  const header = document.querySelector('.indicators-header');
  const ovContainer = header ? header.nextElementSibling : null;
  const overview = [...(ovContainer ? ovContainer.querySelectorAll('.creator-block') : [])].map(b => ({
    title: (b.querySelector('.title')?.textContent || '').trim(),
    value: (b.querySelector('.number-container')?.textContent || '').trim() || null,
    tendency: (b.querySelector('.tendency')?.textContent || '').trim() || null,
  })).filter(x => x.title);
  // 账号诊断：从 .account-diagnosis 文本正则提取（含「超过 X% 同类创作者」）
  const diagEl = document.querySelector('.account-diagnosis');
  const diagText = diagEl ? (diagEl.textContent || '').replace(/\\s+/g, ' ') : '';
  const diagnosis = [];
  const re = /(观看数|涨粉数|主页访客数|发布数|互动数)[：:]\\s*你的[^，,。]{0,15}为\\s*([\\d,.]+)\\s*[，,]\\s*超过\\s*([\\d.]+)%\\s*的同类创作者/g;
  let m;
  while ((m = re.exec(diagText))) diagnosis.push({ label: m[1], value: m[2], exceedPct: m[3] });
  // 图表字段：观看来源 / 观看时段（canvas 无 DOM，直取 galaxy 接口）
  const watchSources = { seven: null, thirty: null };
  const watchPeriods = { seven: null, thirty: null };
  try {
    const [srcRes, perRes] = await Promise.all([
      fetch('https://creator.xiaohongshu.com/api/galaxy/v2/creator/datacenter/audience/source/account', { credentials: 'include' }).then(r => r.json()).catch(() => null),
      fetch('https://creator.xiaohongshu.com/api/galaxy/v2/creator/datacenter/audience/view/periods', { credentials: 'include' }).then(r => r.json()).catch(() => null),
    ]);
    const src = srcRes?.data;
    if (Array.isArray(src?.seven)) watchSources.seven = src.seven.map(x => ({ title: x.title, value: x.value, sourceType: x.source_type }));
    if (Array.isArray(src?.thirty)) watchSources.thirty = src.thirty.map(x => ({ title: x.title, value: x.value, sourceType: x.source_type }));
    const per = perRes?.data;
    if (Array.isArray(per?.seven)) watchPeriods.seven = per.seven.map(x => ({ start: x.start_point, end: x.end_point, count: x.count }));
    if (Array.isArray(per?.thirty)) watchPeriods.thirty = per.thirty.map(x => ({ start: x.start_point, end: x.end_point, count: x.count }));
  } catch { /* 接口失败不阻断 DOM 字段 */ }
  /**
   * 观看来源 / 观看时段是 canvas 图表：样本不足时后台显示「暂无数据 + 观看数不足 N，暂时无法分析」。
   * 把原因一并采集，前端据此说明「为什么是空的」，避免看起来像漏采。
   */
  const chartEmptyReason = (() => {
    const m = flat.match(/观看数不足\\s*(\\d+)/);
    if (m) return '观看数不足 ' + m[1] + '，暂时无法分析';
    return watchSources.seven || watchSources.thirty || watchPeriods.seven || watchPeriods.thirty
      ? null
      : '暂无数据';
  })();
  return { identity, period, diagnosis, overview, watchSources, watchPeriods, chartEmptyReason };
})()`;

/**
 * 内容分析：逐笔记表格（标题/发布时间 + 曝光/观看/封面点击率/点赞/评论/收藏/涨粉/分享/人均观看时长/弹幕）。
 * 后台默认每页 10 条，本脚本自动点击「下一页」翻页采全（最多 50 页护栏），
 * 每页数据按标题去重合并；翻页后以「第一行标题变化」判定 SPA 数据已刷新。
 */
const XHS_CONTENT_SCRIPT = `(async () => {
  const text = document.body.innerText || '';
  if ((/\\/login(?:[/?#]|$)/.test(location.href) || /扫码登录|手机号登录|验证码登录/.test(text)) && !/笔记数据|笔记基础信息/.test(text)) {
    return { error: '小红书创作者后台未登录，请先在专用 Chrome 扫码登录' };
  }
  const flat = text.replace(/\\s+/g, ' ');
  const totalMatch = flat.match(/共\\s*([\\d,]+)\\s*条/);
  const collectRows = () => [...document.querySelectorAll('tbody.d-table__body tr')].map(tr => {
    const cells = [...tr.querySelectorAll('td')].map(td => (td.textContent || '').trim());
    const first = cells[0] || '';
    const m = first.match(/^([\\s\\S]*?)\\s*发布于\\s*([\\d\\-:\\s]+)$/);
    return {
      title: m ? m[1].trim() : first,
      publishedAt: m ? m[2].trim() : null,
      exposure: cells[1] || null,
      views: cells[2] || null,
      coverCtr: cells[3] || null,
      likes: cells[4] || null,
      comments: cells[5] || null,
      favorites: cells[6] || null,
      followersGain: cells[7] || null,
      shares: cells[8] || null,
      avgWatchDuration: cells[9] || null,
      danmaku: cells[10] || null,
    };
  }).filter(r => r.title);
  // 下一页 = 最后一个 .d-pagination-page（末页时该格 class 含 disabled）
  const getNextBtn = () => {
    const pages = [...document.querySelectorAll('.d-pagination-page')];
    if (!pages.length) return null;
    const next = pages[pages.length - 1];
    if (!next || String(next.className).includes('disabled')) return null;
    return next;
  };
  const rows = collectRows();
  const seen = new Set(rows.map(r => r.title));
  let guard = 0;
  let nextBtn = getNextBtn();
  while (nextBtn && guard < 50) {
    guard++;
    const beforeFirst = rows[0] ? rows[0].title : '';
    nextBtn.click();
    // 等待 SPA 渲染：第一行标题变化即视为翻页完成（6 秒超时兜底）
    let refreshed = false;
    for (let i = 0; i < 24; i++) {
      await new Promise(r => setTimeout(r, 250));
      const cur = collectRows();
      const curFirst = cur[0] ? cur[0].title : '';
      if (curFirst && curFirst !== beforeFirst) { refreshed = true; break; }
    }
    if (!refreshed) break;
    for (const r of collectRows()) {
      if (!seen.has(r.title)) { seen.add(r.title); rows.push(r); }
    }
    nextBtn = getNextBtn();
  }
  return { total: totalMatch ? totalMatch[1] : null, pageCount: rows.length, rows };
})()`;

/**
 * 粉丝数据：概览 3 项 + 性别分布 + 粉丝来源 + 兴趣标签 + 活跃粉丝
 * + 年龄分布/地域分布/粉丝趋势。年龄、地域、趋势是 canvas 图表，
 * 改为直接取 galaxy 接口（fans_portrait_new 的 age/city、fans/overall_new 的趋势）。
 */
const XHS_FANS_SCRIPT = `(async () => {
  const text = document.body.innerText || '';
  if ((/\\/login(?:[/?#]|$)/.test(location.href) || /扫码登录|手机号登录|验证码登录/.test(text)) && !/粉丝数据概览/.test(text)) {
    return { error: '小红书创作者后台未登录，请先在专用 Chrome 扫码登录' };
  }
  const flat = text.replace(/\\s+/g, ' ');
  // 概览：.block-line .block-container（span.des 标签 + span.con 数字）
  const overview = [...document.querySelectorAll('.block-line .block-container')].map(b => ({
    label: (b.querySelector('.des')?.textContent || '').trim(),
    value: (b.querySelector('.con')?.textContent || '').trim() || null,
  })).filter(x => x.label);
  // 性别分布
  const gender = [];
  for (const m of flat.matchAll(/(男性|女性)\\s+([\\d.]+%)/g)) gender.push({ label: m[1], value: m[2] });
  // 粉丝来源
  const sources = [];
  for (const m of flat.matchAll(/(其他来源|个人主页|首页推荐|搜索)\\s+([\\d.]+%)/g)) sources.push({ label: m[1], value: m[2] });
  // 兴趣分布（标签列表，百分比在 canvas 图表内，DOM 取不到）
  const interests = [];
  const intMatch = flat.match(/兴趣分布\\s*([^地]+?)\\s*地域分布/);
  if (intMatch) interests.push(...intMatch[1].split(/\\s+/).filter(s => s && s !== '兴趣分布'));
  // 活跃粉丝（昵称 + 互动 N 次）
  const activeFans = [];
  for (const m of flat.matchAll(/([^\\s]{2,24})\\s+互动\\s+(\\d+)\\s+次/g)) {
    if (/近7天|近30天|我的活跃粉丝/.test(m[1])) continue;
    activeFans.push({ nickname: m[1], interactions: m[2] });
  }
  // 图表字段：年龄分布 / 地域分布 / 粉丝趋势（canvas 无 DOM，直取 galaxy 接口）
  const ageDistribution = [];
  const cityDistribution = [];
  const fansTrend = { seven: null, thirty: null };
  try {
    const fmtDay = (ts) => new Date(ts + 8 * 3600 * 1000).toISOString().slice(0, 10);
    const [portraitRes, overallRes] = await Promise.all([
      fetch('https://creator.xiaohongshu.com/api/galaxy/creator/data/fans_portrait_new', { credentials: 'include' }).then(r => r.json()).catch(() => null),
      fetch('https://creator.xiaohongshu.com/api/galaxy/creator/data/fans/overall_new', { credentials: 'include' }).then(r => r.json()).catch(() => null),
    ]);
    const po = portraitRes?.data;
    if (Array.isArray(po?.age)) ageDistribution.push(...po.age.map(x => ({ label: x.title, value: x.value })));
    if (Array.isArray(po?.city)) cityDistribution.push(...po.city.map(x => ({ label: x.title, value: x.value })));
    const ov = overallRes?.data;
    const pack = (list) => (Array.isArray(list) ? list.map(x => ({ date: fmtDay(x.date), count: x.count })) : null);
    if (ov?.seven) fansTrend.seven = { rise: pack(ov.seven.rise_fans_list), leave: pack(ov.seven.leave_fans_list), total: pack(ov.seven.fans_list) };
    if (ov?.thirty) fansTrend.thirty = { rise: pack(ov.thirty.rise_fans_list), leave: pack(ov.thirty.leave_fans_list), total: pack(ov.thirty.fans_list) };
  } catch { /* 接口失败不阻断 DOM 字段 */ }
  /**
   * 粉丝来源 / 活跃粉丝为空时记录后台给出的原因：
   * - 粉丝来源：「粉丝来源 暂无数据」
   * - 活跃粉丝：「最近还没有粉丝和你互动」
   */
  const sourcesEmptyReason =
    sources.length > 0 ? null : /粉丝来源\\s*暂无数据/.test(flat) ? '暂无数据' : null;
  const activeFansEmptyReason =
    activeFans.length > 0 ? null : /最近还没有粉丝和你互动/.test(flat) ? '最近还没有粉丝和你互动' : null;
  return {
    overview,
    gender,
    sources,
    sourcesEmptyReason,
    interests,
    activeFans,
    activeFansEmptyReason,
    ageDistribution,
    cityDistribution,
    fansTrend,
  };
})()`;

const XHS_DASHBOARD_SCRIPTS: Record<XhsDashboardType, string> = {
  account: XHS_ACCOUNT_SCRIPT,
  content: XHS_CONTENT_SCRIPT,
  fans: XHS_FANS_SCRIPT,
};

/** 采集结果（每页独立成败，不互相拖累） */
export type DashboardCollectResult = Record<
  XhsDashboardType,
  { ok: boolean; error?: string; identity?: string | null }
>;

/** 单页快照落库（同一天重复采集即覆盖更新，不堆叠历史行） */
export function saveDashboardSnapshot(
  db: Db,
  input: {
    accountId: string;
    platform: string;
    dashboardType: string;
    payload: Record<string, unknown>;
  },
): { id: string; day: string } {
  const collectedAt = new Date().toISOString();
  const day = chinaDay(Date.parse(collectedAt) || Date.now());
  const id = randomUUID();
  const payloadJson = JSON.stringify(input.payload);
  db.insert(dashboardSnapshots)
    .values({
      id,
      accountId: input.accountId,
      platform: input.platform,
      dashboardType: input.dashboardType,
      day,
      payloadJson,
      collectedAt,
    })
    .onConflictDoUpdate({
      target: [
        dashboardSnapshots.accountId,
        dashboardSnapshots.dashboardType,
        dashboardSnapshots.day,
      ],
      set: {
        payloadJson,
        collectedAt,
        updatedAt: new Date().toISOString(),
      },
    })
    .run();
  return { id, day };
}

/** 读取某账号三个看板各自最新一份快照（按 collectedAt 取最新） */
export function getDashboardSnapshots(
  db: Db,
  accountSlug: string,
): {
  accountSlug: string;
  readErrors?: Record<string, string>;
  snapshots: Partial<
    Record<
      XhsDashboardType,
      { day: string; collectedAt: string; payload: Record<string, unknown> }
    >
  >;
} {
  const acct =
    db.select().from(accounts).where(eq(accounts.slug, accountSlug)).get() ??
    db.select().from(accounts).where(eq(accounts.id, accountSlug)).get();
  if (!acct) {
    throw new Error(`未找到账号：${accountSlug}`);
  }
  const rows = db
    .select()
    .from(dashboardSnapshots)
    .where(eq(dashboardSnapshots.accountId, acct.id))
    .orderBy(desc(dashboardSnapshots.collectedAt))
    .all();

  const snapshots: Partial<
    Record<
      XhsDashboardType,
      { day: string; collectedAt: string; payload: Record<string, unknown> }
    >
  > = {};
  const readErrors: Record<string, string> = {};
  for (const row of rows) {
    const type = row.dashboardType as XhsDashboardType;
    if (snapshots[type]) continue; // 已取到该类型最新一条
    try {
      const payload: unknown = JSON.parse(row.payloadJson);
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("invalid payload");
      snapshots[type] = {
        day: row.day,
        collectedAt: row.collectedAt,
        payload: payload as Record<string, unknown>,
      };
    } catch {
      // 有旧版本仍返回旧快照，但不把损坏的最新版本当作「未采集」。
      readErrors[type] = "最新快照的格式异常";
    }
  }
  return { accountSlug: acct.slug, snapshots, ...(Object.keys(readErrors).length ? { readErrors } : {}) };
}

/** 从账号概览页抓包到的 galaxy 接口响应里解析观看来源 / 观看时段 */
function parseAccountCharts(
  sniffed: Array<{ url: string; data: unknown }>,
): {
  watchSources: {
    seven: Array<{ title: string; value: number; sourceType: number }> | null;
    thirty: Array<{ title: string; value: number; sourceType: number }> | null;
  };
  watchPeriods: {
    seven: Array<{ start: number; end: number; count: number }> | null;
    thirty: Array<{ start: number; end: number; count: number }> | null;
  };
} {
  const watchSources: {
    seven: Array<{ title: string; value: number; sourceType: number }> | null;
    thirty: Array<{ title: string; value: number; sourceType: number }> | null;
  } = { seven: null, thirty: null };
  const watchPeriods: {
    seven: Array<{ start: number; end: number; count: number }> | null;
    thirty: Array<{ start: number; end: number; count: number }> | null;
  } = { seven: null, thirty: null };
  for (const s of sniffed) {
    const data = (s.data as { data?: Record<string, unknown> } | null)?.data;
    if (!data) continue;
    if (s.url.includes("audience/source/account")) {
      const map = (arr: unknown) =>
        Array.isArray(arr)
          ? arr.map((x) => {
              const o = x as Record<string, unknown>;
              return {
                title: String(o.title ?? ""),
                value: Number(o.value ?? 0),
                sourceType: Number(o.source_type ?? 0),
              };
            })
          : null;
      watchSources.seven = map(data.seven);
      watchSources.thirty = map(data.thirty);
    } else if (s.url.includes("audience/view/periods")) {
      const map = (arr: unknown) =>
        Array.isArray(arr)
          ? arr.map((x) => {
              const o = x as Record<string, unknown>;
              return {
                start: Number(o.start_point ?? 0),
                end: Number(o.end_point ?? 0),
                count: Number(o.count ?? 0),
              };
            })
          : null;
      watchPeriods.seven = map(data.seven);
      watchPeriods.thirty = map(data.thirty);
    }
  }
  return { watchSources, watchPeriods };
}

/** 依次采集三个看板并落库（带租约锁；防串号在首个人含 identity 的页面校验） */
export async function collectXhsDashboards(
  db: Db,
  opts: { accountSlug: string; dataDir: string; owner?: string },
): Promise<{ accountSlug: string; results: DashboardCollectResult }> {
  const acct =
    db.select().from(accounts).where(eq(accounts.slug, opts.accountSlug)).get() ??
    db.select().from(accounts).where(eq(accounts.id, opts.accountSlug)).get();
  if (!acct) {
    throw new Error(`未找到账号：${opts.accountSlug}`);
  }
  if (acct.platform !== "xhs") {
    throw new Error(`数据看板仅支持小红书账号，当前账号平台为 ${acct.platform}`);
  }

  const taskKey = `dashboard-collect:${acct.slug}`;
  const owner = opts.owner ?? `pid-${process.pid}`;
  const lease = acquireLease(db, { taskKey, owner, ttlMs: 6 * 60_000 });
  if (!lease.acquired) {
    throw new Error(`账号「${acct.name}」正在采集看板数据（租约持有者：${lease.lease.owner}），请稍后再试`);
  }

  const cfg = readChromeCollectConfig(db, acct.slug, opts.dataDir);

  try {
    await launchDedicatedChrome({ profileDir: cfg.profileDir, port: cfg.port });

    const results: DashboardCollectResult = {
      account: { ok: false },
      content: { ok: false },
      fans: { ok: false },
    };

    const order: XhsDashboardType[] = ["account", "content", "fans"];
    for (const type of order) {
      try {
        let raw:
          | ({ error?: string; identity?: string | null } & Record<string, unknown>)
          | null;
        if (type === "account") {
          // 账号概览的观看来源/观看时段接口带 X-s 签名，页面内 fetch 会 406，用 CDP 抓包
          const sniffed = await evaluateReadOnlyCdpPageWithSniff<
            { error?: string; identity?: string | null } & Record<string, unknown>
          >({
            port: cfg.port,
            url: XHS_DASHBOARD_URLS[type],
            expression: XHS_DASHBOARD_SCRIPTS[type],
            sniffUrlKeywords: [
              "/datacenter/audience/source/account",
              "/datacenter/audience/view/periods",
            ],
            waitMs: 8000,
          });
          raw = sniffed.evalResult;
          if (raw && !raw.error) {
            raw = { ...raw, ...parseAccountCharts(sniffed.sniffed) };
          }
        } else {
          raw = await evaluateReadOnlyCdpPage<
            { error?: string; identity?: string | null } & Record<string, unknown>
          >({
            port: cfg.port,
            url: XHS_DASHBOARD_URLS[type],
            expression: XHS_DASHBOARD_SCRIPTS[type],
            waitMs: 8000,
          });
        }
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
