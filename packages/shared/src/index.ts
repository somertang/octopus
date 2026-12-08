import { z } from "zod";

/**
 * 账号标识（slug 或 id）。
 * 历史内置账号为 "xhs" / "gzh"，新建工作区账号使用各自唯一 slug（如 "xhs_beauty"）。
 */
export const AccountKeySchema = z.string().trim().min(1);
export type AccountKey = string;

export const PlatformSchema = z.enum(["xhs", "wechat_mp", "undecided", "douyin", "bilibili", "toutiao"]);
export type Platform = z.infer<typeof PlatformSchema>;

/**
 * 内容期数展示（显示层独立于底层 code）。
 *
 * 取 code 末尾的数字段推导「第 N 期」：`EP37` → 第 37 期、`P09` → 第 9 期、`EPB01` → 第 1 期。
 * 数字段为 `00` 时返回「序章」（对应 gzh 的 P00「写在前面」）。
 * 无法解析时回退返回 code 本身——宁可显示原串也不要显示空白。
 */
export function episodeLabel(code: string): string {
  const m = code.match(/(\d+)$/);
  if (!m) return code;
  if (m[1] === "00") return "序章";
  return `第 ${Number(m[1])} 期`;
}

/**
 * 完整期号展示：主显「第 N 期」，附带括号「(code)」。
 * 例如：formatEpisodeWithCode("EP37") => "第 37 期 (EP37)"
 * 序章：formatEpisodeWithCode("P00") => "序章 (P00)"
 */
export function formatEpisodeWithCode(code: string): string {
  const label = episodeLabel(code);
  if (!label || label === code) return code;
  return `${label} (${code})`;
}

export const WORKSPACE_COLOR_PRESETS = [
  { id: "indigo", label: "靛蓝", light: "#4338ca", dark: "#818cf8" },
  { id: "amber", label: "琥珀橙", light: "#b45309", dark: "#fbbf24" },
  { id: "sky", label: "晴空蓝", light: "#0369a1", dark: "#38bdf8" },
  { id: "violet", label: "紫罗兰", light: "#7c3aed", dark: "#a78bfa" },
  { id: "teal", label: "青碧", light: "#0f766e", dark: "#2dd4bf" },
  { id: "rose", label: "珊瑚红", light: "#be123c", dark: "#fb7185" },
] as const;

export type WorkspaceColorPresetId = (typeof WORKSPACE_COLOR_PRESETS)[number]["id"];

export function resolveWorkspaceColor(
  color: string | null | undefined,
  platform: string,
): { id: string; light: string; dark: string } {
  // 平台默认强调色统一为 octopus 主题靛蓝，不再按小红书/公众号映射粉红或绿
  void platform;
  const fallbackId: WorkspaceColorPresetId = "indigo";
  const trimmed = color?.trim();
  if (trimmed) {
    const preset = WORKSPACE_COLOR_PRESETS.find((p) => p.id === trimmed);
    if (preset) return { id: preset.id, light: preset.light, dark: preset.dark };
    if (/^#[0-9a-fA-F]{3,8}$/.test(trimmed)) {
      return { id: trimmed, light: trimmed, dark: trimmed };
    }
  }
  const fallback = WORKSPACE_COLOR_PRESETS.find((p) => p.id === fallbackId)!;
  return { id: fallback.id, light: fallback.light, dark: fallback.dark };
}

export type AccountHealthStatus = "ok" | "error" | "unconfigured";

