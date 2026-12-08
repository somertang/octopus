/**
 * @ws/wechat —— 微信公众号工具集（wechat-mp-tools）的对接适配包。
 *
 * 架构定位：
 * - 纯客户端适配层，不包含任何抓取算法或解析逻辑的本地副本；
 * - 底层服务由 Docker 容器（wechat-mp-rss / wechat-mp-tools-full）统一承载与运行；
 * - 本包提供：
 *   1. REST API 客户端（probeService, collectLatest, collectStatus）；
 *   2. 数据卷挂载只读适配器（loadRssArticles, remapContainerPath, isAllowedArticlePath, resolveArticleFile）。
 */

export * from "./source/articles.js";
export * from "./source/client.js";

export type CapabilityKind = "container-api" | "data-mount";

export type Capability = {
  id: string;
  name: string;
  kind: CapabilityKind;
  source: string;
  note: string;
};

export const CAPABILITY_MATRIX: Capability[] = [
  {
    id: "source.articles.read",
    name: "读取容器挂载的文章与离线 HTML",
    kind: "data-mount",
    source: "data/rss_articles.json & data/articles_full/**",
    note: "只读文件适配器，支持容器路径重写与严格安全隔离白名单",
  },
  {
    id: "source.service.client",
    name: "触发抓取与查询状态（Docker HTTP API）",
    kind: "container-api",
    source: "Docker HTTP :5200 (宿主机映射 9001)",
    note: "调用容器 REST 接口（/healthz, /api/articles/*），支持 Basic Auth",
  },
];
