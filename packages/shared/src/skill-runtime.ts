import { z } from "zod";

/**
 * 技能运行时契约（对标 Beav 的 SkillMetadataRecord）。
 *
 * 把「提示词 + 工具权限 + 激活策略」从服务端硬编码抽成结构化数据，
 * 让新增场景/技能只改数据不改代码。当前为纯新增，尚未替换现有 scene 分支。
 */

export const SkillMetadataSchema = z.object({
  /** 允许的运行时模式（对应现有 scene：ip-character / radar-browse 等）；空数组 = 全模式可见 */
  allowedRuntimeModes: z.array(z.string()).default([]),
  /** 自然语言触发描述：编排器据此判断何时激活该技能 */
  activationHint: z.string().min(1),
  /** 激活后注入对话的前缀（输入纪律：方法边界、上下文约束） */
  promptPrefix: z.string().optional(),
  /** 激活后注入对话的后缀（输出契约：必须调用什么工具落库、输出格式） */
  promptSuffix: z.string().optional(),
  /** 给编排器看的定位说明（这个技能在体系里是什么角色） */
  contextNote: z.string().optional(),
  /** 允许调用的工具名白名单 */
  allowedTools: z.array(z.string()).default([]),
  /** 阻止调用的工具名黑名单（优先于白名单） */
  blockedTools: z.array(z.string()).default([]),
  /** 提示词注入长度上限（context 预算治理） */
  maxPromptChars: z.number().int().positive().optional(),
  /** 是否自动激活（false = 需编排器显式 invoke） */
  autoActivate: z.boolean().default(false),
  /** 激活作用域：turn = 仅当轮；session = 整个会话 */
  activationScope: z.enum(["turn", "session"]).default("turn"),
  /** 是否隐藏（不进目录区） */
  hidden: z.boolean().default(false),
});
export type SkillMetadata = z.infer<typeof SkillMetadataSchema>;

/** 技能记录（运行时解析后的最小单元） */
export type SkillRecord = {
  name: string;
  description: string;
  /** 完整正文（SKILL.md body 或提示词文本） */
  body: string;
  metadata: SkillMetadata;
};

/** 会话级技能激活状态（requested = 已请求；active = 已激活） */
export type SessionSkillState = {
  requested: Array<{ skillName: string; requestedScope: "turn" | "session" }>;
  active: Array<{ skillName: string; requestedScope: "turn" | "session" }>;
};

export type ResolvedSkillSet = {
  /** 当前运行时可见的技能（目录区来源） */
  visibleSkills: SkillRecord[];
  /** 本会话已激活的技能（激活区来源，注入完整正文） */
  activeSkills: SkillRecord[];
  /** 当前运行时是否支持手动 invoke 技能 */
  canInvokeSkill: boolean;
  hooks: {
    promptPrefix: string;
    promptSuffix: string;
    contextNote: string;
    skillsSection: string;
  };
};
