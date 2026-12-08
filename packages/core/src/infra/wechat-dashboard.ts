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
 * 公众号后台（mp.weixin.qq.com）运营数据看板 CDP 只读采集。
 *
 * 三张看板（对齐小红书三张模式）：
 * - overview  昨日概况（首页）
 * - articles  图文分析（单篇图文阅读 / 在看 / 点赞 / 分享）
 * - users     用户分析（用户增长 + 用户属性）
 *
 * 复用小红书看板的 CDP 底座（专用 Chrome Profile + 防串号 + 快照落库）。
 *
 * ⚠️ 初版待校准：以下 URL 与 DOM 选择器基于公众号后台已知结构编写，
 * 需在专用 Chrome 扫码登录 mp.weixin.qq.com 后真机校准；
 * 未登录时脚本会正确返回「未登录」错误，绝不误判为采集成功。
 */

export type WechatDashboardType = "overview" | "articles" | "users";

/** 图文分析逐篇采集详情页的上限（每篇约 5s，避免采集过久；超出的行仍保留列表页指标） */
const MAX_ARTICLE_DETAILS = 10;

export const WECHAT_DASHBOARD_LABELS: Record<WechatDashboardType, string> = {
  overview: "昨日概况",
  articles: "图文分析",
  users: "用户分析",
};

export const WECHAT_DASHBOARD_URLS: Record<WechatDashboardType, string> = {
  overview: "https://mp.weixin.qq.com/",
  // 统计 → 图文分析（日报）/ 用户分析。token 是会话级凭据，采集时从首页跳转 URL 动态提取后拼接，不硬编码。
  articles: "https://mp.weixin.qq.com/misc/appmsganalysis?action=report&type=daily_v2",
  users: "https://mp.weixin.qq.com/misc/useranalysis",
};

/** 用户属性是独立页面（点击 Tab 会触发导航，因此直接访问该 URL） */
export const WECHAT_USERS_ATTR_URL =
  "https://mp.weixin.qq.com/misc/useranalysis?action=attr";

const WECHAT_OVERVIEW_SCRIPT = `(async () => {
  const text = document.body.innerText || '';
  if ((/扫码登录|请使用微信扫描二维码|手机微信扫一扫|登录超时|请重新登录|重新登录/.test(text)) && !/昨日概况|新增关注|总用户数/.test(text)) {
    return { error: '公众号后台未登录，请先在专用 Chrome 扫码登录' };
  }
  const nameEl = document.querySelector('.weui-desktop-account__nickname, .account_name, [class*="account_name"], [class*="nickname"]');
  const identity = nameEl ? nameEl.textContent.trim() : null;
  const tokenMatch = location.href.match(/[?&]token=(\\d+)/);
  const token = tokenMatch ? tokenMatch[1] : null;
  const flat = text.replace(/\\s+/g, ' ');
  /**
   * 首页指标形如「昨日阅读(人) 0」「总用户数 4」「昨日新增关注(人) 0」：
   * label 与数字之间可能夹「(人)」等修饰，因此允许 ≤10 个非数字字符。
   */
  const pick = (label) => {
    const m = flat.match(new RegExp(label + '[^\\\\d]{0,10}([\\\\d,.]+)'));
    return m ? m[1] : null;
  };
  const newFollowers = pick('昨日新增关注') ?? pick('新增关注');
  const totalFollowers = pick('总用户数') ?? pick('累计关注');
  const readCount = pick('昨日阅读');
  const shareCount = pick('昨日分享');
  const statRange = (flat.match(/数据统计时间[:：]\\s*(\\d+月\\d+日\\s*\\d+:\\d+\\s*-\\s*\\d+:\\d+)/) || [])[1] ?? null;
  if (!identity && !newFollowers && !totalFollowers && !readCount && !shareCount) {
    return { error: '未读取到公众号后台数据（可能未登录或页面结构变化），请先在专用 Chrome 扫码登录' };
  }
  return { identity, token, statRange, newFollowers, totalFollowers, readCount, shareCount };
})()`;

