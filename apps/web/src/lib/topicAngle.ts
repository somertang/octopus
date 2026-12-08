/**
 * 选题「切入方向」标签的统一解析。
 *
 * 为什么单独抽出来：
 *   - 方向建议由 AI 产出时是枚举（civilian / empathy / rational）；
 *   - 用户采纳后写进 `topics.angle` 的是拼接字符串 `【情感共鸣】一句话角度`；
 *   - 卡片上要把它拆成「彩色标签 + 正文」，而不是让方括号混在正文里。
 * 三个方向的中文名必须与 TopicAnalysisDrawer 的 DIRECTION_TEMPLATES 一致，
 * 否则抽屉里叫「普通人视角」、卡片上叫别的，用户会以为是两个东西。
 */

export type AngleTag = {
  /** 展示用中文名 */
  label: string;
  /** 对应的 direction id，便于回查 */
  direction: "civilian" | "empathy" | "rational";
  /** 标签配色（沿用现有 Badge tone 语义） */
  tone: "acct" | "attention" | "success";
};

/** 方向 → 标签。顺序与 DIRECTION_TEMPLATES 保持一致 */
const TAGS: AngleTag[] = [
  { label: "普通人视角", direction: "civilian", tone: "acct" },
  { label: "情感共鸣", direction: "empathy", tone: "attention" },
  { label: "理性观察", direction: "rational", tone: "success" },
];

const BY_LABEL = new Map(TAGS.map((t) => [t.label, t]));

export function angleTagByLabel(label: string): AngleTag | null {
  return BY_LABEL.get(label.trim()) ?? null;
}

/**
 * 把 `【情感共鸣】讲一个具体瞬间` 拆成 `{ tag, text }`。
 * 没有方括号（例如老数据直接存了裸角度）时 tag 为 null，正文原样返回。
 */
export function parseAngleTag(raw: string | null | undefined): {
  tag: AngleTag | null;
  text: string;
} {
  const angle = (raw ?? "").trim();
  if (!angle) return { tag: null, text: "" };
  const m = /^【([^】]{1,12})】\s*([\s\S]*)$/.exec(angle);
  if (!m) return { tag: null, text: angle };
  const tag = angleTagByLabel(m[1]!);
  // 方括号里不是已知方向（用户手写的别的标注）→ 保留原文，不误判
  if (!tag) return { tag: null, text: angle };
  return { tag, text: (m[2] ?? "").trim() };
}
