import { sql } from "drizzle-orm";
import {
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

const timestamps = {
  createdAt: text("created_at")
    .notNull()
    .default(sql`(datetime('now'))`),
  updatedAt: text("updated_at")
    .notNull()
    .default(sql`(datetime('now'))`),
};

/**
 * 创作空间（Space）：第一层工作区容器，代表一个创作者 IP、品牌或赛道。
 * 同空间内的多平台账号共享热点、参考库、选题池与通用规范。
 */
export const workspaces = sqliteTable("workspaces", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  description: text("description"),
  color: text("color"),
  sortOrder: integer("sort_order").notNull().default(0),
  lastPath: text("last_path").notNull().default("/today"),
  /** 空间级生图风格参考图（由 accounts.style_ref_asset_ids 上移，L1.3） */
  styleRefAssetIds: text("style_ref_asset_ids").notNull().default("[]"),
  ...timestamps,
});

export const accounts = sqliteTable("accounts", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  platform: text("platform").notNull(), // xhs | wechat_mp
  status: text("status").notNull().default("active"),
  /** 所属创作空间（Space）；为空时由运行时自动归拢到默认主空间 */
  workspaceId: text("workspace_id").references(() => workspaces.id, { onDelete: "set null" }),
  /** 头像单字缩写（为空时前端/服务端取 name 首字） */
  ch: text("ch"),
  /** 领域方向 / 账号简介 */
  description: text("description"),
  /** 可选工作区强调色（预设 id 或 hex；为空时按 platform 走默认平台色） */
  color: text("color"),
  avatarAssetId: text("avatar_asset_id"),
  /** 生图风格参考图（assets.id 的 JSON 数组），按账号配置，例如 EP06 最终成图 */
  styleRefAssetIds: text("style_ref_asset_ids").notNull().default("[]"),
  /** 绑定的平台主页 URL（「我的作品」账号绑定属性） */
  homepageUrl: text("homepage_url"),
  /** 平台侧用户 ID（小红书 user_id / 抖音 sec_uid / B站 mid） */
  platformUserId: text("platform_user_id"),
  /** 主页头像 URL */
  avatarUrl: text("avatar_url"),
  /** 粉丝数（保留平台原始格式，如「1.2万」） */
  followerCount: text("follower_count"),
  /** 获赞数 */
  likeCount: text("like_count"),
  /** 作品数 */
  workCount: text("work_count"),
  /** 最近一次同步时间 */
  lastSyncedAt: text("last_synced_at"),
  /** ok | degraded | failed | pending */
  syncStatus: text("sync_status"),
  /** 降级/失败说明 */
  syncWarning: text("sync_warning"),
  ...timestamps,
});

/**
 * 公众号开发者凭据（每个 wechat_mp 账号一套）。
 * AppSecret 以 AES-256-GCM 密文存储，接口永不回显明文。
 */
export const accountWechatConfigs = sqliteTable("account_wechat_configs", {
  accountId: text("account_id")
    .primaryKey()
    .references(() => accounts.id, { onDelete: "cascade" }),
  appId: text("app_id").notNull(),
  /** 密文格式：v1:<iv>:<tag>:<cipher>（base64） */
  appSecretEnc: text("app_secret_enc").notNull(),
  /** unconfigured | ok | error */
  status: text("status").notNull().default("unconfigured"),
  statusMessage: text("status_message"),
  /** 连接测试时拿到的公众号名称（需要认证接口才返回，可能为空） */
  verifiedName: text("verified_name"),
  /** 最近一次因白名单失败记录到的出口 IP，界面直接展示给用户去配置 */
  lastEgressIp: text("last_egress_ip"),
  connectedAt: text("connected_at"),
  checkedAt: text("checked_at"),
  ...timestamps,
});

/**
 * 顶部工作区页签（仿 NewMax Agent 顶栏页签，支持固定、排序、记忆路径与未来非账号工作区扩展）。
 */
export const workspaceTabs = sqliteTable("workspace_tabs", {
  id: text("id").primaryKey(),
  /** account = 绑定账号的工作区；custom = 未来可扩展的非账号维度工作区 */
  kind: text("kind").notNull().default("account"),
  accountId: text("account_id").references(() => accounts.id),
  label: text("label").notNull(),
  /** custom 工作区的固定入口路由；account 型可空 */
  route: text("route"),
  /** 记忆该页签上次停留的路径 */
  lastPath: text("last_path").notNull().default("/today"),
  pinned: integer("pinned", { mode: "boolean" }).notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
  /** active | archived（账号停用时对应页签同步归档，重新启用时恢复） */
  status: text("status").notNull().default("active"),
  ...timestamps,
});

/**
 * 模型网关：一个 OpenAI 兼容端点（仿 NewMax 模型设置里的「模型网关」层）。
 * apiKey 存在本机数据库，不随 API 返回（接口只回 hasApiKey）。
 */
export const modelGateways = sqliteTable("model_gateways", {
  id: text("id").primaryKey(),
  /** 供应商 / 网关名称，例如「magpie」「本地网关」 */
  name: text("name").notNull(),
  baseUrl: text("base_url").notNull(),
  /** AES-256-GCM 密文；空串表示用环境变量兜底，读取时兼容历史明文 */
  apiKey: text("api_key").notNull().default(""),
  /** openai | anthropic */
  protocol: text("protocol").notNull().default("openai"),
  /** chat_completions | responses（仅 openai 协议有意义） */
  requestProtocol: text("request_protocol").notNull().default("chat_completions"),
  note: text("note"),
  ...timestamps,
});

/**
 * 网关下的一个模型。category 决定它属于哪个大类（text/image/video/speech/transcription）。
 */
export const catalogModels = sqliteTable("catalog_models", {
  /** `<gatewayId>:<modelId>`，全局唯一 */
  key: text("key").primaryKey(),
  gatewayId: text("gateway_id")
    .notNull()
    .references(() => modelGateways.id),
  modelId: text("model_id").notNull(),
  /** 从模型 ID 前缀解析出的供应商标签（magpie / antigravity / cursor …） */
  provider: text("provider").notNull(),
  displayName: text("display_name"),
  category: text("category").notNull(), // text | image | video | speech | transcription
  /** 输出模态（text/image/video/audio），JSON 数组 */
  modalities: text("modalities").notNull().default("[]"),
  /** 支持的思考档位，JSON 数组 */
  reasoningLevels: text("reasoning_levels").notNull().default("[]"),
  supportsImageInput: integer("supports_image_input", { mode: "boolean" })
    .notNull()
    .default(false),
  supportsTools: integer("supports_tools", { mode: "boolean" }).notNull().default(false),
  /** 是否由网关 /models 自动发现（false = 手工填的） */
  discovered: integer("discovered", { mode: "boolean" }).notNull().default(true),
  ...timestamps,
});