const WECHAT_ARTICLES_SCRIPT = `(async () => {
  const text = document.body.innerText || '';
  if ((/扫码登录|请使用微信扫描二维码|手机微信扫一扫|登录超时|请重新登录|重新登录/.test(text)) && !/内容分析|阅读人数|阅读总人数/.test(text)) {
    return { error: '公众号后台未登录，请先在专用 Chrome 扫码登录' };
  }
  /**
   * 内容分析页有两类表格：日期选择器（weui-desktop-picker__table，纯日历）
   * 与数据表（weui-desktop-table）。必须排除前者，否则会抓到「日 一 二 三」日历。
   * 数据行形如：["标题 发表时间：2026/11/03", "174", "55.59%", "详情 ..."]，同一篇可能重复出现，需去重。
   */
  const tables = [...document.querySelectorAll('table')].filter(
    (t) => String(t.className).includes('weui-desktop-table') && !String(t.className).includes('picker'),
  );
  const items = [];
  const seen = new Set();
  for (const t of tables) {
    for (const tr of [...t.querySelectorAll('tr')]) {
      const cells = [...tr.querySelectorAll('td')].map((td) => (td.textContent || '').trim());
      const cell = cells.find((c) => /发表时间：\\d{4}\\/\\d{2}\\/\\d{2}/.test(c));
      if (!cell) continue;
      const m = cell.match(/^(.*?)\\s*发表时间：(\\d{4}\\/\\d{2}\\/\\d{2})$/);
      if (!m) continue;
      const key = (m[1] || '') + m[2];
      if (seen.has(key)) continue;
      seen.add(key);
      const nums = cells.filter((c) => /^\\d+$/.test(c));
      const pct = cells.find((c) => /^\\d+(\\.\\d+)?%$/.test(c)) ?? null;
      /**
       * 每行带「详情」链接，形如 detailpage&msgid=xxx&publish_date=yyyy-mm-dd&...&token=...
       * 这里只取 msgid / publish_date 用于后续逐篇采集详情页；
       * token 属于会话凭据，不在脚本里回传，也不落库。
       */
      const detailHref = [...tr.querySelectorAll('a')]
        .map((a) => a.getAttribute('href') || '')
        .find((h) => /detailpage/.test(h) && /msgid=/.test(h)) || '';
      const msgid = (detailHref.match(/[?&]msgid=([^&]+)/) || [])[1] ?? null;
      const publishDate = (detailHref.match(/[?&]publish_date=([^&]+)/) || [])[1] ?? null;
      items.push({
        title: (m[1] || '').trim(),
        publishedAt: m[2],
        readCount: nums[0] ?? null,
        readPct: pct,
        msgid,
        publishDate,
      });
    }
  }
  const totalMatch = text.match(/阅读总人数[:：]\\s*(\\d+)/);
  return {
    total: totalMatch ? totalMatch[1] : items.length ? String(items.length) : null,
    rows: items,
  };
})()`;

/**
 * 单篇图文详情页（action=detailpage）。
 *
 * 详情页把全部指标以内联 JSON 注入到 `window.wx.cgiData.articleData`，
 * 直接读取比解析 canvas/ECharts 更稳（漏斗与分享扩散图画在 ECharts 里，DOM 取不到数值）。
 *
 * D5 需要的三项：
 * - 送达人数        → subs_transform.send_uv
 * - 分享人数        → article_data_new.share_uv
 * - 阅读后关注人数  → article_data_new.follow_after_read_uv
 */
