# @ws/wechat

微信公众号工具集（wechat-mp-tools）的 Docker 对接适配包。

## 架构定位

本项目采用 **Docker 容器化服务作为唯一真实后端**，本包不再维护本地 Python 逻辑的 TypeScript 冗余转写副本或子进程桥接，仅作为轻量、零外部运行时依赖的对接适配器。

```
┌─────────────────────────────────┐
│     Octopus 自媒体工作台        │
│                                 │
│   apps/server (Hono REST API)   │
│                │                │
│                ▼                │
│        @ws/wechat 适配包         │
└───────┬─────────────────▲───────┘
        │ HTTP API        │ 挂载读取
        ▼ (9001 端口)      │ (本地文件)
┌─────────────────────────┴───────┐
│ Docker 容器 (wechat-mp-rss)     │
│ - wechat-mp-tools 服务端        │
│ - 账号池、登录态维护、增量抓取   │
│ - 持久化数据目录 data/           │
└─────────────────────────────────┘
```

## 核心能力

| 模块 | 文件 | 职责 |
|---|---|---|
| **REST API Client** | `src/source/client.ts` | 探活容器状态（`/healthz`）、触发公众号最新文章抓取、轮询下载进度，支持 Basic Auth |
| **数据挂载只读适配器** | `src/source/articles.ts` | 读取容器输出的 `rss_articles.json` 与正文离线 HTML、安全目录白名单校验、容器路径重写（`/app/data` → 宿主机路径） |

## 快速调用

```ts
import { probeService, collectLatest, loadRssArticles } from "@ws/wechat";

// 1. 探活 Docker 容器服务
const status = await probeService({
  baseUrl: "http://127.0.0.1:9001",
  adminPassword: "",
});
console.log("容器状态:", status.online ? "在线" : "离线");

// 2. 读取已挂载的文章数据
const articles = await loadRssArticles("/path/to/docker/data", {
  remapPath: (containerPath) => containerPath.replace("/app/data", "/path/to/docker/data"),
});
console.log(`已加载 ${articles.items.length} 篇文章`);
```
