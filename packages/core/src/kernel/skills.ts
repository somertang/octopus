import { skillAssets, type Db } from "@ws/db";
import { XHS_STAGE_LABELS, type XhsStage } from "@ws/shared";
import { eq } from "drizzle-orm";

/**
 * 技能挂载（03 §7 技能库 / §9.3 单期生产）。
 *
 * 「挂载」= 把这个技能/提示词/模板指定到某个生产阶段。
 * 到了那个阶段，Agent 的系统提示词里会自动带上它的正文。
 * 不挂载的技能只是备案，不参与生成。
 */

export type MountedSkill = {
  id: string;
  name: string;
  kind: string;
  body: string;
};

function parseStages(raw: string): string[] {
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : [];
  } catch {
    return [];
  }
}

/** 某个技能当前挂在哪几个阶段。 */
export function stagesOfSkill(raw: string): string[] {
  return parseStages(raw);
}

/**
 * 设置某个技能的挂载阶段。传空数组 = 取消挂载。
 * 只接受合法的 XHS 阶段名，避免挂到不存在的阶段上永远不生效。
 */
export function setSkillStages(
  db: Db,
  skillId: string,
  stages: string[],
): { id: string; stages: string[] } {
  const valid = new Set(Object.keys(XHS_STAGE_LABELS));
  const clean = [...new Set(stages.filter((s) => valid.has(s)))];

  const row = db.select().from(skillAssets).where(eq(skillAssets.id, skillId)).get();
  if (!row) throw new Error("技能不存在");

  db.update(skillAssets)
    .set({ scopeStage: JSON.stringify(clean), updatedAt: new Date().toISOString() })
    .where(eq(skillAssets.id, skillId))
    .run();

  return { id: skillId, stages: clean };
}

/** 某阶段挂了哪些技能（按名字排序，保证提示词稳定）。 */
export function skillsForStage(db: Db, stage: XhsStage): MountedSkill[] {
  const rows = db.select().from(skillAssets).all();
  return rows
    .filter((r) => parseStages(r.scopeStage).includes(stage))
    // 含脚本的技能不注入正文：它的正文是说明文档，不是可直接使用的提示词
    .filter((r) => !r.hasScripts)
    .sort((a, b) => a.name.localeCompare(b.name, "zh"))
    .map((r) => ({ id: r.id, name: r.name, kind: r.kind, body: r.body }));
}

/**
 * 把某阶段挂载的技能拼成提示词片段。
 * 有字数上限：技能正文可能很长，超了就截断并注明，避免把上下文撑爆。
 */
export function skillContextForStage(
  db: Db,
  stage: XhsStage,
  maxChars = 6_000,
): string {
  const skills = skillsForStage(db, stage);
  if (!skills.length) return "";

  const chunks: string[] = [];
  let used = 0;
  for (const s of skills) {
    const header = `### 技能：${s.name}（${s.kind}）`;
    const remain = maxChars - used - header.length - 2;
    if (remain <= 200) {
      chunks.push(`（还有 ${skills.length - chunks.length} 个技能因篇幅未展开）`);
      break;
    }
    const body =
      s.body.length > remain ? `${s.body.slice(0, remain)}\n…(已截断)` : s.body;
    chunks.push(`${header}\n${body}`);
    used += header.length + body.length + 2;
  }
  return chunks.join("\n\n");
}

/**
 * 提取技能正文的简短摘要（去标题与格式符，截取前 120 字）。
 */
function extractSkillSummary(body: string, maxLen = 120): string {
  const clean = body
    .replace(/^#+\s+.*$/gm, "") // 去除 markdown 标题
    .replace(/```[\s\S]*?```/g, "") // 去除代码块
    .replace(/\s+/g, " ") // 合并空白字符
    .trim();
  if (clean.length <= maxLen) return clean;
  return clean.slice(0, maxLen) + "...";
}

/**
 * 把某阶段挂载的技能整理成轻量目录区提示词（Beav 两级注入规范）。
 * 仅提供名称、类型与简短摘要，指导模型在需要时调用 invoke_skill。
 */
export function skillsCatalogForStage(db: Db, stage: XhsStage): string {
  const skills = skillsForStage(db, stage);
  if (!skills.length) return "";

  const lines = [
    "你在当前阶段可以使用以下专项技能。为了节省上下文并保持聚焦，技能正文未直接注入。",
    "当任务明确需要使用某技能的方法、模板或规范时，请先调用 `invoke_skill` 工具获取完整指导：",
    "",
  ];

  for (const s of skills) {
    const summary = extractSkillSummary(s.body);
    lines.push(`- **${s.name}**（${s.kind}）：${summary}`);
  }

  return lines.join("\n");
}

/**
 * 在某阶段挂载的技能中查找匹配项（支持精确匹配与模糊包含容错）。
 */
export function findMountedSkill(
  db: Db,
  stage: XhsStage,
  query: string,
): MountedSkill | null {
  const skills = skillsForStage(db, stage);
  if (!skills.length) return null;

  const q = query.trim().toLowerCase();
  if (!q) return null;

  // 1. 精确匹配 id 或 name
  const exact = skills.find(
    (s) => s.id.toLowerCase() === q || s.name.toLowerCase() === q,
  );
  if (exact) return exact;

  // 2. 忽略空白与常见分隔符（- / _）匹配
  const normalize = (str: string) => str.toLowerCase().replace(/[\s\-_]+/g, "");
  const normQ = normalize(q);
  const normMatch = skills.find(
    (s) => normalize(s.name) === normQ || normalize(s.id) === normQ,
  );
  if (normMatch) return normMatch;

  // 3. 包含匹配（query 包含 skill.name 或 skill.name 包含 query）
  const includeMatch = skills.find(
    (s) =>
      normalize(s.name).includes(normQ) || normQ.includes(normalize(s.name)),
  );
  if (includeMatch) return includeMatch;

  return null;
}

/**
 * 为某阶段调用/激活技能正文。
 */
export function invokeSkillForStage(
  db: Db,
  stage: XhsStage,
  query: string,
): { ok: boolean; skill?: MountedSkill; error?: string } {
  const skill = findMountedSkill(db, stage, query);
  if (skill) {
    return { ok: true, skill };
  }
  const available = skillsForStage(db, stage).map((s) => s.name);
  return {
    ok: false,
    error: `未在当前阶段找到名为「${query}」的技能。当前阶段挂载的可用技能：${
      available.length ? available.join("、") : "无"
    }`,
  };
}

/** 技能列表 DTO：带挂载阶段，给前端用。 */
export function listSkills(db: Db) {
  return db
    .select()
    .from(skillAssets)
    .all()
    .map((s) => ({
      id: s.id,
      name: s.name,
      kind: s.kind,
      license: s.license ?? "未知",
      hasScripts: s.hasScripts,
      redistributable: s.redistributable,
      sourcePath: s.sourcePath,
      updatedAt: s.updatedAt,
      body: s.body,
      stages: parseStages(s.scopeStage),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "zh"));
}