const WECHAT_ARTICLE_DETAIL_SCRIPT = `(() => {
  const text = document.body.innerText || '';
  if (/登录超时|请重新登录|扫码登录/.test(text) && !window.wx) {
    return { error: '公众号后台未登录，请先在专用 Chrome 扫码登录' };
  }
  const cgi = window.wx && window.wx.cgiData;
  const ad = cgi && cgi.articleData;
  if (!ad || !ad.article_data_new) {
    return { error: '详情页未读取到指标数据（可能页面结构变化或链接已过期）' };
  }
  const n = ad.article_data_new;
  const s = ad.subs_transform || {};
  const str = (v) => (v == null ? null : String(v));
  /**
   * 阅读渠道构成（推荐 / 其它 / 公众号消息 / 公众号主页 / 聊天会话 / 朋友圈 / 搜一搜）。
   * 该图是 ECharts 柱状图，数值不是 UV 人数而是「该渠道 UV / 总 UV」的百分比，
   * 同一用户可从多个渠道进入，因此各渠道百分比合计可能 >100%。
   *
   * 优先读图表实例（el.__chart.getOption()，后台自己挂的引用，精度为浮点百分比）；
   * 实例不可用时回退到解析 SVG 文本（按 x 坐标把渠道名与百分比配对，精度为一位小数）。
   */
  const chartEl = document.querySelector('#js_read_channel_chart');
  let readSources = [];
  try {
    const inst = chartEl && chartEl.__chart;
    const opt = inst && typeof inst.getOption === 'function' ? inst.getOption() : null;
    const series = opt && Array.isArray(opt.series) ? opt.series[0] : null;
    const data = series && Array.isArray(series.data) ? series.data : null;
    if (data) {
      readSources = data
        .map((d) => ({
          name: d && d.name != null ? String(d.name) : null,
          percent: d && d.value != null && !isNaN(Number(d.value)) ? Number(d.value) : null,
        }))
        .filter((x) => x.name && x.percent != null);
    }
  } catch (e) { readSources = []; }
  if (!readSources.length && chartEl) {
    try {
      const texts = [...chartEl.querySelectorAll('text')].map((t) => {
        const m = (t.getAttribute('transform') || '').match(/translate\\(([\\d.]+)[ ,]([\\d.]+)/);
        return {
          s: (t.textContent || '').trim(),
          x: m ? Math.round(Number(m[1])) : -1,
          y: m ? Number(m[2]) : -1,
        };
      });
      const names = texts.filter((t) => /[\\u4e00-\\u9fa5]/.test(t.s) && !/%$/.test(t.s));
      const pcts = texts.filter((t) => /^\\d+(\\.\\d+)?%$/.test(t.s));
      readSources = names
        .map((nm) => {
          const hit = pcts.find((p) => p.x === nm.x);
          return hit ? { name: nm.s, percent: parseFloat(hit.s) } : null;
        })
        .filter(Boolean);
    } catch (e) { readSources = []; }
  }

  return {
    title: ad.title ?? null,
    publishDate: ad.publish_date ?? null,
    sendCount: str(s.send_uv),
    shareCount: str(n.share_uv),
    followAfterRead: str(n.follow_after_read_uv),
    readCount: str(n.read_uv),
    readUv: n.read_uv == null ? null : Number(n.read_uv),
    readSources,
  };
})()`;