/**
 * 每个大类的默认来源与默认模型。
 * 用「类别」做主键而不是独立 id，方便一次读写整张默认表。
 */
export const modelCategoryDefaults = sqliteTable("model_category_defaults", {
  category: text("category").primaryKey(), // text | image | video | speech | transcription
  gatewayId: text("gateway_id").references(() => modelGateways.id),
  /** 默认模型 key（`<gatewayId>:<modelId>`） */
  modelKey: text("model_key"),
  ...timestamps,
});

export const specs = sqliteTable("specs", {
  id: text("id").primaryKey(),
  /** 配置归属工作空间（L1.3）：同空间内全部平台账号共享 */
  workspaceId: text("workspace_id")
    .notNull()
    .default("ws_default")
    .references(() => workspaces.id),
  /** 历史来源账号（可空，仅用于溯源，不再作为归属主键） */
  accountId: text("account_id").references(() => accounts.id),
  /** 兼容旧字段；空间级配置统一为 workspace */
  scope: text("scope").notNull().default("workspace"),
  kind: text("kind").notNull(), // profile | positioning | radar_score | radar_enrich | copywriting | design | ops | research | terminology | calendar
  /** 显示名称（可空，未填时按 kind 映射默认中文标题） */
  title: text("title"),
  /** 配置所属标签组：profile（画像）| spec（规范）；为空时按 kind 推断 */
  specGroup: text("spec_group"),
  version: integer("version").notNull(),
  body: text("body").notNull(),
  active: integer("active", { mode: "boolean" }).notNull().default(false),
  /** 是否为被新版覆盖的历史归档版本（主列表默认折叠） */
  archived: integer("archived", { mode: "boolean" }).notNull().default(false),
  /** 列表展示与下游注入顺序（越小越靠前） */
  sortOrder: integer("sort_order").notNull().default(0),
  ...timestamps,
});

export const series = sqliteTable("series", {
  id: text("id").primaryKey(),
  /** 期号序列归属工作空间：一个空间一个序列（L1 主期次） */
  workspaceId: text("workspace_id")
    .notNull()
    .default("ws_default")
    .references(() => workspaces.id),
  /** 历史来源账号（可空） */
  accountId: text("account_id").references(() => accounts.id),
  name: text("name").notNull(),
  codePrefix: text("code_prefix").notNull(), // EP | P
  nextNo: integer("next_no").notNull().default(1),
  collectionName: text("collection_name"),
  ...timestamps,
});

export const skillAssets = sqliteTable("skill_assets", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  kind: text("kind").notNull(), // skill | prompt | template
  scopeStage: text("scope_stage").notNull().default("[]"), // json array
  body: text("body").notNull().default(""),
  version: text("version"),
  sourcePath: text("source_path"),
  sourceUrl: text("source_url"),
  license: text("license"),
  hasScripts: integer("has_scripts", { mode: "boolean" }).notNull().default(false),
  redistributable: integer("redistributable", { mode: "boolean" })
    .notNull()
    .default(true),
  ...timestamps,
});

export const inspirations = sqliteTable("inspirations", {
  id: text("id").primaryKey(),
  accountId: text("account_id").references(() => accounts.id),
  sourceType: text("source_type").notNull(), // link | text | image | radar
  url: text("url"),
  raw: text("raw").notNull().default(""),
  summary: text("summary"),
  tags: text("tags").notNull().default("[]"),
  status: text("status").notNull().default("inbox"),
  ...timestamps,
});

export const accountRelations = sqliteTable("account_relations", {
  id: text("id").primaryKey(),
  accountA: text("account_a")
    .notNull()
    .references(() => accounts.id),
  accountB: text("account_b")
    .notNull()
    .references(() => accounts.id),
  relation: text("relation").notNull(), // same | adjacent | separate
  score: integer("score").notNull().default(0),
  answers: text("answers").notNull().default("{}"),
  defaultStrategy: text("default_strategy").notNull().default("single"),
  crossCapPct: integer("cross_cap_pct").notNull().default(20),
  ...timestamps,
});

export const topics = sqliteTable("topics", {
  id: text("id").primaryKey(),
  accountId: text("account_id").references(() => accounts.id), // nullable = 未分配
  /** 归属工作空间：未分配账号的选题也要能按空间隔离，不能全局混用 */
  workspaceId: text("workspace_id").references(() => workspaces.id),
  title: text("title").notNull(),
  angle: text("angle"),
  score: text("score").notNull().default("{}"),
  status: text("status").notNull().default("inbox"),
  plannedDate: text("planned_date"),
  sourceInspirationIds: text("source_inspiration_ids").notNull().default("[]"),
  strategy: text("strategy"), // single | primary | dual | material
  fitScore: text("fit_score"),
  ...timestamps,
});

export const topicTargets = sqliteTable("topic_targets", {
  id: text("id").primaryKey(),
  topicId: text("topic_id")
    .notNull()
    .references(() => topics.id),
  accountId: text("account_id")
    .notNull()
    .references(() => accounts.id),
  role: text("role").notNull().default("primary"), // primary | secondary | peer
  angle: text("angle"),
  plannedDate: text("planned_date"),
  status: text("status").notNull().default("planned"),
  ...timestamps,
});



export const assets = sqliteTable(
  "assets",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").references(() => workspaces.id, { onDelete: "set null" }),
    projectId: text("project_id").references(() => contentProjects.id, { onDelete: "set null" }),
    workId: text("work_id").references(() => contentWorks.id, { onDelete: "set null" }),
    adaptationId: text("adaptation_id").references(() => platformAdaptations.id, { onDelete: "set null" }),
    accountId: text("account_id").references(() => accounts.id),
  kind: text("kind").notNull(), // image | font | ip_ref | video
  path: text("path").notNull(),
  /** 对应分镜页（如 "P1"），发布包按它排序 */
  page: text("page"),
  sha256: text("sha256"),
  width: integer("width"),
  height: integer("height"),
  provenance: text("provenance").notNull().default("{}"),
  aiGenerated: integer("ai_generated", { mode: "boolean" }).notNull().default(false),
  selected: integer("selected", { mode: "boolean" }).notNull().default(false),
  ...timestamps,
  },
  (t) => [
    index("assets_workspace_idx").on(t.workspaceId),
    index("assets_work_idx").on(t.workId),
    index("assets_adaptation_idx").on(t.adaptationId),
  ],
);

