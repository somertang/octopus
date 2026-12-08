import type { ReactNode } from "react";
import { getPlatformSpec } from "@ws/shared";
import { DouyinDashboard } from "@/pages/dashboards/DouyinDashboard";
import { WechatDashboard } from "@/pages/dashboards/WechatDashboard";
import { ToutiaoDashboard } from "@/pages/dashboards/ToutiaoDashboard";
import { XhsDashboard } from "@/pages/dashboards/xhs/XhsDashboard";

/**
 * 平台看板注册表。
 *
 * 新增一个平台看板只需两步：
 * 1. 在 `PLATFORM_SPECS[platform].dashboards` 登记 Tab（驱动侧栏入口与路由）；
 * 2. 在这里加一行 `platformKey: (type) => <XxxDashboard type={type} />`。
 *
 * 路由壳、侧栏动态入口、snapshot 拉取都不需要再改。
 */
const DASHBOARD_REGISTRY: Record<string, (type: string) => ReactNode> = {
  xhs: (type) => <XhsDashboard type={type as "account" | "content" | "fans"} />,
  douyin: (type) => <DouyinDashboard type={type} />,
  wechat_mp: (type) => <WechatDashboard type={type} />,
  toutiao: (type) => <ToutiaoDashboard type={type} />,
};

/** 路由壳：按 platform 分派到对应平台看板，未注册平台回落到小红书三看板 */
export function DashboardPage({ platform, type }: { platform: string; type: string }) {
  const spec = getPlatformSpec(platform);
  const render = DASHBOARD_REGISTRY[spec.id] ?? DASHBOARD_REGISTRY.xhs;
  return <>{render!(type)}</>;
}
