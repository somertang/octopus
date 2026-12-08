import { accounts, type Db } from "@ws/db";
import { eq } from "drizzle-orm";
import { collectXhsDashboards } from "./xhs-dashboard.js";
import { collectWechatDashboards } from "./wechat-dashboard.js";
import { collectDouyinDashboards } from "./douyin-dashboard.js";
import { collectToutiaoDashboards } from "./toutiao-dashboard.js";
import { evaluateReadOnlyCdpPage, launchDedicatedChrome, readChromeCollectConfig } from "./chrome-collect.js";

/** 统一看板采集结果：各平台看板 key 的并集（前端按 ok/error 逐项汇总） */
export type PlatformDashboardResult = Record<
  string,
  { ok: boolean; error?: string; identity?: string | null }
>;

/**
 * 按账号所属平台分派到对应平台的 CDP 看板采集器。
 * 小红书 / 公众号 / 抖音均走「专用 Chrome 登录创作者中心 → 只读采集 → 快照落库」。
 */
export async function collectPlatformDashboards(
  db: Db,
  opts: { accountSlug: string; dataDir: string; owner?: string },
): Promise<{ accountSlug: string; results: PlatformDashboardResult }> {
  const acct =
    db.select().from(accounts).where(eq(accounts.slug, opts.accountSlug)).get() ??
    db.select().from(accounts).where(eq(accounts.id, opts.accountSlug)).get();
  if (!acct) throw new Error(`未找到账号：${opts.accountSlug}`);

  if (acct.platform === "xhs") {
    const r = await collectXhsDashboards(db, opts);
    return { accountSlug: r.accountSlug, results: r.results as PlatformDashboardResult };
  }
  if (acct.platform === "wechat_mp") {
    const r = await collectWechatDashboards(db, opts);
    return { accountSlug: r.accountSlug, results: r.results as PlatformDashboardResult };
  }
  if (acct.platform === "douyin") {
    const r = await collectDouyinDashboards(db, opts);
    return { accountSlug: r.accountSlug, results: r.results as PlatformDashboardResult };
  }
  if (acct.platform === "toutiao") {
    const r = await collectToutiaoDashboards(db, opts);
    return { accountSlug: r.accountSlug, results: r.results as PlatformDashboardResult };
  }
  throw new Error(`平台 ${acct.platform} 暂无数据看板采集`);
}

/** 各平台创作者后台登录页 URL（点击「请先登录」时在专用 Chrome 弹出，供用户扫码/验证码登录） */
const PLATFORM_LOGIN_URLS: Record<string, string> = {
  xhs: "https://creator.xiaohongshu.com/new/note-manager",
  wechat_mp: "https://mp.weixin.qq.com/",
  douyin: "https://creator.douyin.com/",
  toutiao: "https://mp.toutiao.com/",
};

/**
 * 各平台登录态探测脚本：只判断「当前专用 Chrome 是否已登录对应平台后台」，不采集任何数据。
 * 判定逻辑与各平台采集脚本的登录检测保持一致，返回 { loggedIn, identity }。
 */