export const ipCharacters = sqliteTable("ip_characters", {
  id: text("id").primaryKey(),
  /** IP 形象归属工作空间（L1.3）：同空间图文、长文、视频共用同一角色库 */
  workspaceId: text("workspace_id")
    .notNull()
    .default("ws_default")
    .references(() => workspaces.id),
  /** 历史来源账号（可空） */
  accountId: text("account_id").references(() => accounts.id),
  name: text("name").notNull(),
  /** 角色标识（如 wife / husband / main） */
  roleTag: text("role_tag"),
  description: text("description"),
  refAssetIds: text("ref_asset_ids").notNull().default("[]"),
  styleNotes: text("style_notes"),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  /** 角色展示与生图参考图优先级排序（越小越靠前） */
  sortOrder: integer("sort_order").notNull().default(0),
  ...timestamps,
});

export const materials = sqliteTable("materials", {
  id: text("id").primaryKey(),
  topicId: text("topic_id").references(() => topics.id),
  /** 来自热点雷达时记下条目 id，便于回溯与更新（03 §10.3 直接立项带入素材） */
  radarItemId: text("radar_item_id"),
  url: text("url"),
  title: text("title"),
  excerpt: text("excerpt"),
  facts: text("facts").notNull().default("{}"),
  credibility: real("credibility"),
  fetchedAt: text("fetched_at"),
  ...timestamps,
});

export const agentRuns = sqliteTable(
  "agent_runs",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").references(() => workspaces.id, { onDelete: "set null" }),
    projectId: text("project_id").references(() => contentProjects.id, { onDelete: "set null" }),
    workId: text("work_id").references(() => contentWorks.id, { onDelete: "set null" }),
    pluginRunId: text("plugin_run_id").references(() => pluginRuns.id, { onDelete: "set null" }),
  stage: text("stage"),
  agent: text("agent").notNull().default("hello"),
  model: text("model"),
  messages: text("messages").notNull().default("[]"),
  status: text("status").notNull().default("running"),
  usage: text("usage").notNull().default("{}"),
  cost: real("cost").notNull().default(0),
  ...timestamps,
  },
  (t) => [index("agent_runs_workspace_idx").on(t.workspaceId)],
);

export const jobs = sqliteTable("jobs", {
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  payload: text("payload").notNull().default("{}"),
  status: text("status").notNull().default("queued"),
  progress: real("progress").notNull().default(0),
  error: text("error"),
  attempts: integer("attempts").notNull().default(0),
  /** 调度模式：once=只跑一次 / interval=按分钟间隔 / daily=每天某时刻 / weekly=每周几某时刻 */
  mode: text("mode").notNull().default("once"),
  intervalMinutes: integer("interval_minutes"),
  /** weekly 用：逗号分隔的星期（0=周日 … 6=周六） */
  weekdays: text("weekdays"),
  /** daily / weekly 用："09:00" */
  time: text("time"),
  /** 错过执行窗口时：skip=跳过，run_once=补跑一次 */
  missedRunPolicy: text("missed_run_policy").notNull().default("skip"),
  nextRunAt: text("next_run_at"),
  lastRunAt: text("last_run_at"),
  ...timestamps,
});

/**
 * 异步任务租约（I①）。
 * - task_key 唯一：同一任务只允许一个持有者；
 * - idempotency_key 唯一：同一业务幂等键只提交一次；
 * - lease_expires_at 过期后允许抢占，避免实例崩溃后任务永久卡死。
 */
