import { z } from "zod";

/**
 * 账号配置项领域模型（画像 / 规范 / IP 角色）。
 *
 * 将「画像」「规范」「热点打分画像」统一映射到 specs 表，
 * 将「IP 角色」映射到 ip_characters 表，让账号管理页的配置变更即时落库并作用于下游流水线。
 */

export const SpecGroupSchema = z.enum(["profile", "radar", "spec", "reference"]);
export type SpecGroup = z.infer<typeof SpecGroupSchema>;

export const SpecScopeSchema = z.enum(["account", "workspace"]);
export type SpecScope = z.infer<typeof SpecScopeSchema>;

export const SPEC_KIND_META: Record<
  string,
  { label: string; group: SpecGroup; defaultOrder: number; hint: string }
> = {
  creator_profile: {
    label: "空间创作档案",
    group: "profile",
    defaultOrder: 5,
    hint: "内容赛道、结构偏好、文案风格、运营策略与禁区边界（空间级共享）",
  },
  profile: {
    label: "账号定位画像",
    group: "profile",
    defaultOrder: 10,
    hint: "定义账号定位、受众画像、语言风格与安全红线",
  },
  positioning: {
    label: "内容定位规范",
    group: "profile",
    defaultOrder: 20,
    hint: "账号调性、核心人群与写作 DNA 框架",
  },
  radar_score: {
    label: "热点打分画像",
    group: "radar",
    defaultOrder: 30,
    hint: "热点广场 AI 评估的重点关注、剔除规则与分数段",
  },
  radar_enrich: {
    label: "热点补背景画像",
    group: "radar",
    defaultOrder: 40,
    hint: "过门槛热点的角色语气与拆解提示词",
  },
  copywriting: {
    label: "文案创作规范",
    group: "spec",
    defaultOrder: 10,
    hint: "标题、正文、叙事闭环与平台发布规范",
  },
  design: {
    label: "视觉设计规范",
    group: "spec",
    defaultOrder: 20,
    hint: "画布比例、色盘、轮廓线与 IP 视觉约束",
  },
  ops: {
    label: "运营与 SOP 规范",
    group: "spec",
    defaultOrder: 30,
    hint: "合集运营节奏、立项自检与工作流 SOP",
  },
  research: {
    label: "调研抓取规范",
    group: "spec",
    defaultOrder: 40,
    hint: "前期检索渠道、论据核验与事实包采集规范",
  },
  terminology: {
    label: "术语与禁用词表",
    group: "spec",
    defaultOrder: 50,
    hint: "行业术语口径与平台敏感禁用词约束",
  },
  calendar: {
    label: "排期与栏目规范",
    group: "spec",
    defaultOrder: 60,
    hint: "发布排期规则与固定栏目节奏",
  },
  reference: {
    label: "参考资料",
    group: "reference",
    defaultOrder: 70,
    hint: "对标账号语料、素材索引与清单，仅作查阅，不注入 Agent 上下文",
  },
};

const PROFILE_KINDS = new Set(["creator_profile", "profile", "positioning"]);
const RADAR_KINDS = new Set(["radar_score", "radar_enrich"]);

export function inferSpecGroup(kind: string, explicit?: string | null): SpecGroup {
  if (explicit === "profile" || explicit === "radar" || explicit === "spec" || explicit === "reference") return explicit;
  // 显式分组优先；其次是 kind 本身代表「参考资料」，再按雷达/画像白名单兜底
  if (kind === "reference") return "reference";
  if (RADAR_KINDS.has(kind)) return "radar";
  if (PROFILE_KINDS.has(kind)) return "profile";
  return "spec";
}

export function defaultSpecTitle(kind: string): string {
  return SPEC_KIND_META[kind]?.label ?? kind;
}

export const SPEC_KIND_LABELS: Record<string, string> = Object.fromEntries(
  Object.entries(SPEC_KIND_META).map(([k, v]) => [k, v.label]),
);

export type AccountSpecDto = {
  id: string;
  /** 历史来源账号（配置已归属工作空间，可空） */
  accountId: string | null;
  /** 配置归属的工作空间 */
  workspaceId: string;
  scope: SpecScope;
  kind: string;
  specGroup: SpecGroup;
  title: string;
  version: number;
  active: boolean;
  archived: boolean;
  sortOrder: number;
  body: string;
  bodyPreview: string;
  updatedAt: string;
  createdAt: string;
};

