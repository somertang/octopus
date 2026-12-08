# Octopus — 多平台创作者智能工作台

> **Reach Further, Create Deeper.**
> 一套本地优先（Local-First）、空间隔离、规范驱动的多平台内容生产与数据复盘工作台。

Octopus 面向多平台内容创作者，提供从**热点发现 → 参考剪藏 → 选题立项 → 多形式创作与生图 → 多平台适配导出 → 数据监控复盘**的完整闭环。全部核心业务数据默认保存在本机 SQLite（支持 FTS5 全文检索），密钥与平台凭据仅存于本地。

---

## 核心特性

- **多创作空间与账号管理**
  - 以创作空间（Workspace）隔离管理热点、参考库、选题池、账号定位、写作规范、视觉风格与 IP 形象。
  - 支持小红书、公众号、抖音、B 站、头条等平台账号接入与主页作品同步（支持 `wechat-mp-tools` 与只读 Chrome Profile 回采）。
- **全网热点雷达与参考素材库**
  - 内置 21 个热榜与资讯采集源（微博、知乎、百度、抖音、B 站、GitHub、Hacker News、掘金、V2EX、少数派、澎湃新闻等），支持自定义 RSS 与 Apify 海外社媒扩展。
  - 配套 Chrome 扩展支持一键剪藏小红书笔记、对标博主、知乎回答、公众号文章与网页金句到参考库。
  - 集成 Tavily / Firecrawl / Keenable 联网检索兜底，辅助素材收集与事实核验。
- **内容项目与五种作品形式**
  - 支持在同一内容项目下交付多件不同形式的作品：**图文、长文、短文、视频、播客**。
  - 提供草稿修订控制、合规检查、不可变定稿版本与 ZIP 作品包导出。
- **多平台适配与公众号排版**
  - 基于平台规则将定稿作品一键生成目标平台适配稿与发布包（如微信公众号图文/图片消息、小红书图文笔记）。
  - 提供独立的公众号排版预览工具，按空间公众号主题快速渲染，不污染内容库。
- **AI 助手与受控插件运行时**
  - 支持多网关、多模型目录配置、按模态路由及单次费用审批阈值控制。
  - 支持受控内容插件（如 `six-page-infographic` 六页 IP 图文），严格遵循材料授权、大纲确认、逐页生成与结果对账机制。
  - 内置对话式「章鱼小助手」，并独立提供只读 MCP 服务供外部 Agent 查询工作台数据。
- **运营监控、自动化与安全边界**
  - 提供多平台数据监控大屏、任务调度器、系统体检、企业微信/飞书 Webhook 通知及 iOS Scriptable 只读小组件接口。
  - 默认仅监听 `127.0.0.1`；可选开启远程访问口令/OTP 鉴权；网关 API Key 与公众号凭据使用本机 AES-256-GCM 加密存储。

---

## 技术栈

| 层级 | 主要技术 |
|---|---|
| 前端工作台 | React 19, Vite 7, TypeScript, TanStack Router, Tailwind CSS v4, shadcn/ui (Base UI), ECharts, dnd-kit, Vercel AI SDK |
| 后端与核心 | Node.js 22+, Hono, SQLite (`better-sqlite3` + FTS5), Drizzle ORM, Zod, `@modelcontextprotocol/sdk` |
| 浏览器扩展 | Chrome Extension Manifest V3, esbuild |
| 包管理与测试 | pnpm Workspace (`pnpm@12.21.0`), Vitest |

---

## 环境要求

- **Node.js >= 22**（仓库根目录已提供 `.nvmrc`）
- **pnpm >= 12**（`packageManager: pnpm@12.21.0`）
- **OpenAI 兼容模型网关**（可选，默认指向 `http://127.0.0.1:3425/v1`；也可在界面「设置 → 模型与网关」中随时新增与切换）

---

## 快速开始

### 1. 安装依赖与配置环境变量

```bash
pnpm install
cp .env.example .env
```