export const taskLeases = sqliteTable(
  "task_leases",
  {
    id: text("id").primaryKey(),
    taskKey: text("task_key").notNull(),
    idempotencyKey: text("idempotency_key"),
    owner: text("owner").notNull(),
    leaseExpiresAt: text("lease_expires_at").notNull(),
    attempts: integer("attempts").notNull().default(0),
    nextPollAt: text("next_poll_at"),
    retryNotBeforeAt: text("retry_not_before_at"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("task_leases_task_key_idx").on(t.taskKey),
    uniqueIndex("task_leases_idempotency_key_idx").on(t.idempotencyKey),
  ],
);

export const settings = sqliteTable(
  "settings",
  {
    key: text("key").primaryKey(),
    value: text("value").notNull(),
    ...timestamps,
  },
  (t) => [uniqueIndex("settings_key_idx").on(t.key)],
);

export const chatSessions = sqliteTable("chat_sessions", {
  id: text("id").primaryKey(),
  accountKey: text("account_key").notNull().default("xhs"),
  contentCode: text("content_code"),
  title: text("title").notNull().default("Hello Agent"),
  messages: text("messages").notNull().default("[]"),
  status: text("status").notNull().default("active"),
  ...timestamps,
});

/**
 * 热点雷达（03 §10.2 / §10.3）。TS 版 Horizon 的落库结构。
 * - radar_sources：订阅源配置，一行一个源（微博/知乎/百度/抖音/RSS）
 * - radar_items：抓回来的条目，一条一行；同一事件跨源合并后仍是一行，
 *   其他来源记在 merged_sources 里
 * - radar_runs：每次抓取的诊断，给「采集状态四种」和首页「数据提醒」用
 */
export const radarSources = sqliteTable("radar_sources", {
  id: text("id").primaryKey(),
  /** weibo | zhihu | baidu | douyin | rss */
  kind: text("kind").notNull(),
  name: text("name").notNull(),
  /** RSS 用；其余为空 */
  url: text("url"),
  /** 限定哪个账号用这个源；空 = 两个账号都用（03 §10.3 每账号单独门槛） */
  accountId: text("account_id").references(() => accounts.id),
  /** 是否为系统内置源（内置源不可修改 link / rss link，不可删除，仅可启停/改名/调整上限与排序） */
  isBuiltin: integer("is_builtin", { mode: "boolean" }).notNull().default(false),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  /** 展示与抓取优先级排序（越小越靠前） */
  sortOrder: integer("sort_order").notNull().default(0),
  /** 每次抓多少条 */
  fetchLimit: integer("fetch_limit").notNull().default(20),
  /** 内容分类，写进条目的 category */
  category: text("category"),
  /** 最近一次抓取的诊断 */
  lastRunAt: text("last_run_at"),
  lastStatus: text("last_status").notNull().default("never"), // never | success | empty | failure
  lastError: text("last_error"),
  ...timestamps,
});

export const radarItems = sqliteTable(
  "radar_items",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    /** 主来源 kind */
    sourceKind: text("source_kind").notNull(),
    /** 主来源显示名，例如「微博热搜」 */
    sourceName: text("source_name").notNull(),
    title: text("title").notNull(),
    url: text("url"),
    excerpt: text("excerpt"),
    /** 主来源榜单排名，没有就是 null */
    rank: integer("rank"),
    /**
     * 排名变动（对标 newsnow 的 diff）：上一轮排名 - 本轮排名。
     * 正数 = 上升（从 8 名升到 3 名 → +5），负数 = 下降，0 或 null = 无变化/无排名。
     * 用于卡片上「↑5」浮标，一眼识别正在蹿升的新热点。
     */
    rankDiff: integer("rank_diff"),
    /** 热度原始值（微博热度、抖音 hot_value、知乎 531万热度 等），原样存字符串 */
    heat: text("heat"),
    category: text("category"),
    /**
     * 跨源合并：JSON 数组 [{kind,name,rank,url}]
     * 同一事件在多个平台出现时，rank 并列显示（03 §10.3「合并」）
     */
    mergedSources: text("merged_sources").notNull().default("[]"),
    /** 总分 0–10；null = 还没打分 */
    score: real("score"),
    /** 分项：{relevance,freshness,extendability}（03 §10.3「打分」） */
    scoreParts: text("score_parts").notNull().default("{}"),
    /** 打分理由 */
    scoreReason: text("score_reason"),
    /** 一句话摘要 */
    summary: text("summary"),
    /** 标签 JSON 数组 */
    tags: text("tags").notNull().default("[]"),
    /** Agent 切入角度（03 §10.3「Agent 切入角度」） */
    angles: text("angles").notNull().default("[]"),
    /** 补背景区块：{blockId: markdown}（第二轮接） */
    enrichment: text("enrichment").notNull().default("{}"),
    /** 风险徽标：none | mid | high（不计入总分） */
    risk: text("risk").notNull().default("none"),
    /** 收藏标记：收藏的热点不会被「忽略」或清理掉，方便回头再看 */
    starred: integer("starred", { mode: "boolean" }).notNull().default(false),
    /** 采集时间，用于「新鲜度」和去重窗口 */
    fetchedAt: text("fetched_at").notNull(),
    /** 来源侧发布时间，热榜类通常等于抓取时间 */
    publishedAt: text("published_at"),
    /** new | sent | launched | ignored（03 §10.3 三个动作） */
    status: text("status").notNull().default("new"),
    /** 送进选题池后关联的 topics.id */
    topicId: text("topic_id").references(() => topics.id),
    /** 直接立项后关联的内容项目；P2 起新启动路径写入此字段 */
    projectId: text("project_id").references(() => contentProjects.id),
    /** 忽略的日期，用于「当天不再出现同一事件」 */
    ignoredOn: text("ignored_on"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("radar_items_account_url_idx").on(t.accountId, t.url),
    uniqueIndex("radar_items_account_title_idx").on(t.accountId, t.title),
  ],
);

export const radarRuns = sqliteTable("radar_runs", {
  id: text("id").primaryKey(),
  accountId: text("account_id").references(() => accounts.id),
  startedAt: text("started_at").notNull(),
  finishedAt: text("finished_at"),
  /** running | success | partial_failure | failure */
  status: text("status").notNull().default("running"),
  fetched: integer("fetched").notNull().default(0),
  /** URL 去重后剩下多少 */
  afterUrlDedup: integer("after_url_dedup").notNull().default(0),
  /** 同主题合并后剩下多少 */
  afterTopicDedup: integer("after_topic_dedup").notNull().default(0),
  scored: integer("scored").notNull().default(0),
  /** 过门槛多少（03 §10.3「过门槛 4 个」） */
  passed: integer("passed").notNull().default(0),
  /** 每个源的诊断 JSON：[{name,status,count,error}] */
  sourceReport: text("source_report").notNull().default("[]"),
  error: text("error"),
  ...timestamps,
});

/** Idempotency ledger for legacy imports: same path+sha256 → skip. */
export const importLedger = sqliteTable("import_ledger", {
  legacyPath: text("legacy_path").primaryKey(),
  sha256: text("sha256").notNull(),
  entityType: text("entity_type").notNull(),
  entityId: text("entity_id").notNull(),
  accountId: text("account_id"),
  importedAt: text("imported_at")
    .notNull()
    .default(sql`(datetime('now'))`),
});

/**
 * 流水线运行时不可变事件日志（状态机审计与回溯记录）。
 */
export const runtimeEvents = sqliteTable(
  "runtime_events",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: text("project_id").references(() => contentProjects.id, { onDelete: "cascade" }),
    workId: text("work_id").references(() => contentWorks.id, { onDelete: "cascade" }),
    publicationId: text("publication_id").references(() => workPublications.id, { onDelete: "cascade" }),
    pluginRunId: text("plugin_run_id").references(() => pluginRuns.id, { onDelete: "cascade" }),
  /** 触发主体类型：user | agent | system */
  actorType: text("actor_type").notNull().default("user"),
  /** 触发主体标识（如用户名、agentId 等） */
  actorId: text("actor_id"),
  /** 变迁前阶段与状态 */
  fromStage: text("from_stage"),
  fromStatus: text("from_status"),
  /** 变迁后阶段与状态 */
  toStage: text("to_stage").notNull(),
  toStatus: text("to_status").notNull(),
  /** 事件类型：create | advance | rollback | update | running | ready | publish */
  eventType: text("event_type").notNull(),
  /** 简明原因或动作描述 */
  reason: text("reason"),
  /** 上下文详细载荷 JSON */
  payload: text("payload").notNull().default("{}"),
  createdAt: text("created_at")
    .notNull()
    .default(sql`(datetime('now'))`),
  },
  (t) => [
    index("runtime_events_workspace_idx").on(t.workspaceId),
    index("runtime_events_publication_idx").on(t.publicationId),
    index("runtime_events_plugin_run_idx").on(t.pluginRunId),
  ],
);

/**
 * 账号粉丝日快照（M1：对标麦田 followers 表；backfill 不覆盖 live/manual）。
 */
export const accountFollowers = sqliteTable(
  "account_followers",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    platform: text("platform").notNull(),
    /** 北京时间日期 YYYY-MM-DD */
    day: text("day").notNull(),
    total: integer("total").notNull(),
    gain: integer("gain"),
    loss: integer("loss"),
    /** live | backfill | manual */
    source: text("source").notNull().default("manual"),
    collectedAt: text("collected_at").notNull(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("account_followers_account_platform_day_idx").on(
      t.accountId,
      t.platform,
      t.day,
    ),
  ],
);