export const CreateAccountSpecInputSchema = z
  .object({
    account: z.string().trim().min(1).optional(),
    /** 配置归属工作空间（L1.3）：0 账号时也能直接为空间创建配置 */
    workspaceId: z.string().trim().min(1).optional(),
    scope: SpecScopeSchema.optional(),
  kind: z
    .string()
    .trim()
    .min(1, "类型标识不能为空")
    .max(40)
    .regex(/^[a-z0-9][a-z0-9_-]{0,39}$/, "类型标识仅支持小写字母、数字、下划线和短横线"),
  specGroup: SpecGroupSchema.optional(),
  title: z.string().trim().min(1, "标题不能为空").max(80),
    body: z.string().trim().min(1, "配置内容不能为空"),
    active: z.boolean().optional(),
  })
  .refine((v) => Boolean(v.account || v.workspaceId), {
    message: "必须指定账号或工作空间",
  });
export type CreateAccountSpecInput = z.infer<typeof CreateAccountSpecInputSchema>;

export const UpdateAccountSpecInputSchema = z.object({
  scope: SpecScopeSchema.optional(),
  title: z.string().trim().min(1, "标题不能为空").max(80).optional(),
  kind: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .regex(/^[a-z0-9][a-z0-9_-]{0,39}$/, "类型标识仅支持小写字母、数字、下划线和短横线")
    .optional(),
  specGroup: SpecGroupSchema.optional(),
  body: z.string().trim().min(1, "配置内容不能为空").optional(),
  active: z.boolean().optional(),
  archived: z.boolean().optional(),
});
export type UpdateAccountSpecInput = z.infer<typeof UpdateAccountSpecInputSchema>;

export type IpCharacterAssetRef = {
  id: string;
  path: string;
  page: string | null;
  contentCode: string | null;
};

export type IpCharacterDto = {
  id: string;
  /** 历史来源账号（形象已归属工作空间，可空） */
  accountId: string | null;
  /** 形象归属的工作空间 */
  workspaceId: string;
  name: string;
  roleTag: string | null;
  description: string | null;
  refAssetIds: string[];
  refAssets: IpCharacterAssetRef[];
  styleNotes: string | null;
  active: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
};

export const CreateIpCharacterInputSchema = z
  .object({
    account: z.string().trim().min(1).optional(),
    /** IP 形象归属工作空间（L1.3）：0 账号时也能创建 */
    workspaceId: z.string().trim().min(1).optional(),
    name: z.string().trim().min(1, "角色名称不能为空").max(60),
  roleTag: z.string().trim().max(40).nullable().optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  refAssetIds: z.array(z.string().trim().min(1)).max(8).optional(),
    styleNotes: z.string().trim().max(2000).nullable().optional(),
    active: z.boolean().optional(),
  })
  .refine((v) => Boolean(v.account || v.workspaceId), {
    message: "必须指定账号或工作空间",
  });
export type CreateIpCharacterInput = z.infer<typeof CreateIpCharacterInputSchema>;

export const UpdateIpCharacterInputSchema = z.object({
  name: z.string().trim().min(1, "角色名称不能为空").max(60).optional(),
  roleTag: z.string().trim().max(40).nullable().optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  refAssetIds: z.array(z.string().trim().min(1)).max(8).optional(),
  styleNotes: z.string().trim().max(2000).nullable().optional(),
  active: z.boolean().optional(),
});
export type UpdateIpCharacterInput = z.infer<typeof UpdateIpCharacterInputSchema>;

export const RADAR_DEFAULT_SCORE_PROFILE = `# 评估目标

评估一条热点是否适合作为账号的选题素材，能否拆解出对目标受众有价值的事实依据、反直觉算盘与明确指引。

# 重点关注
1. 商超与零售套路、服务业陷阱与官方监督通报；
2. 贴近日常生活支出与可核验的具体账目；
3. 能给普通人带来认知升级或避坑行动的事件。

# 坚决剔除
- 纯 B2B 宏观资讯与企业并购财报；
- 无生活场景的娱乐体育八卦；
- 制造焦虑与无实证谣言。

# 分数段标准
- 9–10：爆款主选题，极强反直觉 + 高频生活痛点 + 有账可算；
- 7–8：优质素材，算盘清晰，能提炼明确动作；
- 5–6：合集备选，细节单一；
- 3–4：偏软偏泛；
- 0–2：噪音。`;

export const RADAR_DEFAULT_ENRICH_PROFILE = `# 角色设定
你是一位严谨、敏锐的生活观察家与选题策划师。

# 任务
针对通过打分初筛的热点条目，补全其背后的真实商业动机、普通人最容易忽视的暗扣细节，以及 3 个差异化的切入角度建议。`;