const WECHAT_USERS_SCRIPT = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const text = document.body.innerText || '';
  if ((/扫码登录|请使用微信扫描二维码|手机微信扫一扫|登录超时|请重新登录|重新登录/.test(text)) && !/用户分析|用户增长|用户属性/.test(text)) {
    return { error: '公众号后台未登录，请先在专用 Chrome 扫码登录' };
  }
  /**
   * 用户增长表：时间 / 新增关注 / 取消关注 / 净增关注 / 累计关注，按日期倒序（首行最新）。
   * 必须排除日期选择器表（weui-desktop-picker__table）。
   */
  const growthTable = [...document.querySelectorAll('table')].find(
    (t) => !String(t.className).includes('picker'),
  );
  const growthRows = growthTable
    ? [...growthTable.querySelectorAll('tr')].slice(1).map((tr) =>
        [...tr.querySelectorAll('td')].map((td) => (td.textContent || '').trim()),
      )
    : [];
  const latest = growthRows.find((r) => /^\\d{4}-\\d{2}-\\d{2}$/.test(r[0] || '')) ?? null;

  return {
    date: latest?.[0] ?? null,
    newFollowers: latest?.[1] ?? null,
    unfollowers: latest?.[2] ?? null,
    netGrowth: latest?.[3] ?? null,
    totalFollowers: latest?.[4] ?? null,
  };
})()`;

/**
 * 用户属性（性别 / 年龄 / 城市 / 终端）在独立 URL `?action=attr`。
 * 注意：当前账号粉丝数 < 100 时后台只显示「需达到 100」的门槛提示，没有数据；
 * 此时返回 attrAvailable=false + 原因，前端据此显示「未解锁」而不是空白。
 */
const WECHAT_USERS_ATTR_SCRIPT = `(() => {
  const text = (document.body.innerText || '').replace(/\\s+/g, ' ');
  if (/登录超时|请重新登录/.test(text)) {
    return { error: '公众号后台未登录，请先在专用 Chrome 扫码登录' };
  }
  const locked = /需达到\\s*100|达到后的第二天/.test(text);
  const hasGender = /性别分布/.test(text) && /男|女/.test(text);
  return {
    attrAvailable: !locked && hasGender,
    attrReason: locked ? '账号关注用户数需达到 100 后才会展示用户属性' : null,
    attrText: text.slice(0, 1200),
  };
})()`;

const WECHAT_DASHBOARD_SCRIPTS: Record<WechatDashboardType, string> = {
  overview: WECHAT_OVERVIEW_SCRIPT,
  articles: WECHAT_ARTICLES_SCRIPT,
  users: WECHAT_USERS_SCRIPT,
};

export type WechatDashboardCollectResult = Record<
  WechatDashboardType,
  { ok: boolean; error?: string; identity?: string | null }
>;

export async function collectWechatDashboards(
  db: Db,
  opts: { accountSlug: string; dataDir: string; owner?: string },
): Promise<{ accountSlug: string; results: WechatDashboardCollectResult }> {
  const acct =
    db.select().from(accounts).where(eq(accounts.slug, opts.accountSlug)).get() ??
    db.select().from(accounts).where(eq(accounts.id, opts.accountSlug)).get();
  if (!acct) throw new Error(`未找到账号：${opts.accountSlug}`);
  if (acct.platform !== "wechat_mp") {
    throw new Error(`公众号看板仅支持公众号账号，当前账号平台为 ${acct.platform}`);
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

    const results: WechatDashboardCollectResult = {
      overview: { ok: false },
      articles: { ok: false },
      users: { ok: false },
    };

    let sessionToken: string | null = null;
    const order: WechatDashboardType[] = ["overview", "articles", "users"];
    for (const type of order) {
      try {
        let url = WECHAT_DASHBOARD_URLS[type];
        // 图文分析 / 用户分析需要会话 token：从首页跳转 URL 动态提取后拼接，避免硬编码敏感凭据
        if (type !== "overview" && sessionToken) {
          url += `${url.includes("?") ? "&" : "?"}token=${sessionToken}`;
        }
        const raw = await evaluateReadOnlyCdpPage<
          { error?: string; identity?: string | null; token?: string | null } & Record<
            string,
            unknown
          >
        >({
          port: cfg.port,
          url,
          expression: WECHAT_DASHBOARD_SCRIPTS[type],
          waitMs: 8000,
        });
        if (!raw || raw.error) {
          results[type] = { ok: false, error: raw?.error ?? "未读取到页面数据" };
          continue;
        }
        /* 用户属性在独立页面：粉丝 < 100 时后台无数据，返回未解锁原因 */
        if (type === "users") {
          let attrUrl = WECHAT_USERS_ATTR_URL;
          if (sessionToken) {
            attrUrl += `${attrUrl.includes("?") ? "&" : "?"}token=${sessionToken}`;
          }
          const attr = await evaluateReadOnlyCdpPage<{
            error?: string;
            attrAvailable?: boolean;
            attrReason?: string | null;
            attrText?: string | null;
          }>({
            port: cfg.port,
            url: attrUrl,
            expression: WECHAT_USERS_ATTR_SCRIPT,
            waitMs: 8000,
          });
          if (attr && !attr.error) {
            raw.attrAvailable = attr.attrAvailable ?? false;
            raw.attrReason = attr.attrReason ?? null;
            raw.attrText = attr.attrText ?? null;
          }
        }
        /* 图文分析：逐篇打开详情页补齐 D5 三项（送达人数 / 分享人数 / 阅读后关注人数） */
        if (type === "articles") {
          const rows = Array.isArray(raw.rows) ? (raw.rows as Array<Record<string, unknown>>) : [];
          const targets = rows.slice(0, MAX_ARTICLE_DETAILS);
          const failures: string[] = [];
          let collected = 0;
          for (const row of targets) {
            const msgid = typeof row.msgid === "string" ? row.msgid.trim() : "";
            const publishDate = typeof row.publishDate === "string" ? row.publishDate.trim() : "";
            if (!msgid || !publishDate) {
              failures.push(`${String(row.title ?? "")}：缺少 msgid/publish_date`);
              continue;
            }
            try {
              const detailUrl =
                "https://mp.weixin.qq.com/misc/appmsganalysis?action=detailpage" +
                `&msgid=${encodeURIComponent(msgid)}&publish_date=${encodeURIComponent(publishDate)}` +
                `&type=int&pageVersion=1${sessionToken ? `&token=${sessionToken}` : ""}&lang=zh_CN`;
              const detail = await evaluateReadOnlyCdpPage<{
                error?: string;
                sendCount?: string | null;
                shareCount?: string | null;
                followAfterRead?: string | null;
                readCount?: string | null;
                readUv?: number | null;
                readSources?: Array<{ name: string; percent: number }> | null;
              }>({
                port: cfg.port,
                url: detailUrl,
                expression: WECHAT_ARTICLE_DETAIL_SCRIPT,
                waitMs: 5000,
              });
              if (!detail || detail.error) {
                failures.push(`${String(row.title ?? "")}：${detail?.error ?? "未读取到数据"}`);
                continue;
              }
              row.sendCount = detail.sendCount ?? null;
              row.shareCount = detail.shareCount ?? null;
              row.followAfterRead = detail.followAfterRead ?? null;
              /* 列表页的阅读人数是「该行全部图文合计」口径，详情页 read_uv 为单篇口径，仅在列表缺失时补 */
              if (row.readCount == null && detail.readCount != null) row.readCount = detail.readCount;

              /*
               * 阅读来源：图表给的是「渠道 UV / 总 UV」百分比，用总 UV 反推人数。
               * 例：98.2758% × 174 = 171 人。百分比合计可能 >100%（同一用户多渠道进入），
               * 因此不做归一化，直接按原比例换算。
               */
              const readUv =
                typeof detail.readUv === "number" && detail.readUv > 0 ? detail.readUv : null;
              row.readSources = (detail.readSources ?? [])
                .filter((s) => s && typeof s.name === "string" && Number.isFinite(s.percent))
                .sort((a, b) => b.percent - a.percent)
                .map((s) => ({
                  name: s.name,
                  percent: Math.round(s.percent * 10) / 10,
                  count: readUv ? Math.round((s.percent / 100) * readUv) : null,
                }));
              collected += 1;
            } catch (err) {
              failures.push(
                `${String(row.title ?? "")}：${err instanceof Error ? err.message.slice(0, 120) : String(err)}`,
              );
            }
          }
          raw.detailTotal = targets.length;
          raw.detailCollected = collected;
          if (failures.length) raw.detailFailed = failures.slice(0, 5);
        }
        if (type === "overview" && typeof raw.token === "string" && raw.token.trim()) {
          sessionToken = raw.token.trim();
        }
        // 身份是防串号的唯一依据：读不到身份时也必须走校验，
        // 否则「登错号 + 页面改版导致读不到昵称」会把别的账号数据写进本账号。
        assertAccountIdentity(cfg.expectedIdentity, (raw.identity as string | undefined) ?? null);
        // token 是敏感凭据，仅用于本次会话拼接 URL，不落库
        const safePayload: Record<string, unknown> = { ...raw };
        delete safePayload.token;
        saveDashboardSnapshot(db, {
          accountId: acct.id,
          platform: acct.platform,
          dashboardType: type,
          payload: safePayload,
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