/**
 * 账号按日商业转化快照表（M9：对标麦田 site_daily）。
 */
export const conversionDaily = sqliteTable(
  "conversion_daily",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    /** 北京时间 YYYY-MM-DD */
    day: text("day").notNull(),
    shopName: text("shop_name").notNull().default(""),
    visitors: integer("visitors").notNull().default(0),
    leads: integer("leads").notNull().default(0),
    orders: integer("orders").notNull().default(0),
    grossAmountCents: integer("gross_amount_cents").notNull().default(0),
    refundAmountCents: integer("refund_amount_cents").notNull().default(0),
    netAmountCents: integer("net_amount_cents").notNull().default(0),
    /** manual | csv | xiaoe */
    source: text("source").notNull().default("manual"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("conversion_daily_account_day_idx").on(t.accountId, t.day),
  ],
);

/**
 * 对标博主表（M10：Chrome 插件与参考库）。
 */
export const referenceBloggers = sqliteTable(
  "reference_bloggers",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    /** xhs | zhihu | wechat_mp | douyin | web */
    platform: text("platform").notNull(),
    /** 平台侧用户唯一 ID（如小红书 userId） */
    externalUserId: text("external_user_id").notNull(),
    /** 展示昵称 */
    nickname: text("nickname").notNull(),
    /** 平台账号标识（如小红书号 redId / 微信号） */
    handle: text("handle"),
    avatarUrl: text("avatar_url"),
    /** 本地缓存头像相对路径（防外链失效） */
    localAvatarPath: text("local_avatar_path"),
    bio: text("bio"),
    homepageUrl: text("homepage_url").notNull(),
    followersCount: integer("followers_count"),
    likesCount: integer("likes_count"),
    notesCount: integer("notes_count"),
    /** 用户自定义分组或标签 JSON 数组 */
    tags: text("tags").notNull().default("[]"),
    note: text("note"),
    lastCollectedAt: text("last_collected_at"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("reference_bloggers_account_platform_user_idx").on(
      t.accountId,
      t.platform,
      t.externalUserId,
    ),
  ],
);

/**
 * 参考库条目表（M10：小红书笔记、知乎回答/专栏、公众号文章、通用网页剪藏）。
 */
export const referenceItems = sqliteTable(
  "reference_items",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    bloggerId: text("blogger_id").references(() => referenceBloggers.id, {
      onDelete: "set null",
    }),
    /** xhs_note | zhihu_answer | zhihu_article | wechat_article | web_article | selection */
    kind: text("kind").notNull(),
    /** xhs | zhihu | wechat_mp | web */
    platform: text("platform").notNull(),
    /** 平台侧作品 ID（如小红书 noteId、知乎 answerId） */
    externalId: text("external_id"),
    /** 原始链接（小红书必带 xsec_token 查询串） */
    sourceUrl: text("source_url").notNull(),
    /** 归一化去重键：优先 `<platform>:<externalId>`，否则为归一化 URL */
    dedupKey: text("dedup_key").notNull(),
    title: text("title").notNull(),
    authorName: text("author_name"),
    authorHandle: text("author_handle"),
    authorAvatarUrl: text("author_avatar_url"),
    authorHomepageUrl: text("author_homepage_url"),
    /** 摘要（前 200 字，供卡片列表高频渲染） */
    excerpt: text("excerpt"),
    /** 完整清洁正文（Markdown 格式） */
    contentMd: text("content_md").notNull().default(""),
    /** 封面图远程 URL */
    coverUrl: text("cover_url"),
    /** 封面图本地持久化路径 */
    localCoverPath: text("local_cover_path"),
    /** 媒体图集/视频列表 JSON：[{url, localPath, width, height, type}] */
    mediaJson: text("media_json").notNull().default("[]"),
    /** 互动数据快照：{views, likes, favorites, comments, shares} */
    statsJson: text("stats_json").notNull().default("{}"),
    /** 采集到的高赞评论列表 JSON：[{id, author, content, likes, subComments}] */
    commentsJson: text("comments_json").notNull().default("[]"),
    /** 原帖自带标签 + 用户自定义标签 JSON 数组 */
    tags: text("tags").notNull().default("[]"),
    /** AI 拆解或用户批注 JSON：{userNotes, hook, structure, borrowAngle} */
    analysisJson: text("analysis_json").notNull().default("{}"),
    starred: integer("starred", { mode: "boolean" }).notNull().default(false),
    publishedAt: text("published_at"),
    capturedAt: text("captured_at").notNull(),
    launchedTopicId: text("launched_topic_id").references(() => topics.id, {
      onDelete: "set null",
    }),
    /** P2 起新启动路径关联的内容项目 */
    launchedProjectId: text("launched_project_id").references(() => contentProjects.id, {
      onDelete: "set null",
    }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("reference_items_account_dedup_idx").on(
      t.accountId,
      t.dedupKey,
    ),
  ],
);

/**
 * 小红书创作者后台「数据看板」快照表（M11：账号概览 / 内容分析 / 粉丝数据）。
 * 三个看板字段异构（诊断、总览、逐笔记表、画像、来源、活跃粉丝），
 * 统一按 (accountId, dashboardType, day) 存整页 JSON 快照，同一天重复采集即覆盖更新。
 */
export const dashboardSnapshots = sqliteTable(
  "dashboard_snapshots",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    /** xhs */
    platform: text("platform").notNull(),
    /** account | content | fans */
    dashboardType: text("dashboard_type").notNull(),
    /** 北京时间日期 YYYY-MM-DD */
    day: text("day").notNull(),
    /** 整页采集结果 JSON（字段随 dashboardType 而异） */
    payloadJson: text("payload_json").notNull(),
    collectedAt: text("collected_at").notNull(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("dashboard_snapshots_account_type_day_idx").on(
      t.accountId,
      t.dashboardType,
      t.day,
    ),
  ],
);

/**
 * 「我的作品」文件夹（平铺，首版不嵌套）。一个工作空间下的作品整理容器。
 */
export const workFolders = sqliteTable("work_folders", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  /** 首版恒为 null（平铺文件夹）；字段预留便于后续升级嵌套 */
  parentId: text("parent_id"),
  sortOrder: integer("sort_order").notNull().default(0),
  ...timestamps,
});

/**
 * 「我的作品」抓回的平台作品（稿件）。
 * accountId 为来源维度，folderId 为整理维度，两者正交。
 */
