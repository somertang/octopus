import type { ResolvedSkillSet, SessionSkillState, SkillRecord } from "@ws/shared";

/** 手动调用技能的工具名（与工具白名单对齐） */
const INVOKE_SKILL_TOOL = "skills";

/**
 * 技能运行时解析（对标 Beav 的 resolve_skill_set + build_skill_prompt_bundle）。
 *
 * 纯函数：输入技能记录 + 运行时模式 + 会话激活态 + 工具白名单，
 * 输出两级注入结构——目录区（名字+描述+激活提示）常驻、激活区（完整正文）按需注入。
 * 当前为纯新增，尚未接入现有 scene 分支；接入时由调用方把 hooks.skillsSection
 * 拼进 system prompt，promptPrefix/promptSuffix 拼进对应位置。
 */
export function resolveSkillSet(
  records: SkillRecord[],
  runtimeMode: string,
  sessionState: SessionSkillState | null,
  allowedTools: string[],
): ResolvedSkillSet {
  // 1. 运行时可见性：allowedRuntimeModes 为空 = 全模式可见；否则须包含当前模式
  const visible = records.filter((r) => {
    if (r.metadata.hidden) return false;
    const modes = r.metadata.allowedRuntimeModes;
    return !modes || modes.length === 0 || modes.includes(runtimeMode);
  });

  // 2. 会话激活态：active 里的名字 → 已激活技能（激活区注入完整正文）
  const activeNames = new Set(
    (sessionState?.active ?? []).map((a) => a.skillName.toLowerCase()),
  );
  const activeSkills = visible.filter((r) => activeNames.has(r.name.toLowerCase()));

  // 3. 手动 invoke 能力：工具白名单含技能调用工具
  const canInvokeSkill = allowedTools.includes(INVOKE_SKILL_TOOL);

  // 4. 目录区：未激活的可见技能（正文不进上下文，按需 invoke）
  const inactiveVisible = visible.filter((r) => !activeNames.has(r.name.toLowerCase()));
  const catalogSection = buildCatalogSection(inactiveVisible, activeNames, canInvokeSkill);

  // 5. 激活区：已激活技能的完整正文
  const activeSection = activeSkills.map((r) => r.body).join("\n\n");

  // 6. hooks 聚合：已激活技能的 promptPrefix/Suffix/contextNote
  const hooks = {
    promptPrefix: activeSkills
      .map((r) => r.metadata.promptPrefix)
      .filter(Boolean)
      .join("\n\n"),
    promptSuffix: activeSkills
      .map((r) => r.metadata.promptSuffix)
      .filter(Boolean)
      .join("\n\n"),
    contextNote: activeSkills
      .map((r) => r.metadata.contextNote)
      .filter(Boolean)
      .join("\n\n"),
    skillsSection: combineSkillsSection(catalogSection, activeSection),
  };

  return { visibleSkills: visible, activeSkills, canInvokeSkill, hooks };
}

function buildCatalogSection(
  inactive: SkillRecord[],
  activeNames: Set<string>,
  canInvoke: boolean,
): string {
  if (inactive.length === 0 && activeNames.size === 0) {
    return "当前运行时没有可用的专项技能。";
  }

  const list = inactive
    .map((skill) => {
      let item = `- ${skill.name}: ${skill.description}`;
      const hint = skill.metadata.activationHint?.trim();
      if (hint) item += `\n  激活时机：${hint}`;
      return item;
    })
    .join("\n");

  if (canInvoke) {
    const sections = [
      "你在当前运行时可以使用专项技能。",
      "在真正需要之前，不要把技能完整正文放进上下文。",
      "已激活技能区里的技能已经生效，除非激活明确失败，不要重复调用。",
      "只有下方列出的未激活技能可能需要手动调用。",
      '当任务明确匹配某个未激活技能时，调用 `Operate(resource="skills", operation="invoke", input={ "name": "技能名" })` 把完整指令、参考与规则加载进当前会话。',
      "如果用户明确点名某个技能，先调用它再继续。",
    ];
    if (activeNames.size > 0) {
      sections.push(`本会话已激活：${[...activeNames].join("、")}。`);
    }
    if (inactive.length === 0) {
      sections.push("该运行时的所有可见技能均已激活。");
    } else {
      sections.push("");
      sections.push("可供手动调用的未激活技能：");
      sections.push(list);
    }
    return sections.join("\n");
  }

  return [
    "你在当前运行时可以使用专项技能。",
    "当前环境不支持手动调用技能，只依赖本会话已激活的技能。",
    "",
    "可用技能：",
    list,
  ].join("\n");
}

function combineSkillsSection(catalogSection: string, activeSection: string): string {
  if (!activeSection.trim()) return catalogSection.trim();
  return [catalogSection.trim(), "", "本会话已激活的技能：", activeSection.trim()].join("\n");
}