export type AccountDto = {
  id: string;
  slug: string;
  name: string;
  platform: Platform;
  platformLabel: string;
  status: "active" | "inactive";
  workspaceId: string | null;
  ch: string;
  description: string | null;
  color: string | null;
  codePrefix: string;
  nextNo: number;
  specsCount: number;
  contentsCount: number;
  /** 账号连接/数据同步健康度（ok=已连接/已同步，error=异常，unconfigured=未配置/未同步） */
  connectionStatus?: AccountHealthStatus;
  connectionLabel?: string;
  pendingCount?: number;
  followersCount?: number | null;
  /** 绑定的平台主页 URL（「我的作品」账号绑定属性） */
  homepageUrl?: string | null;
  platformUserId?: string | null;
  avatarUrl?: string | null;
  /** 主页粉丝数（保留平台原始格式，如「1.2万」） */
  followerCount?: string | null;
  likeCount?: string | null;
  workCount?: string | null;
  lastSyncedAt?: string | null;
  /** ok | degraded | failed | pending */
  syncStatus?: string | null;
  syncWarning?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type WorkspaceDto = {
  id: string;
  /** 空间级生图风格参考图（L1.3，由账号上移） */
  styleRefAssetIds: string[];
  slug: string;
  name: string;
  description: string | null;
  color: string | null;
  sortOrder: number;
  lastPath: string;
  accounts: AccountDto[];
  pendingCount: number;
  createdAt: string;
  updatedAt: string;
};

export const CreateWorkspaceInputSchema = z.object({
  name: z.string().trim().min(1, "空间名称不能为空").max(40),
  description: z.string().trim().max(200).nullable().optional(),
  color: z.string().trim().max(32).nullable().optional(),
});
export type CreateWorkspaceInput = z.infer<typeof CreateWorkspaceInputSchema>;

export const UpdateWorkspaceInputSchema = z.object({
  name: z.string().trim().min(1, "空间名称不能为空").max(40).optional(),
  description: z.string().trim().max(200).nullable().optional(),
  color: z.string().trim().max(32).nullable().optional(),
  lastPath: z.string().trim().min(1).optional(),
});
export type UpdateWorkspaceInput = z.infer<typeof UpdateWorkspaceInputSchema>;

export const CreateAccountInputSchema = z.object({
  name: z.string().trim().min(1, "账号名称不能为空").max(40),
  platform: PlatformSchema,
  workspaceId: z.string().trim().min(1).nullable().optional(),
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9_-]{1,31}$/, "slug 仅支持小写字母、数字、下划线和短横线（2-32位）")
    .optional(),
  ch: z.string().trim().min(1).max(2).optional(),
  description: z.string().trim().max(200).nullable().optional(),
  color: z.string().trim().max(32).nullable().optional(),
  codePrefix: z
    .string()
    .trim()
    .regex(/^[A-Za-z][A-Za-z0-9]{0,7}$/, "期号前缀需以字母开头，1-8位字母或数字")
    .optional(),
  copySpecsFromAccountId: z.string().trim().min(1).nullable().optional(),
});
export type CreateAccountInput = z.infer<typeof CreateAccountInputSchema>;

export const UpdateAccountInputSchema = z.object({
  name: z.string().trim().min(1, "账号名称不能为空").max(40).optional(),
  /** 允许把「待定」改成具体平台，或反过来；只影响后续默认流程与文案 */
  platform: PlatformSchema.optional(),
  workspaceId: z.string().trim().min(1).nullable().optional(),
  ch: z.string().trim().min(1).max(2).nullable().optional(),
  description: z.string().trim().max(200).nullable().optional(),
  color: z.string().trim().max(32).nullable().optional(),
  codePrefix: z
    .string()
    .trim()
    .regex(/^[A-Za-z][A-Za-z0-9]{0,7}$/, "期号前缀需以字母开头，1-8位字母或数字")
    .optional(),
});
export type UpdateAccountInput = z.infer<typeof UpdateAccountInputSchema>;

export type WorkspaceTabDto = {
  id: string;
  kind: "account" | "custom";
  accountId: string | null;
  accountSlug: string | null;
  platform: Platform | null;
  platformLabel: string | null;
  label: string;
  ch: string;
  color: string | null;
  description: string | null;
  route: string | null;
  lastPath: string;
  pinned: boolean;
  sortOrder: number;
  status: "active" | "archived";
};

export const CreateWorkspaceTabInputSchema = z.object({
  kind: z.enum(["account", "custom"]).default("custom"),
  accountId: z.string().trim().min(1).nullable().optional(),
  label: z.string().trim().min(1).max(40),
  route: z.string().trim().min(1).nullable().optional(),
  lastPath: z.string().trim().min(1).optional(),
  pinned: z.boolean().optional(),
});

export const UpdateWorkspaceTabInputSchema = z.object({
  label: z.string().trim().min(1).max(40).optional(),
  pinned: z.boolean().optional(),
  lastPath: z.string().trim().min(1).optional(),
  route: z.string().trim().min(1).nullable().optional(),
});

export const TaskKindSchema = z.enum([
  "writing",
  "vision",
  "image",
  "qc",
]);
export type TaskKind = z.infer<typeof TaskKindSchema>;

