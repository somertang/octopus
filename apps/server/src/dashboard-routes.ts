import type { Db } from "@ws/db";
import { checkPlatformLogin, collectPlatformDashboards, getDashboardSnapshots, openPlatformLogin } from "@ws/core";
import type { Hono } from "hono";

/**
 * 小红书创作者后台「数据看板」采集与读取接口。
 * - POST /api/dashboard/collect          触发三个看板采集（复用 CDP 专用 Chrome，耗时约 30 秒）
 * - GET  /api/dashboard/snapshots        读取三个看板各自最新快照
 */
export function mountDashboardRoutes(app: Hono, db: Db, opts: { dataDir: string }) {
  const { dataDir } = opts;

  app.post("/api/dashboard/collect", async (c) => {
    try {
      const account = c.req.query("account");
      if (!account) {
        return c.json({ ok: false, error: "缺少 account 参数" }, 400);
      }
      const result = await collectPlatformDashboards(db, {
        accountSlug: account,
        dataDir,
      });
      return c.json({ ok: true, ...result });
    } catch (err) {
      return c.json(
        { ok: false, error: err instanceof Error ? err.message.slice(0, 220) : String(err) },
        400,
      );
    }
  });

  app.get("/api/dashboard/snapshots", (c) => {
    try {
      const account = c.req.query("account");
      if (!account) {
        return c.json({ ok: false, error: "缺少 account 参数" }, 400);
      }
      return c.json({ ok: true, ...getDashboardSnapshots(db, account) });
    } catch (err) {
      return c.json(
        { ok: false, error: err instanceof Error ? err.message.slice(0, 220) : String(err) },
        400,
      );
    }
  });

  // 登录态检测：页面加载时判断当前专用 Chrome 是否已登录对应平台后台（只读，不采集）。
  app.get("/api/dashboard/login-status", async (c) => {
    try {
      const account = c.req.query("account");
      if (!account) {
        return c.json({ ok: false, error: "缺少 account 参数" }, 400);
      }
      return c.json({ ok: true, ...(await checkPlatformLogin(db, { accountSlug: account, dataDir })) });
    } catch (err) {
      return c.json(
        { ok: false, error: err instanceof Error ? err.message.slice(0, 220) : String(err) },
        400,
      );
    }
  });

  // 打开登录页：在专用 Chrome 中弹出对应平台后台，供用户扫码/验证码登录。
  app.post("/api/dashboard/open-login", async (c) => {
    try {
      const account = c.req.query("account");
      if (!account) {
        return c.json({ ok: false, error: "缺少 account 参数" }, 400);
      }
      return c.json({ ok: true, ...(await openPlatformLogin(db, { accountSlug: account, dataDir })) });
    } catch (err) {
      return c.json(
        { ok: false, error: err instanceof Error ? err.message.slice(0, 220) : String(err) },
        400,
      );
    }
  });
}