export const works = sqliteTable(
  "works",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id").references(() => workspaces.id, {
      onDelete: "set null",
    }),
    platform: text("platform").notNull(),
    /** 平台侧作品 ID（去重键） */
    platformWorkId: text("platform_work_id").notNull(),
    title: text("title"),
    coverUrl: text("cover_url"),
    workUrl: text("work_url"),
    publishedAt: text("published_at"),
    likeCount: text("like_count"),
    commentCount: text("comment_count"),
    collectCount: text("collect_count"),
    shareCount: text("share_count"),
    playCount: text("play_count"),
    /** 原始返回 JSON（后续补字段不必重抓） */
    rawJson: text("raw_json"),
    firstSeenAt: text("first_seen_at").notNull(),
    lastSyncedAt: text("last_synced_at").notNull(),
    /** 所属文件夹，null = 根目录 */
    folderId: text("folder_id").references(() => workFolders.id, {
      onDelete: "set null",
    }),
    /** 关联发布实例；删除发布时解除关联，保留平台作品 */
    linkedPublicationId: text("linked_publication_id").references(() => workPublications.id, { onDelete: "set null" }),
    /** 关联平台适配；与 publication 同时存在时必须属于同一作品 */
    linkedAdaptationId: text("linked_adaptation_id").references(() => platformAdaptations.id, { onDelete: "set null" }),
    /** manual | external_id；历史无关联时为空 */
    linkMethod: text("link_method"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("works_account_platform_work_idx").on(t.accountId, t.platformWorkId),
  ],
);

/** 作品媒体：一条作品可有多张图 / 视频（参考 Beav 的 AccountMedia） */
export const workMedia = sqliteTable(
  "work_media",
  {
    id: text("id").primaryKey(),
    workId: text("work_id")
      .notNull()
      .references(() => works.id, { onDelete: "cascade" }),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    platform: text("platform").notNull(),
    /** image | video | cover */
    kind: text("kind").notNull().default("image"),
    url: text("url").notNull(),
    localPath: text("local_path"),
    idx: integer("idx").notNull().default(0),
    ...timestamps,
  },
  (t) => [uniqueIndex("work_media_work_url_idx").on(t.workId, t.url)],
);

/** 作品评论：按需采集（当前 mp-tools 仅抖音提供评论接口） */
export const workComments = sqliteTable(
  "work_comments",
  {
    id: text("id").primaryKey(),
    workId: text("work_id")
      .notNull()
      .references(() => works.id, { onDelete: "cascade" }),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    platform: text("platform").notNull(),
    platformCommentId: text("platform_comment_id").notNull(),
    author: text("author"),
    text: text("text").notNull(),
    likeCount: integer("like_count").notNull().default(0),
    parentId: text("parent_id"),
    ...timestamps,
  },
  (t) => [uniqueIndex("work_comments_work_cid_idx").on(t.workId, t.platformCommentId)],
);

/* ------------------------------------------------------------------ *
 * 内容项目管理（docs/36 改版方案 S1）
 * 注意：表名刻意与「我的作品」的 works / work_media 区分——
 * 后者存放平台已发作品，这里是工作台自建的内容项目与作品。
 * ------------------------------------------------------------------ */

/** 内容项目：一个主题/创作意图，下挂多件独立作品；不持有全局 stage/platform。 */
export const contentProjects = sqliteTable("content_projects", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id")
    .notNull()
    .references(() => workspaces.id),
  title: text("title").notNull(),
  intent: text("intent").notNull().default(""),
  topicId: text("topic_id").references(() => topics.id),
  /** active | archived */
  status: text("status").notNull().default("active"),
  ...timestamps,
});

/**
 * 项目选材：对素材/参考/资产的多对多引用，只存引用与来源快照，不复制文件。
 * source_type: note（手写摘录）| reference（参考库条目）| asset（本地图片等资产）
 */
export const contentProjectMaterials = sqliteTable(
  "content_project_materials",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => contentProjects.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    sourceType: text("source_type").notNull(),
    sourceId: text("source_id"),
    title: text("title").notNull().default(""),
    excerpt: text("excerpt").notNull().default(""),
    sourceUrl: text("source_url"),
    /** JSON 来源快照（作者/抓取时间/文件摘要），只用于校验，不替代原文件 */
    provenance: text("provenance").notNull().default("{}"),
    /** 逻辑删除：旧冻结版本仍可读 */
    removedAt: text("removed_at"),
    ...timestamps,
  },
  (t) => [uniqueIndex("content_project_materials_uniq").on(t.projectId, t.sourceType, t.sourceId)],
);

/** 作品：form 为图文/长文/短文/视频/播客之一；草稿工作副本带乐观并发修订号。 */
export const contentWorks = sqliteTable("content_works", {
  id: text("id").primaryKey(),
  projectId: text("project_id")
    .notNull()
    .references(() => contentProjects.id, { onDelete: "cascade" }),
  workspaceId: text("workspace_id")
    .notNull()
    .references(() => workspaces.id),
  /** image_text | longform | shortform | video | podcast */
  form: text("form").notNull(),
  title: text("title").notNull().default(""),
  /** JSON：按形式的草稿正文（附录 C schemaVersion 固定） */
  draftBody: text("draft_body").notNull().default("{}"),
  draftRevision: integer("draft_revision").notNull().default(0),
  schemaVersion: integer("schema_version").notNull().default(1),
  /** 已定稿的最新版本号；0 表示尚未定稿 */
  latestRevisionNo: integer("latest_revision_no").notNull().default(0),
  /** draft | finalized */
  status: text("status").notNull().default("draft"),
  ...timestamps,
});