按需编辑 `.env`（如填入本地网关地址 `GATEWAY_BASE_URL` 与密钥 `GATEWAY_API_KEY`）。

> **安全提示**：`.env`、本地数据库及密钥文件已加入 `.gitignore`，切勿将真实密钥提交到代码仓库。

### 2. 初始化数据库

首次启动若尚未创建 `data/app.db`，需先执行数据库迁移（迁移脚本内置生产库保护锁，默认路径需显式开启确认环境变量）：

```bash
WS_ALLOW_DEFAULT_DB_MIGRATION=1 pnpm db:migrate
```

### 3. 启动开发服务

```bash
pnpm dev
```

启动后服务仅绑定在本机回环地址：
- **前端界面**：`http://127.0.0.1:5173`
- **后端 API**：`http://127.0.0.1:8787`

首次进入可前往「设置 → 模型与网关」配置模型网关，或在「设置 → 外部数据源」按需配置联网搜索、Apify 或 `wechat-mp-tools`。

### 4. 生产构建与运行

```bash
pnpm build
pnpm start
```

---

## 扩展与工具

### Chrome 采集助手（`@ws/extension`）

构建浏览器扩展：

```bash
pnpm --filter @ws/extension build
```

构建产物输出在 `apps/extension/dist`，在 Chrome 打开 `chrome://extensions` 并开启「开发者模式」，点击「加载已解压的扩展程序」选择该目录即可使用（默认快捷键 `Alt+S` 一键剪藏）。

### 只读 MCP 服务（`@ws/server`）

通过 stdio 为外部 Agent（如 Claude Code、Codex 等）提供只读工作台数据查询（账号列表、选题、内容项目、作品与交付包，不开放写权限）：

```bash
pnpm --filter @ws/server mcp
```

---

## 项目结构

```text
.
├── apps/
│   ├── web/                # Vite + React 前端工作台
│   ├── server/             # Hono HTTP API、调度器与只读 MCP 服务
│   └── extension/          # Chrome 采集助手（Manifest V3）
├── packages/
│   ├── core/               # 核心业务逻辑（空间、项目/作品、适配、插件、LLM 路由、雷达、加密、重置）
│   ├── db/                 # Drizzle Schema、SQL 迁移与 FTS5 索引
│   ├── shared/             # 共享 Zod Schema、DTO 类型与平台规范
│   ├── wechat/             # wechat-mp-tools 本地抓取产物的只读解析与安全校验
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
| `pnpm build` | 全量构建所有 `packages/*` 与 `apps/*` |
| `pnpm start` | 启动后端服务 |
| `pnpm db:generate` | 根据 Drizzle Schema 生成迁移文件 |
| `pnpm db:migrate` | 执行数据库迁移（默认路径需附带 `WS_ALLOW_DEFAULT_DB_MIGRATION=1`） |
| `pnpm typecheck` | 对所有工作区包执行 TypeScript 类型检查 |
| `pnpm test` | 运行工作区内已配置的单测套件 |

### 全局快捷键

| 快捷键 | 功能 |
|---|---|
| `⌘K` / `Ctrl+K` | 打开命令面板 |
| `⌘J` / `Ctrl+J` | 打开 / 收起章鱼小助手 |
| `⌘⇧A` / `Ctrl+Shift+A` | 切换创作空间 |
| `Alt+S` | Chrome 采集助手一键剪藏当前页或选中文本 |

---

## 安全与本地隐私说明

- 默认仅监听 `127.0.0.1`，不向公网暴露服务端口；如需局域网或隧道访问，可在「设置 → 系统与高级」中启用远程访问口令或动态验证码校验。
- 网关 API Key 与平台 Secret 采用本地随机主密钥（`data/.secret`）经 AES-256-GCM 加密存储，不在 API 响应和错误日志中明文回显。
- 运行数据目录（`data/*.db`、`data/.secret`、`data/chrome-profiles/`、`data/backups/` 等）及 `.env` 均已配置于 [`.gitignore`](.gitignore)。