export const ModelRouteSchema = z.object({
  primary: z.string().min(1),
  fallback: z.string().min(1).optional(),
  timeoutMs: z.number().int().positive().default(60_000),
});
export type ModelRoute = z.infer<typeof ModelRouteSchema>;

export const ModelRoutesSchema = z.object({
  writing: ModelRouteSchema,
  vision: ModelRouteSchema,
  image: ModelRouteSchema,
  qc: ModelRouteSchema,
});
export type ModelRoutes = z.infer<typeof ModelRoutesSchema>;

/**
 * 模型单价（美元）。文字按每百万 token，生图按每张。
 * 表里没有的模型，费用记为「未知」，不当作 0。
 */
export const ModelPriceSchema = z.object({
  inputPerMTok: z.number().nonnegative().optional(),
  outputPerMTok: z.number().nonnegative().optional(),
  perImage: z.number().nonnegative().optional(),
});
export type ModelPrice = z.infer<typeof ModelPriceSchema>;
export const ModelPricesSchema = z.record(z.string(), ModelPriceSchema);
export type ModelPrices = z.infer<typeof ModelPricesSchema>;

export const GatewaySettingsSchema = z.object({
  baseUrl: z.string().url(),
  /** Never returned from API; only presence flag. */
  hasApiKey: z.boolean(),
  costApprovalThresholdUsd: z.number().nonnegative().default(1),
  routes: ModelRoutesSchema,
  modelPrices: ModelPricesSchema.default({}),
});
export type GatewaySettings = z.infer<typeof GatewaySettingsSchema>;

export const AppSettingsSchema = z.object({
  lastAccount: AccountKeySchema.default("xhs"),
  gateway: GatewaySettingsSchema,
});
export type AppSettings = z.infer<typeof AppSettingsSchema>;

export const DEFAULT_MODEL_ROUTES: ModelRoutes = {
  writing: {
    primary: "workbuddy/deepseek-v4.1-flash",
    fallback: "cursor/claude-sonnet-4-5@200k",
    timeoutMs: 60_000,
  },
  vision: {
    primary: "cursor/gemini-3.5-flash",
    fallback: "workbuddy/deepseek-v4.1-flash",
    timeoutMs: 90_000,
  },
  image: {
    primary: "ai-studio/gemini-nano-banana-2.1",
    fallback: "minimax-code-global/MiniMax-Image",
    timeoutMs: 120_000,
  },
  qc: {
    primary: "workbuddy/deepseek-v4.1-flash",
    fallback: "cursor/gpt-5.2",
    timeoutMs: 60_000,
  },
};

/**
 * 默认只填文档里核实过的价格：Nano Banana 2.1 的 2K 图每张 0.0504 美元（01 §4.5）。
 * 文字模型的单价请在设置里自己填；没填的显示「未知」。
 */
export const DEFAULT_MODEL_PRICES: ModelPrices = {
  "ai-studio/gemini-nano-banana-2.1": { perImage: 0.0504 },
};