/** 冻结版本：定稿时写入，不可变；导出以它为来源。 */
export const contentWorkRevisions = sqliteTable(
  "content_work_revisions",
  {
    id: text("id").primaryKey(),
    workId: text("work_id")
      .notNull()
      .references(() => contentWorks.id, { onDelete: "cascade" }),
    revisionNo: integer("revision_no").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    schemaVersion: integer("schema_version").notNull().default(1),
    contentHash: text("content_hash").notNull(),
    /** JSON：本版本使用的选材引用 id 快照 */
    materialIds: text("material_ids").notNull().default("[]"),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (t) => [uniqueIndex("content_work_revisions_uniq").on(t.workId, t.revisionNo)],
);

/** 交付包登记：成功才可用；同一版本 + 用途复用已成功包，不重复构建。 */
export const contentWorkPackages = sqliteTable("content_work_packages", {
  id: text("id").primaryKey(),
  workId: text("work_id")
    .notNull()
    .references(() => contentWorks.id, { onDelete: "cascade" }),
  revisionId: text("revision_id")
    .notNull()
    .references(() => contentWorkRevisions.id, { onDelete: "cascade" }),
  /** general（通用作品包）| production（制作包） */
  purpose: text("purpose").notNull().default("general"),
  /** pending | success | failed */
  status: text("status").notNull().default("pending"),
  fileName: text("file_name").notNull(),
  filePath: text("file_path"),
  fileHash: text("file_hash"),
  manifest: text("manifest").notNull().default("{}"),
  createdAt: text("created_at")
    .notNull()
    .default(sql`(datetime('now'))`),
});

/* ------------------------------------------------------------------ *
 * 受控插件运行时（docs/36 S3）
 *
 * 插件只产出「候选」：宿主创建运行、复制本次授权资源到隔离目录、
 * 校验子进程输出，由作者采用后才写入作品草稿。运行与外部调用分开记账。
 * ------------------------------------------------------------------ */

/** 一次插件运行：绑定插件版本、本次授权材料与输入草稿修订。 */
export const pluginRuns = sqliteTable(
  "plugin_runs",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    projectId: text("project_id")
      .notNull()
      .references(() => contentProjects.id, { onDelete: "cascade" }),
    workId: text("work_id")
      .notNull()
      .references(() => contentWorks.id, { onDelete: "cascade" }),
    pluginId: text("plugin_id").notNull(),
    pluginVersion: text("plugin_version").notNull(),
    /** JSON：本次授权发送的资源引用，不含物理路径 */
    authorizedMaterials: text("authorized_materials").notNull().default("[]"),
    /** 启动时的草稿修订号，用于采用时检测作者是否已改稿 */
    inputRevision: integer("input_revision").notNull().default(0),
    /** queued | running | awaiting_confirm | partial | needs_review | succeeded | failed | cancelled */
    status: text("status").notNull().default("queued"),
    /** pending | confirmed：大纲确认节点 */
    outlineState: text("outline_state").notNull().default("pending"),
    /** JSON：插件返回的六页大纲 */
    outline: text("outline").notNull().default("{}"),
    /** 单次运行允许的计费单元上限（与费用授权一致） */
    costLimit: integer("cost_limit").notNull().default(6),
    error: text("error").notNull().default(""),
    startedAt: text("started_at"),
    finishedAt: text("finished_at"),
    ...timestamps,
  },
  (t) => [index("plugin_runs_work_idx").on(t.workId)],
);

/** 运行内的单元（如 page-3）与每次尝试；尝试不改写历史。 */
export const pluginUnits = sqliteTable(
  "plugin_units",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => pluginRuns.id, { onDelete: "cascade" }),
    unitId: text("unit_id").notNull(),
    attemptNo: integer("attempt_no").notNull().default(1),
    /** queued | running | succeeded | failed | needs_review | cancelled */
    status: text("status").notNull().default("queued"),
    providerTaskId: text("provider_task_id"),
    idempotencyKey: text("idempotency_key"),
    payloadDigest: text("payload_digest"),
    error: text("error").notNull().default(""),
    startedAt: text("started_at"),
    finishedAt: text("finished_at"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("plugin_units_attempt_uniq").on(t.runId, t.unitId, t.attemptNo),
    index("plugin_units_run_idx").on(t.runId),
  ],
);

/** 候选产物：只在隔离区，需作者采用后才成为草稿内容。 */
export const pluginCandidates = sqliteTable(
  "plugin_candidates",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => pluginRuns.id, { onDelete: "cascade" }),
    unitId: text("unit_id").notNull(),
    /** image | caption */
    kind: text("kind").notNull(),
    seq: integer("seq").notNull().default(0),
    /** 相对运行目录的路径，禁止绝对路径与 .. */
    relativePath: text("relative_path").notNull(),
    sha256: text("sha256").notNull(),
    bytes: integer("bytes").notNull().default(0),
    mime: text("mime").notNull().default(""),
    /** pending | adopted | rejected */
    status: text("status").notNull().default("pending"),
    adoptedRevisionId: text("adopted_revision_id"),
    adoptedAt: text("adopted_at"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("plugin_candidates_uniq").on(t.runId, t.unitId, t.kind, t.seq),
    index("plugin_candidates_run_idx").on(t.runId),
  ],
);

/* ------------------------------------------------------------------ *
 * 平台适配（docs/36 S4）
 *
 * 规则按「平台 × 投稿类型 × 账号条件」登记，必须带核验状态与来源；
 * 适配稿引用确定的母稿版本，只写目标副本，不改母稿。
 * ------------------------------------------------------------------ */

export const platformRules = sqliteTable(
  "platform_rules",
  {
    id: text("id").primaryKey(),
    /** xhs | wechat_mp | douyin | toutiao */
    platform: text("platform").notNull(),
    /** 投稿类型：图文笔记 / 图文 / 视频 / 音频 … */
    contentType: text("content_type").notNull(),
    /** 适用账号条件，未知写空串 */
    accountCondition: text("account_condition").notNull().default(""),
    /** JSON：所需产物（如 video_file） */
    requiredOutputs: text("required_outputs").notNull().default("[]"),
    /** JSON：必填字段 */
    requiredFields: text("required_fields").notNull().default("[]"),
    /** JSON：尺寸/字数等约束；未核实保持为空 */
    constraints: text("constraints").notNull().default("{}"),
    /** verified | unverified | unsupported */
    status: text("status").notNull().default("unverified"),
    /** 规则来源与核验日期；未核实写「待核验」 */
    source: text("source").notNull().default("待核验"),
    verifiedAt: text("verified_at"),
    version: text("version").notNull().default("v0"),
    ...timestamps,
  },
  (t) => [uniqueIndex("platform_rules_key").on(t.platform, t.contentType, t.version)],
);

export const platformAdaptations = sqliteTable(
  "platform_adaptations",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    workId: text("work_id")
      .notNull()
      .references(() => contentWorks.id, { onDelete: "cascade" }),
    /** 母稿版本：适配只引用，不修改 */
    revisionId: text("revision_id")
      .notNull()
      .references(() => contentWorkRevisions.id),
    ruleId: text("rule_id")
      .notNull()
      .references(() => platformRules.id),
    platform: text("platform").notNull(),
    contentType: text("content_type").notNull(),
    accountId: text("account_id"),
    title: text("title").notNull().default(""),
    summary: text("summary").notNull().default(""),
    body: text("body").notNull().default(""),
    /** JSON：标签等平台专属字段 */
    tags: text("tags").notNull().default("[]"),
    /** JSON：媒体引用（相对母稿版本的差异） */
    mediaRefs: text("media_refs").notNull().default("[]"),
    /** draft | confirmed */
    status: text("status").notNull().default("draft"),
    packageId: text("package_id"),
    packagePath: text("package_path"),
    ...timestamps,
  },
  (t) => [index("platform_adaptations_work_idx").on(t.workId)],
);






