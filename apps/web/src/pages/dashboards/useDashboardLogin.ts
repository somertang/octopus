import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";

/**
 * 数据看板登录态管理：页面加载时先检测「当前专用 Chrome 是否已登录对应平台后台」，
 * 未登录时引导用户点击「请先登录」打开专用 Chrome 登录页，登录完成后可手动刷新。
 * 抖音 / 小红书 / 微信公众号分别独立调用（accountKey 即当前平台账号）。
 */
export type DashboardLoginStatus = "checking" | "logged-in" | "logged-out";

/**
 * 登录态检测要拉起专用 Chrome 并等页面加载，单次约 20–30 秒。
 * 看板切换 Tab（作品/粉丝）会重新挂载组件，若不缓存就会每次都转一次检测圈。
 * 这里做 60 秒会话级缓存：命中时直接给出上次结果，用户点「刷新」仍会重新检测。
 */
const CACHE_TTL_MS = 60_000;
type CachedLogin = {
  at: number;
  status: DashboardLoginStatus;
  identity: string | null;
  checkError: string | null;
};
const loginCache = new Map<string, CachedLogin>();

export function useDashboardLogin(accountKey: string | null) {
  const cached = accountKey ? loginCache.get(accountKey) : undefined;
  const fresh = cached && Date.now() - cached.at < CACHE_TTL_MS ? cached : undefined;
  const cachedAt = fresh?.at ?? 0;

  const [status, setStatus] = useState<DashboardLoginStatus>(fresh?.status ?? "checking");
  const [identity, setIdentity] = useState<string | null>(fresh?.identity ?? null);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const [checkError, setCheckError] = useState<string | null>(fresh?.checkError ?? null);

  const check = useCallback(async () => {
    if (!accountKey) {
      setStatus("logged-out");
      setIdentity(null);
      return;
    }
    setStatus("checking");
    setCheckError(null);
    let next: CachedLogin = { at: Date.now(), status: "logged-out", identity: null, checkError: null };
    try {
      const res = await api.dashboardLoginStatus(accountKey);
      if (res.ok && res.loggedIn) {
        next = { ...next, status: "logged-in", identity: res.identity ?? null };
      } else if (!res.ok && res.error) {
        next = { ...next, checkError: res.error };
      }
    } catch (e) {
      // 检测失败（如本机未装 Chrome）仍退回未登录态，登录按钮可继续尝试打开登录页
      next = { ...next, checkError: e instanceof Error ? e.message : "登录态检测失败" };
    }
    loginCache.set(accountKey, next);
    setStatus(next.status);
    setIdentity(next.identity);
    setCheckError(next.checkError);
  }, [accountKey]);

  useEffect(() => {
    // 命中 60 秒缓存时不重复拉 Chrome，避免切 Tab 反复转圈
    if (cachedAt) return;
    void check();
  }, [check, cachedAt]);

  const openLogin = useCallback(async () => {
    if (!accountKey) return;
    setOpening(true);
    setOpenError(null);
    try {
      const res = await api.dashboardOpenLogin(accountKey);
      if (!res.ok && res.error) setOpenError(res.error);
    } catch (e) {
      setOpenError(e instanceof Error ? e.message : "打开登录页失败");
    } finally {
      setOpening(false);
    }
  }, [accountKey]);

  return { status, identity, opening, openError, checkError, check, openLogin };
}
