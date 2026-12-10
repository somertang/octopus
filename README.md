<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/web/public/octopus-logo.png" />
    <source media="(prefers-color-scheme: light)" srcset="apps/web/public/octopus-logo-light.png" />
    <img src="apps/web/public/octopus-logo-light.png" alt="Octopus Logo" width="88" height="88" />
  </picture>

  <h1>Octopus</h1>
  <p><strong>Reach Further, Create Deeper.</strong></p>
  <p>一套本地优先（Local-First）、空间隔离、规范驱动的多平台创作者智能工作台</p>

  <p>
    <img src="https://img.shields.io/badge/Node.js-%3E%3D22-339933?logo=node.js&logoColor=white" alt="Node.js >= 22" />
    <img src="https://img.shields.io/badge/pnpm-12.21.0-F69220?logo=pnpm&logoColor=white" alt="pnpm 12.21.0" />
    <img src="https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/SQLite-FTS5%20Local--First-003B57?logo=sqlite&logoColor=white" alt="SQLite FTS5" />
    <img src="https://img.shields.io/badge/MCP-Read--Only%20Server-6E56CF" alt="MCP Read-Only Server" />
  </p>

  <p>
    <a href="#工作流概览">工作流概览</a> ·
    <a href="#核心特性">核心特性</a> ·
    <a href="#快速开始">快速开始</a> ·
    <a href="#环境变量说明">环境变量</a> ·
    <a href="#扩展与生态集成">扩展与 MCP</a> ·
    <a href="#项目结构">项目结构</a> ·
    <a href="#安全与本地隐私">安全与隐私</a>
  </p>
</div>

---

**Octopus** 面向多平台内容创作者，提供从 **热点发现 → 参考剪藏 → 选题立项 → 多形式创作与生图 → 多平台适配导出 → 数据监控复盘** 的完整闭环。全部核心业务数据默认保存在本机 SQLite（WAL 模式 + FTS5 全文检索），模型密钥与平台凭据仅存于本地并加密落盘。

---

## 工作流概览

```mermaid
flowchart LR
    A["热点雷达 & 采集<br/>21 个内置源 / RSS / Apify<br/>Chrome 剪藏 / 联网检索"] --> B["参考库 & 选题池<br/>空间隔离 · 全文检索<br/>账号画像评分过滤"]
    B --> C["内容项目 & 创作<br/>图文 · 长文 · 短文 · 视频 · 播客<br/>受控插件 · 章鱼小助手"]
    C --> D["质检与定稿<br/>草稿并发控制 · 合规检查<br/>不可变定稿 · ZIP 作品包"]
    D --> E["多平台适配<br/>小红书 · 公众号 · 抖音 · 头条<br/>独立公众号排版预览"]
    E --> F["数据监控与复盘<br/>多平台看板 · 自动调度<br/>企微/飞书推送 · 小组件"]
```

---

## 核心特性

- **多创作空间与账号隔离**
  - 以创作空间（Workspace）为边界，完全隔离热点、参考库、选题池、账号定位、写作规范（Specs）、视觉风格与 IP 形象。
  - 支持小红书、微信公众号、抖音、B 站、今日头条等平台账号接入与主页作品同步（支持 `wechat-mp-tools` Docker 服务与只读 Chrome Profile 采集）。
- **全网热点雷达与参考素材库**
  - 内置 21 个热榜与资讯采集源（微博、知乎、百度、抖音、今日头条、贴吧、B 站、V2EX、GitHub Trending、Hacker News、掘金、36Kr、虎嗅、少数派、Linux.do、什么值得买、澎湃新闻、IT 之家、华尔街见闻等），支持自定义 RSS 与 Apify（Twitter/X、Reddit）扩展。
  - 配套 Chrome 扩展（`@ws/extension`）支持一键剪藏小红书笔记、对标博主、知乎回答、公众号文章与网页金句到参考库。
  - 集成 Tavily / Firecrawl / Keenable 多级兜底联网检索与正文抓取，辅助素材核验。
- **内容项目与五种作品形式**
  - 在同一内容项目下协同交付 **图文、长文、短文、视频、播客** 五种形态的作品。
  - 提供草稿乐观并发修订控制、文本合规检查、不可变定稿版本（`content_work_revisions`）与标准 ZIP 作品包导出。
- **多平台适配与公众号排版工具**
  - 基于平台规则校验状态，将已定稿母稿一键生成 **小红书、微信公众号、抖音、今日头条** 适配稿与发布包，不污染母稿内容。
  - 提供独立的公众号排版预览工具（`/tools/mp-format`），按空间主题快速渲染排版效果。
- **多模型路由与受控插件运行时**
  - 支持接入多个 OpenAI 兼容网关、按模态（文本 / 图像 / 视频 / 语音 / 转写）路由默认模型、故障自动回退，并支持单次费用审批阈值控制。
  - 支持受控内容插件（如 `six-page-infographic` 六页 IP 图文），遵循材料授权、大纲确认、逐页生图与产物对账机制。
  - 内置对话式「章鱼小助手」（支持联网核验），同时独立提供只读 MCP 服务供外部 Agent 查询工作台数据。