export const ChatMessageSchema = z.object({
  id: z.string(),
  role: z.enum(["user", "assistant", "system", "tool"]),
  content: z.string(),
  createdAt: z.string().optional(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const TestConnectionResultSchema = z.object({
  ok: z.boolean(),
  latencyMs: z.number(),
  model: z.string().optional(),
  message: z.string(),
  /** 失败阶段：配置解析、上游响应、响应解析或超时。 */
  stage: z.enum(["configuration", "upstream", "response", "timeout"]).optional(),
  /** 上游 HTTP 状态；连接失败时为 0。 */
  upstreamStatus: z.number().optional(),
  /** 上游请求标识，用于关联 Magpie / 供应商日志。 */
  providerRid: z.string().optional(),
  retryCount: z.number().optional(),
});
export type TestConnectionResult = z.infer<typeof TestConnectionResultSchema>;

export const ACCOUNTS = {
  xhs: {
    key: "xhs" as const,
    name: "省钱先避坑",
    platform: "小红书",
    ch: "省",
    id: "acct_xhs",
  },
  gzh: {
    key: "gzh" as const,
    name: "人间晚记",
    platform: "公众号",
    ch: "晚",
    id: "acct_gzh",
  },
} as const;

export const ACCOUNT_IDS = {
  xhs: ACCOUNTS.xhs.id,
  gzh: ACCOUNTS.gzh.id,
} as const;

/** accounts.id → 内置 AccountKey；未知账号返回 null（不默认成小红书）。 */
export function accountKeyFromId(accountId: string | null | undefined): AccountKey | null {
  if (!accountId) return null;
  for (const key of Object.keys(ACCOUNT_IDS) as Array<keyof typeof ACCOUNT_IDS>) {
    if (ACCOUNT_IDS[key] === accountId) return key;
  }
  return null;
}

export const SERIES_IDS = {
  xhs: "series_xhs_ep",
  gzh: "series_gzh_p",
} as const;

/** XHS production stages (M2). */
export const XhsStageSchema = z.enum([
  "brief",
  "research",
  "storyboard",
  "draft",
  "images",
  "layout",
  "qc",
  "publish",
]);
export type XhsStage = z.infer<typeof XhsStageSchema>;

export const XHS_STAGES: XhsStage[] = [
  "brief",
  "research",
  "storyboard",
  "draft",
  "images",
  "layout",
  "qc",
  "publish",
];

/** Stages that require human ★ confirmation before advance. */
export const XHS_GATE_STAGES: XhsStage[] = [
  "brief",
  "storyboard",
  "draft",
  "images",
];

export const XHS_STAGE_LABELS: Record<XhsStage, string> = {
  brief: "立项",
  research: "素材",
  storyboard: "分镜",
  draft: "成稿",
  images: "出图",
  layout: "排版",
  qc: "质检",
  publish: "发布包",
};

/**
 * 平台规格（Platform Spec）：把「平台」当可插拔适配器，新增平台 = 注册一份 spec。
 *
 * 收拢原先散落的平台差异（字数、阶段、标签、内容形态、图片比例、编辑器入口、
 * 采集器、发布方式、看板），让 getPlatformSpec(platform) 成为唯一入口。
 * 预留字段（collector/publisher/dashboards）当前仅登记现有平台的能力标识，
 * 未来接入新平台时补上对应适配器即可。
 */

/**
 * 平台后台看板规格：一个平台可注册多张看板，每张对应 dashboard_snapshots 的一条 dashboard_type。
 * 新增平台看板 = 在 PLATFORM_SPECS 加一条 + 写一个渲染模块，不改路由、侧栏、数据库。
 */
export interface DashboardSpec {
  /** URL 段，同时对应 dashboard_snapshots.dashboard_type */
  key: string;
  /** 看板名（如「账号概览」） */
  label: string;
  /** 数据来源：cdp = 创作者后台登录态采集；public = 公开数据；manual = 手动录入 */
  source: "cdp" | "public" | "manual";
  /** 采集器标识，对应 server 侧 collector 注册表 */
  collector: string;
}

export interface PlatformSpec {
  id: Platform;
  /** 平台名 */
  label: string;
  /** 侧栏平台角标（单字） */
  tagLabel: string;
  /** 字数上限 */
  textLimits: { title: number; body: number };
  /** 内容形态 */
  contentForm: {
    /** 是否长文形态（公众号深度长文） */
    longForm: boolean;
    /** 立项篇幅文案（如「约 6 页高转化图文」） */
    lengthLabel: (pageCount?: number | null) => string;
  };
  /** 阶段列表（小红书 7 步无排版；公众号 8 步含排版） */
  stages: XhsStage[];
  /** 阶段标签的平台覆盖（默认用 XHS_STAGE_LABELS，如公众号 storyboard=提纲/分镜） */
  stageLabels: Partial<Record<XhsStage, string>>;
  /** 图片比例（页面图 / 封面图） */
  imageAspect: { page: string; cover: string };
  /** 独立编辑工具入口 */
  editorRoute: string;
  /** 采集器标识（预留，当前平台填现有能力） */
  collector: { kind: string };
  /** 发布方式标识（预留） */
  publisher: { kind: string };
  /** 平台后台看板（按平台注册，侧栏据此动态生成入口） */
  dashboards: DashboardSpec[];
}

const XHS_LENGTH_LABEL = (pageCount?: number | null) =>
  pageCount ? `约 ${pageCount} 页高转化图文` : "常规图文";

export const PLATFORM_SPECS: Record<Platform, PlatformSpec> = {
  xhs: {
    id: "xhs",
    label: "小红书",
    tagLabel: "红",
    textLimits: { title: 20, body: 1000 },
    contentForm: { longForm: false, lengthLabel: XHS_LENGTH_LABEL },
    stages: XHS_STAGES.filter((s) => s !== "layout"),
    stageLabels: {},
    imageAspect: { page: "3/4", cover: "3/4" },
    editorRoute: "/editor",
    collector: { kind: "xhs-front" },
    publisher: { kind: "export-package" },
    dashboards: [
      { key: "account", label: "账号概览", source: "cdp", collector: "xhs-creator" },
      { key: "content", label: "内容分析", source: "cdp", collector: "xhs-creator" },
      { key: "fans", label: "粉丝数据", source: "cdp", collector: "xhs-creator" },
    ],
  },
  wechat_mp: {
    id: "wechat_mp",
    label: "公众号",
    tagLabel: "公",
    textLimits: { title: 64, body: 20000 },
    contentForm: { longForm: true, lengthLabel: () => "公众号深度长文" },
    stages: XHS_STAGES,
    stageLabels: { storyboard: "提纲/分镜", images: "封面/配图", layout: "公众号排版" },
    imageAspect: { page: "3/4", cover: "2350/1000" },
    editorRoute: "/tools/mp-format",
    collector: { kind: "wechat-mp" },
    publisher: { kind: "wechat-draft" },
    dashboards: [
      { key: "overview", label: "昨日概况", source: "cdp", collector: "wechat-creator" },
      { key: "articles", label: "图文分析", source: "cdp", collector: "wechat-creator" },
      { key: "users", label: "用户分析", source: "cdp", collector: "wechat-creator" },
    ],
  },
  // 还没决定做哪个平台的新用户：先按图文（小红书）流程用起来，之后可在账号编辑里改成具体平台
  undecided: {
    id: "undecided",
    label: "待定",
    tagLabel: "待",
    textLimits: { title: 20, body: 1000 },
    contentForm: { longForm: false, lengthLabel: XHS_LENGTH_LABEL },
    stages: XHS_STAGES.filter((s) => s !== "layout"),
    stageLabels: {},
    imageAspect: { page: "3/4", cover: "3/4" },
    editorRoute: "/editor",
    collector: { kind: "none" },
    publisher: { kind: "none" },
    dashboards: [],
  },
  // 抖音：示例规格，验证「新增平台 = 注册 spec」的可插拔性。
  // 采集器 / 发布器尚未接入，仅登记平台规格（字数 / 形态 / 比例 / 阶段）。
  douyin: {
    id: "douyin",
    label: "抖音",
    tagLabel: "抖",
    textLimits: { title: 55, body: 5000 },
    contentForm: { longForm: false, lengthLabel: () => "竖版短视频脚本" },
    stages: XHS_STAGES.filter((s) => s !== "layout"),
    stageLabels: {},
    imageAspect: { page: "9/16", cover: "9/16" },
    editorRoute: "/editor",
    collector: { kind: "none" },
    publisher: { kind: "none" },
    dashboards: [
      { key: "works", label: "作品数据", source: "cdp", collector: "douyin-creator" },
      { key: "fans", label: "粉丝数据", source: "cdp", collector: "douyin-creator" },
    ],
  },
  // B站：「我的作品」采集展示平台，暂不接入创作流水线
  bilibili: {
    id: "bilibili",
    label: "B站",
    tagLabel: "B",
    textLimits: { title: 80, body: 20000 },
    contentForm: { longForm: false, lengthLabel: () => "B站视频" },
    stages: XHS_STAGES.filter((s) => s !== "layout"),
    stageLabels: {},
    imageAspect: { page: "16/9", cover: "16/9" },
    editorRoute: "/editor",
    collector: { kind: "mp-tools-bilibili" },
    publisher: { kind: "none" },
    dashboards: [],
  },
  // 今日头条：图文资讯创作者数据中心，看板走 CDP 登录 mp.toutiao.com 采集
  toutiao: {
    id: "toutiao",
    label: "今日头条",
    tagLabel: "头",
    textLimits: { title: 30, body: 10000 },
    contentForm: { longForm: false, lengthLabel: () => "头条图文 / 微头条" },
    stages: XHS_STAGES.filter((s) => s !== "layout"),
    stageLabels: {},
    imageAspect: { page: "3/4", cover: "3/4" },
    editorRoute: "/editor",
    collector: { kind: "none" },
    publisher: { kind: "none" },
    dashboards: [
      { key: "works", label: "作品分析", source: "cdp", collector: "toutiao-creator" },
      { key: "fans", label: "粉丝概览", source: "cdp", collector: "toutiao-creator" },
    ],
  },
};

/** 平台规格入口：未知 / 空 / 待定一律回退小红书（图文）口径。 */
export function getPlatformSpec(platform?: string | null): PlatformSpec {
  if (platform === "wechat_mp") return PLATFORM_SPECS.wechat_mp;
  if (platform === "douyin") return PLATFORM_SPECS.douyin;
  if (platform === "undecided") return PLATFORM_SPECS.undecided;
  if (platform === "bilibili") return PLATFORM_SPECS.bilibili;
  if (platform === "toutiao") return PLATFORM_SPECS.toutiao;
  return PLATFORM_SPECS.xhs;
}

/**
 * contents.status 的展示文案。
 *
 * 数据库里存的是英文枚举，界面直接渲染会露出 awaiting / stale 这类内部值。
 * 取值来自 packages/core 与历史导入器的写入点，新增状态时需同步维护。
 */
export const CONTENT_STATUS_LABELS: Record<string, string> = {
  draft: "草稿",
  awaiting: "待你确认",
  running: "生成中",
  ready: "待发布",
  published: "已发布",
  stale: "需重做",
};

/**
 * 运行时状态机事件对象 DTO
 */
export const RuntimeEventSchema = z.object({
  id: z.string(),
  contentId: z.string(),
  actorType: z.enum(["user", "agent", "system"]),
  actorId: z.string().nullable().optional(),
  fromStage: z.string().nullable().optional(),
  fromStatus: z.string().nullable().optional(),
  toStage: z.string(),
  toStatus: z.string(),
  eventType: z.enum([
    "create",
    "advance",
    "rollback",
    "status_change",
    "running",
    "ready",
    "publish",
  ]),
  reason: z.string().nullable().optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
  createdAt: z.string(),
});
export type RuntimeEventDto = z.infer<typeof RuntimeEventSchema>;

export const EVENT_TYPE_LABELS: Record<string, string> = {
  create: "新建期次",
  advance: "阶段推进",
  rollback: "阶段回退",
  status_change: "状态变更",
  running: "后台运行",
  ready: "准备发布",
  publish: "完成发布",
};

/**
 * 结构化创作参数（借鉴「宇宙第一工作台」小红书创作页的读者/目标/类型/风格）。
 *
 * 为什么放在 brief 里而不是新表：参数是「这一期怎么写」的约束，与立项同生共死；
 * 单独建表会让「这期到底按什么写的」出现两个真相。
 * 三项都是可选：老 brief 没有这些字段时行为完全不变。
 */
export const BRIEF_GOALS = {
  growth: "涨粉",
  interaction: "互动",
  conversion: "转化",
  retention: "留存",
} as const;
export type BriefGoal = keyof typeof BRIEF_GOALS;

export const BRIEF_CONTENT_TYPES = {
  howto: "干货教程",
  story: "故事叙事",
  review: "对比测评",
  opinion: "观点评论",
  roundup: "清单盘点",
} as const;
export type BriefContentType = keyof typeof BRIEF_CONTENT_TYPES;

export const BRIEF_VISUAL_STYLES = {
  illustration: "插画",
  photo: "实拍感",
  infographic: "信息图",
  collage: "拼贴",
} as const;
export type BriefVisualStyle = keyof typeof BRIEF_VISUAL_STYLES;

/**
 * 写作人格预设。
 *
 * 只借「人格」这个可切换、可解释的组织方式，行为描述按 octopus 自己的账号口径写：
 * 人格影响语气、句长与用词，不改变事实、观点和结构。自定义值也允许（存字符串）。
 */
export const BRIEF_PERSONAS = {
  natural: { label: "自然写作", hint: "像正常人说话，少套话，不用排比和总结腔" },
  lateNight: { label: "深夜好友", hint: "像深夜聊天，句子短、语气近，允许停顿和口语" },
  warmEditor: { label: "温暖编辑", hint: "耐心、克制、有分寸，不煽情也不说教" },
  industryObserver: { label: "行业观察者", hint: "先给事实和结构，再下判断，少用形容词" },
  sharpReporter: { label: "锐评记者", hint: "判断明确，短句推进，敢下结论但给依据" },
  calmResearcher: { label: "冷静研究员", hint: "口径严谨，先限定范围，再给结论" },
  joker: { label: "段子手", hint: "有梗但服务信息，不喧宾夺主" },
  techNerd: { label: "技术码农", hint: "讲机制、讲参数、讲成本，少抒情" },
} as const;
export type BriefPersona = keyof typeof BRIEF_PERSONAS;

export const BriefSchema = z.object({
  title: z.string().min(1),
  angle: z.string().min(1),
  audience: z.string().optional(),
  promise: z.string().optional(),
  pageCount: z.number().int().min(4).max(12).default(6),
  notes: z.string().optional(),
  /** 内容目标：只影响文案口径与结尾动作，不改变阶段流程 */
  goal: z.enum(["growth", "interaction", "conversion", "retention"]).optional(),
  /** 内容类型：决定结构骨架（干货/故事/测评/观点/清单） */
  contentType: z.enum(["howto", "story", "review", "opinion", "roundup"]).optional(),
  /** 视觉风格：只影响分镜描述与生图提示词的画面倾向 */
  visualStyle: z.enum(["illustration", "photo", "infographic", "collage"]).optional(),
  /** 写作人格：预设 id（也允许自定义名称）；只影响语气与用词，不改事实 */
  persona: z.string().max(40).optional(),
  /** 自定义人格的一句话风格；预设人格用内置 hint，不填这里 */
  personaStyle: z.string().max(200).optional(),
  /** 参考文章链接：只作方向参考，不抓取正文 */
  referenceLinks: z.array(z.string().max(500)).max(8).optional(),
});
export type Brief = z.infer<typeof BriefSchema>;

export const FactItemSchema = z.object({
  claim: z.string().min(1),
  source: z.string().optional(),
  credibility: z.number().min(0).max(1).optional(),
});
export const FactPackSchema = z.object({
  topic: z.string().min(1),
  facts: z.array(FactItemSchema).min(1),
  openQuestions: z.array(z.string()).default([]),
});
export type FactPack = z.infer<typeof FactPackSchema>;

export const StoryboardPageSchema = z.object({
  page: z.string(),
  title: z.string(),
  onImageText: z.string(),
  /**
   * 本页出场的 IP 角色。不填视为「无人物的纯信息页」，生图时会跳过角色锚点提示。
   * 取值对应 design 规范 characters_spec 里的 wife / husband。
   */
  characters: z.array(z.enum(["wife", "husband", "none"])).default([]).optional(),
  /** 可画的场景描述（人物在做什么、站在哪），与 action 的语义动作分开。 */
  scene: z.string().optional(),
  /** 语义动作（给读者看的环节目的），不直接进生图提示词。 */
  action: z.string().optional(),
  /** 画面构图，只描述人物与场景的位置关系，不得写「大字标题」这类版式指令。 */
  composition: z.string().optional(),
});
export const StoryboardSchema = z.object({
  pages: z.array(StoryboardPageSchema).min(1),
  notes: z.string().optional(),
});
export type Storyboard = z.infer<typeof StoryboardSchema>;

export const DraftSchema = z.object({
  noteTitle: z.string().min(1),
  caption: z.string().min(1),
  tags: z.array(z.string()).default([]),
  pageTexts: z.array(z.string()).optional(),
});
export type Draft = z.infer<typeof DraftSchema>;

/**
 * 成稿「提交」严格版：供 Agent 的 propose_draft 使用，强制至少 2 个非空话题标签，
 * 避免成稿阶段产出标签为空的稿子（P6 堵点）。
 * 注意：读取历史成稿仍用宽松的 DraftSchema，避免旧数据解析失败。
 */
export const DraftSubmitSchema = DraftSchema.extend({
  tags: z.array(z.string().min(1)).min(2),
});
export type DraftSubmit = z.infer<typeof DraftSubmitSchema>;

/* 小红书编辑器：共享引擎 + 敏感词库 + 内容库 */
export * from "./xhs-editor.js";
export * from "./xhs-sensitive-words.js";
export * from "./xhs-content.js";

/* 模型目录：分类 → 网关 → 模型 的二维配置结构 */
export * from "./model-catalog.js";

/* 账号配置项：画像 / 规范 / IP 角色 */
export * from "./account-configs.js";

/* 技能运行时契约：结构化 frontmatter + 会话激活态 */
export * from "./skill-runtime.js";
export * from "./pricing-benchmarks.js";