const PLATFORM_LOGIN_PROBE: Record<string, { url: string; script: string; waitMs?: number }> = {
  xhs: {
    url: "https://creator.xiaohongshu.com/statistics/account/v2",
    script: `(async () => {
      const text = document.body.innerText || '';
      if ((/\\/login(?:[/?#]|$)/.test(location.href) || /扫码登录|手机号登录|验证码登录/.test(text)) && !/账号概览|数据看板/.test(text)) {
        return { loggedIn: false };
      }
      const nameEl = document.querySelector('.name-box, .account-name, .user-name, [class*="nick"]');
      return { loggedIn: true, identity: nameEl ? nameEl.textContent.trim() : null };
    })()`,
  },
  wechat_mp: {
    url: "https://mp.weixin.qq.com/",
    script: `(async () => {
      const text = document.body.innerText || '';
      if ((/扫码登录|请使用微信扫描二维码|手机微信扫一扫|登录超时|请重新登录|重新登录/.test(text)) && !/昨日概况|新增关注|总用户数|阅读总数/.test(text)) {
        return { loggedIn: false };
      }
      const nameEl = document.querySelector('.weui-desktop-account__nickname, .account_name, [class*="account_name"], [class*="nickname"]');
      const identity = nameEl ? nameEl.textContent.trim() : null;
      if (!identity && !/昨日概况|新增关注|总用户数|阅读总数/.test(text)) {
        return { loggedIn: false };
      }
      return { loggedIn: true, identity };
    })()`,
  },
  douyin: {
    url: "https://creator.douyin.com/creator-micro/data-center/operation",
    waitMs: 10000,
    script: `(async () => {
      const text = document.body.innerText || '';
      if (/我是创作者|我是MCN机构|扫码登录|验证码登录|密码登录|登录超时|登录过期|请重新登录/.test(text)) {
        return { loggedIn: false };
      }
      /**
       * 2026-12 实测：数据中心页面本身不渲染昵称节点（昵称只在首页侧栏），
       * 旧逻辑「只有识别到昵称才算已登录」会把已登录误判为未登录。
       * 改以业务区块「数据总览」作为登录依据，昵称/抖音号有则一并带回。
       */
      if (!/数据总览/.test(text)) {
        return { loggedIn: false };
      }
      const idMatch = text.match(/抖音号：\\s*([0-9]+)/);
      const nameEl = document.querySelector('[class*="nickname"], [class*="user-name"], [class*="account-name"]');
      let identity = nameEl ? nameEl.textContent.trim() : null;
      let douyinId = idMatch ? idMatch[1] : null;
      let secUid = null;
      /**
       * 数据中心页面 DOM 里没有昵称，但同域的用户信息接口一定被调用过（2026-12-06 真机确认）。
       * 只读拉一次该接口即可拿到真实昵称与抖音号——这是防串号提示里最关键的信息。
       */
      try {
        const resp = await fetch('/web/api/media/user/info/?device_platform=web', { credentials: 'include' });
        const json = await resp.json();
        const u = json && json.user;
        if (u) {
          if (u.nickname) identity = String(u.nickname).trim();
          if (u.unique_id) douyinId = String(u.unique_id).trim();
          if (u.sec_uid) secUid = String(u.sec_uid).trim();
        }
      } catch { /* 取不到就退回 DOM 读数，不影响登录态判定 */ }
      return { loggedIn: true, identity, douyinId, secUid };
    })()`,
  },
  toutiao: {
    url: "https://mp.toutiao.com/profile_v4/analysis/works-overall/all",
    waitMs: 10000,
    script: `(async () => {
      const text = document.body.innerText || '';
      // 头条未登录会 302 重定向到 /auth/page/login，这是最可靠的判定信号
      if (/\\/auth\\/page\\/login/.test(location.href) || /验证码登录|扫码登录|抖音登录|QQ登录|微信登录|密码登录/.test(text)) {
        return { loggedIn: false };
      }
      const nameEl = document.querySelector('[class*="nickname"], [class*="user-name"], [class*="account-name"]');
      const identity = nameEl ? nameEl.textContent.trim() : null;
      const hasData = /作品数据|作品分析|阅读量|播放量|粉丝分析|粉丝画像/.test(text);
      return { loggedIn: hasData || Boolean(identity), identity };
    })()`,
  },
};

/** 检查账号所属平台的登录态（只读，不落库，不采集数据）。 */
export async function checkPlatformLogin(
  db: Db,
  opts: { accountSlug: string; dataDir: string },
): Promise<{
  accountSlug: string;
  platform: string;
  loggedIn: boolean;
  identity: string | null;
  platformUserId?: string | null;
}> {
  const acct =
    db.select().from(accounts).where(eq(accounts.slug, opts.accountSlug)).get() ??
    db.select().from(accounts).where(eq(accounts.id, opts.accountSlug)).get();
  if (!acct) throw new Error(`未找到账号：${opts.accountSlug}`);

  const probe = PLATFORM_LOGIN_PROBE[acct.platform];
  if (!probe) throw new Error(`平台 ${acct.platform} 暂无登录态检测`);

  const cfg = readChromeCollectConfig(db, acct.slug, opts.dataDir);
  await launchDedicatedChrome({ profileDir: cfg.profileDir, port: cfg.port });

  const raw = await evaluateReadOnlyCdpPage<{
    loggedIn?: boolean;
    identity?: string | null;
    secUid?: string | null;
    douyinId?: string | null;
  }>({
    port: cfg.port,
    url: probe.url,
    expression: probe.script,
    waitMs: probe.waitMs ?? 6000,
  });

  return {
    accountSlug: acct.slug,
    platform: acct.platform,
    loggedIn: Boolean(raw?.loggedIn),
    identity: (raw?.identity ?? null) as string | null,
    // 抖音等平台的稳定标识：用于前端提示「当前登录的是哪个号」，
    // 也供采集时做防串号比对（昵称可改，标识不可改）。
    platformUserId: (raw?.secUid ?? raw?.douyinId ?? null) as string | null,
  };
}

/** 在专用 Chrome 中打开账号所属平台的登录页，供用户扫码/验证码登录。 */
export async function openPlatformLogin(
  db: Db,
  opts: { accountSlug: string; dataDir: string },
): Promise<{ accountSlug: string; platform: string; opened: boolean; alreadyRunning: boolean }> {
  const acct =
    db.select().from(accounts).where(eq(accounts.slug, opts.accountSlug)).get() ??
    db.select().from(accounts).where(eq(accounts.id, opts.accountSlug)).get();
  if (!acct) throw new Error(`未找到账号：${opts.accountSlug}`);

  const url = PLATFORM_LOGIN_URLS[acct.platform];
  if (!url) throw new Error(`平台 ${acct.platform} 暂无登录入口`);

  const cfg = readChromeCollectConfig(db, acct.slug, opts.dataDir);
  const res = await launchDedicatedChrome({
    profileDir: cfg.profileDir,
    port: cfg.port,
    openUrl: url,
  });

  return {
    accountSlug: acct.slug,
    platform: acct.platform,
    opened: true,
    alreadyRunning: res.alreadyRunning,
  };
}