- **运营监控、自动化与安全边界**
  - 内置多平台数据看板、商业归因统计、任务调度器、系统体检（Doctor）、企微/飞书 Webhook 通知及 iOS Scriptable 只读小组件接口。

---

## 技术栈

| 层级 | 主要技术 |
|---|---|
| **前端工作台** | React 19, Vite 7, TypeScript, TanStack Router & Query, Tailwind CSS v4, shadcn/ui (Base UI), ECharts, dnd-kit, Vercel AI SDK |
| **后端与核心** | Node.js 22+, Hono, SQLite (`better-sqlite3` + FTS5), Drizzle ORM, Zod, `@modelcontextprotocol/sdk` |
| **浏览器扩展** | Chrome Extension Manifest V3, esbuild |
| **工程化与测试** | pnpm Workspace (`pnpm@12.21.0`), Vitest, tsx |

---

## 快速开始

### 环境要求

- **Node.js >= 22**（根目录已提供 [`.nvmrc`](.nvmrc)）
- **pnpm >= 12**（`packageManager: pnpm@12.21.0`，可通过 `corepack enable` 启用）
- **OpenAI 兼容模型网关**（可选，默认指向 `http://127.0.0.1:3425/v1`；也可启动后在「设置 → 模型与网关」中可视化配置）

### 1. 安装依赖与配置环境变量

```bash
pnpm install
cp .env.example .env
```

按需编辑 `.env`（如填入模型网关地址 `GATEWAY_BASE_URL` 与密钥 `GATEWAY_API_KEY`）。

> [!CAUTION]
> `.env`、本地数据库（`data/*.db`）与本地主密钥（`data/.secret`）均已加入 [`.gitignore`](.gitignore)，切勿将真实密钥或个人数据提交至代码仓库。

### 2. 初始化数据库

首次启动若尚未生成 `data/app.db`，需执行数据库迁移。迁移脚本内置默认生产库保护锁，初始化默认路径时需显式开启确认变量：

```bash
WS_ALLOW_DEFAULT_DB_MIGRATION=1 pnpm db:migrate
```

### 3. 启动开发服务

```bash
pnpm dev
```

启动后服务默认仅监听本机回环地址：
- **前端工作台**：`http://127.0.0.1:5173`
- **后端 API 服务**：`http://127.0.0.1:8787`

首次进入页面后，建议按以下顺序完成初始化：
1. 新建你的第一个平台账号（如小红书或公众号）以解锁空间业务视图；
2. 前往「设置 → 模型与网关」配置并测试模型连通性；
3. 按需在「设置 → 外部数据源」配置联网检索、Apify 或 `wechat-mp-tools`。

### 4. 构建与运行

```bash
pnpm build
```

`pnpm build` 会编译所有 `packages/*`、前端静态产物（`apps/web/dist`）与后端服务（`apps/server/dist`）。

- **启动后端 API 服务**（监听 `SERVER_HOST:SERVER_PORT`，默认 `http://127.0.0.1:8787`）：
  ```bash
  pnpm start
  ```
- **预览前端构建产物**（后端服务不直接托管前端静态资源，生产部署建议使用 Nginx / Caddy 托管 `apps/web/dist` 并将 `/api` 反向代理至 `:8787`，本地预览可执行）：
  ```bash
  pnpm --filter @ws/web preview
  ```

---

## 环境变量说明

以下变量可在根目录 [`.env.example`](.env.example) 中找到默认值：

| 变量名 | 默认值 | 说明 |
|---|---|---|
| `GATEWAY_BASE_URL` | `http://127.0.0.1:3425/v1` | 本地或远程 OpenAI 兼容模型网关地址 |
| `GATEWAY_API_KEY` | `sk-replace-me` | 网关 API Key（仅存于本机） |
| `SERVER_HOST` | `127.0.0.1` | 后端服务监听地址（默认仅本机回环） |
| `SERVER_PORT` | `8787` | 后端服务监听端口 |
| `DATABASE_PATH` | `./data/app.db` | SQLite 数据库文件路径（相对仓库根目录） |
| `ASSETS_DIR` | `./data/assets` | 图片等媒体资产存储目录 |
| `DATA_DIR` | `./data` | 运行产物、导出包与备份根目录（跑临时实例或测试时建议修改此项以避免污染主库） |
| `WS_ALLOW_DEFAULT_DB_MIGRATION` | 未设置 | 执行 `pnpm db:migrate` 迁移默认库时需设为 `1` |

---

## 扩展与生态集成

### 1. Chrome 采集助手（`@ws/extension`）

构建扩展产物（或直接生成压缩包）：

```bash
pnpm --filter @ws/extension build
# 或打包为 apps/extension/octopus-extension.zip
pnpm --filter @ws/extension zip
```