/* ------------------------------------------------------------------ *
 * P3b：发布实例、发布审计、指标事实、商业归因与旧模型桥接。
 * 设计见 docs/45；旧表在新读写切换和对账完成前保留。
 * ------------------------------------------------------------------ */

/** 发布实例：平台、账号、版本与外部结果的唯一事实源。 */
export const workPublications = sqliteTable(
  "work_publications",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    workId: text("work_id").notNull().references(() => contentWorks.id, { onDelete: "cascade" }),
    revisionId: text("revision_id").notNull().references(() => contentWorkRevisions.id),
    adaptationId: text("adaptation_id").references(() => platformAdaptations.id),
    packageId: text("package_id"),
    accountId: text("account_id").notNull().references(() => accounts.id),
    platform: text("platform").notNull(),
    contentType: text("content_type").notNull(),
    state: text("state").notNull().default("planned"),
    plannedAt: text("planned_at"),
    publishedAt: text("published_at"),
    publishedTitle: text("published_title"),
    url: text("url"),
    externalId: text("external_id"),
    platformMediaId: text("platform_media_id"),
    snapshotJson: text("snapshot_json").notNull().default("{}"),
    screenshotPath: text("screenshot_path"),
    detail: text("detail"),
    attemptCount: integer("attempt_count").notNull().default(0),
    idempotencyKey: text("idempotency_key").notNull(),
    legacyId: text("legacy_id"),
    legacySource: text("legacy_source"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("work_publications_workspace_idem_idx").on(t.workspaceId, t.idempotencyKey),
    uniqueIndex("work_publications_workspace_external_idx").on(t.workspaceId, t.externalId),
    index("work_publications_work_idx").on(t.workId),
    index("work_publications_account_platform_idx").on(t.accountId, t.platform),
  ],
);

/** 发布状态转换、重试与 force 放行的不可变审计。 */
export const workPublicationEvents = sqliteTable(
  "work_publication_events",
  {
    id: text("id").primaryKey(),
    publicationId: text("publication_id").notNull().references(() => workPublications.id, { onDelete: "cascade" }),
    fromState: text("from_state"),
    toState: text("to_state").notNull(),
    eventType: text("event_type").notNull(),
    detail: text("detail"),
    payloadJson: text("payload_json").notNull().default("{}"),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  },
  (t) => [index("work_publication_events_publication_idx").on(t.publicationId)],
);

/** 作品/发布实例的按日指标；无发布实例时 scope_key=work:<id>。 */
export const workMetricDaily = sqliteTable(
  "work_metric_daily",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    workId: text("work_id").notNull().references(() => contentWorks.id, { onDelete: "cascade" }),
    publicationId: text("publication_id").references(() => workPublications.id, { onDelete: "cascade" }),
    adaptationId: text("adaptation_id").references(() => platformAdaptations.id),
    accountId: text("account_id").references(() => accounts.id),
    platform: text("platform").notNull(),
    scopeKey: text("scope_key").notNull(),
    day: text("day").notNull(),
    views: integer("views"),
    likes: integer("likes"),
    comments: integer("comments"),
    favorites: integer("favorites"),
    shares: integer("shares"),
    extra: text("extra").notNull().default("{}"),
    source: text("source").notNull().default("manual"),
    collectedAt: text("collected_at").notNull(),
    legacyId: text("legacy_id"),
    legacySource: text("legacy_source"),
    ...timestamps,
  },
  (t) => [uniqueIndex("work_metric_daily_scope_platform_day_idx").on(t.scopeKey, t.platform, t.day)],
);

/** 作品/发布实例的分钟级累计指标采样。 */
export const workMetricSamples = sqliteTable(
  "work_metric_samples",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    workId: text("work_id").notNull().references(() => contentWorks.id, { onDelete: "cascade" }),
    publicationId: text("publication_id").references(() => workPublications.id, { onDelete: "cascade" }),
    adaptationId: text("adaptation_id").references(() => platformAdaptations.id),
    accountId: text("account_id").references(() => accounts.id),
    platform: text("platform").notNull(),
    scopeKey: text("scope_key").notNull(),
    ts: text("ts").notNull(),
    views: integer("views"),
    likes: integer("likes"),
    comments: integer("comments"),
    favorites: integer("favorites"),
    shares: integer("shares"),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  },
  (t) => [uniqueIndex("work_metric_samples_scope_platform_ts_idx").on(t.scopeKey, t.platform, t.ts)],
);

/** 作品累计商业归因；campaign_key 保留原值，已投放 UTM 永不改写。 */
export const workCampaigns = sqliteTable(
  "work_campaigns",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    workId: text("work_id").notNull().references(() => contentWorks.id, { onDelete: "cascade" }),
    accountId: text("account_id").notNull().references(() => accounts.id),
    platform: text("platform").notNull(),
    campaignKey: text("campaign_key").notNull(),
    targetUrl: text("target_url").notNull(),
    trackedUrl: text("tracked_url").notNull(),
    shopName: text("shop_name"),
    clicks: integer("clicks").notNull().default(0),
    leads: integer("leads").notNull().default(0),
    orders: integer("orders").notNull().default(0),
    grossAmountCents: integer("gross_amount_cents").notNull().default(0),
    refundAmountCents: integer("refund_amount_cents").notNull().default(0),
    netAmountCents: integer("net_amount_cents").notNull().default(0),
    source: text("source").notNull().default("manual"),
    legacyId: text("legacy_id"),
    legacySource: text("legacy_source"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("work_campaigns_key_idx").on(t.campaignKey),
    uniqueIndex("work_campaigns_work_idx").on(t.workId),
  ],
);

/** 旧 contents 与新项目/作品的显式桥接；无可靠证据时保持 unresolved。 */
export const legacyContentLinks = sqliteTable(
  "legacy_content_links",
  {
    id: text("id").primaryKey(),
    legacyContentId: text("legacy_content_id"),
    projectId: text("project_id").references(() => contentProjects.id),
    workId: text("work_id").references(() => contentWorks.id),
    matchMethod: text("match_method").notNull().default("unresolved"),
    evidence: text("evidence").notNull().default(""),
    migratedAt: text("migrated_at").notNull().default(sql`(datetime('now'))`),
  },
  (t) => [index("legacy_content_links_legacy_idx").on(t.legacyContentId)],
);