安装方式：
1. 在 Chrome 浏览器打开 `chrome://extensions` 并开启右上角 **「开发者模式」**；
2. 点击 **「加载已解压的扩展程序」**，选择 `apps/extension/dist` 目录；
3. 确保本地后端（`127.0.0.1:8787`）处于运行状态，使用快捷键 `Alt+S` 或点击扩展图标即可一键剪藏当前页或选中金句。

### 2. 只读 MCP 服务（`@ws/server`）

通过 `stdio` 为外部 AI Agent（如 Claude Code、Claude Desktop、Codex 等）提供只读工作台数据查询，严格隔离写操作，避免外部 Agent 越权修改内容库：

```bash
pnpm --filter @ws/server mcp
```

已开放的 8 个只读工具：
- `list_accounts`：列出账号清单
- `list_topics`：按账号与状态查询选题池
- `list_projects`：列出内容项目及其作品
- `get_work`：读取作品草稿、定稿版本与交付包
- `list_work_packages`：列出指定作品的全部交付包登记
- `list_work_publications`：查询作品发布记录
- `get_work_metrics`：读取作品按日及采样监控指标
- `list_work_campaigns`：读取作品商业归因记录

在 MCP 客户端配置示例（将 `/path/to/self-media-workplace` 替换为本仓库绝对路径）：

```json
{
  "mcpServers": {
    "octopus-workbench": {
      "command": "pnpm",
      "args": ["--dir", "/path/to/self-media-workplace", "--filter", "@ws/server", "mcp"]
    }
  }
}
```

### 3. 微信公众号采集对接（`@ws/wechat`）

支持对接 `wechat-mp-tools`（Docker 容器化部署，默认端口 `9001` / `5200`）进行公众号文章抓取与离线 HTML 只读挂载解析，详见 [`packages/wechat/README.md`](packages/wechat/README.md)。

---

## 项目结构

```text
.
├── apps/
│   ├── web/                # Vite + React 19 前端工作台
│   ├── server/             # Hono HTTP API、定时调度器与只读 MCP 服务
│   └── extension/          # Chrome 采集助手（Manifest V3）
├── packages/
│   ├── core/               # 核心领域逻辑（空间、项目/作品、适配、插件、LLM 路由、雷达、加密）
│   ├── db/                 # Drizzle Schema、SQL 迁移文件与 FTS5 索引
│   ├── shared/             # 共享 Zod Schema、DTO 类型与平台规范
│   ├── wechat/             # wechat-mp-tools Docker 服务适配与本地产物只读解析
│   └── renderers/          # 卡片与排版渲染器占位包
├── data/                   # 本地 SQLite 数据库、密钥与运行产物（不入库）
├── prototype/              # 早期 UI/UX 静态原型
└── tools/                  # 本地脚手架与辅助工具
```

---

## 常用脚本与快捷键

### Workspace 命令

| 命令 | 说明 |
|---|---|
| `pnpm dev` | 并行启动前端（`:5173`）与后端（`:8787`）开发服务 |
| `pnpm dev:web` / `pnpm dev:server` | 单独启动前端或后端开发服务 |
| `pnpm build` | 全量构建所有 `packages/*`、`apps/web` 与 `apps/server` |
| `pnpm start` | 启动后端 API 服务（`apps/server`） |
| `pnpm db:generate` | 根据 Drizzle Schema 生成新的 SQL 迁移文件 |
| `pnpm db:migrate` | 执行数据库迁移（默认库需附带 `WS_ALLOW_DEFAULT_DB_MIGRATION=1`） |
| `pnpm typecheck` | 对所有工作区包执行 TypeScript 类型检查 |
| `pnpm test` | 运行 Vitest 单元测试套件（`@ws/core`、`@ws/wechat`） |
| `pnpm --filter @ws/server test:isolated` | 运行服务端隔离验证脚本（自动跳过会产生真实付费调用的生图脚本） |

### 全局快捷键

| 快捷键 | 功能 |
|---|---|
| `⌘K` / `Ctrl+K` | 打开全局命令面板 |
| `⌘J` / `Ctrl+J` | 打开 / 收起章鱼小助手 |
| `⌘⇧A` / `Ctrl+Shift+A` | 轮换切换创作空间 |
| `Alt+S` | Chrome 采集助手一键剪藏当前页或选中金句 |

---

## 安全与本地隐私

- **本机回环隔离**：默认仅绑定 `127.0.0.1`，不向局域网或公网暴露服务端口；如确需远程或内网穿透访问，可在「设置 → 系统与高级」中开启远程访问口令或企微/飞书动态验证码（附带 CSRF Origin 校验）。
- **本地凭据加密**：模型网关 API Key 与公众号 AppSecret 等敏感凭据使用本地自动生成的 32 字节主密钥（`data/.secret`，权限 `0600`）经 **AES-256-GCM** 加密落盘，API 响应与错误日志均自动脱敏（`sk-...` 密钥不会明文回显）。
- **版本库防误提交**：所有运行态数据库（`data/*.db`）、加密主密钥（`data/.secret`）、浏览器登录态缓存（`data/chrome-profiles/`）、备份产物及 `.env` 均已在 [`.gitignore`](.gitignore) 中严格排除。
