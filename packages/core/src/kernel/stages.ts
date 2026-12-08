import {
  XHS_GATE_STAGES,
  XHS_STAGES,
  type XhsStage,
} from "@ws/shared";

export function isXhsStage(s: string): s is XhsStage {
  return (XHS_STAGES as string[]).includes(s);
}

export function stageIndex(stage: XhsStage) {
  return XHS_STAGES.indexOf(stage);
}

export function nextStage(stage: XhsStage): XhsStage | null {
  const i = stageIndex(stage);
  if (i < 0 || i >= XHS_STAGES.length - 1) return null;
  return XHS_STAGES[i + 1]!;
}

/** ★ 节点：立项、分镜、成稿、出图。只有用户点「通过」才往下走。 */
export function requiresGate(stage: XhsStage) {
  return XHS_GATE_STAGES.includes(stage);
}

/** 每个阶段产出哪些产物（回退时据此把确认改成待确认 / 已失效）。 */
export const STAGE_ARTIFACT_KINDS: Record<XhsStage, string[]> = {
  brief: ["brief"],
  research: ["fact_pack"],
  storyboard: ["storyboard"],
  draft: ["draft"],
  images: ["image_prompt"],
  layout: [],
  qc: [],
  publish: [],
};

/** Artifact kind expected before leaving a stage. */
export function requiredArtifactKind(stage: XhsStage): string | null {
  switch (stage) {
    case "brief":
      return "brief";
    case "research":
      return "fact_pack";
    case "storyboard":
      return "storyboard";
    case "draft":
      return "draft";
    default:
      return null; // images 单独检查已选图；layout / qc / publish 没有文本产物
  }
}

const KIND_LABELS: Record<string, string> = {
  brief: "立项",
  fact_pack: "素材",
  storyboard: "分镜",
  draft: "成稿",
};

export function canAdvance(opts: {
  stage: XhsStage;
  platform?: string;
  /** 是否有「未失效」的该类产物 */
  hasArtifact: (kind: string) => boolean;
  selectedImageCount: number;
  expectedPages: number;
}): { ok: true } | { ok: false; reason: string } {
  const kind = requiredArtifactKind(opts.stage);
  if (kind && !opts.hasArtifact(kind)) {
    return {
      ok: false,
      reason: `还没有可用的${KIND_LABELS[kind] ?? kind}：先让 Agent 提交，或回退后沿用旧版本`,
    };
  }
  if (opts.stage === "images" && opts.platform !== "wechat_mp" && opts.selectedImageCount < 1) {
    return { ok: false, reason: "出图阶段至少要选中 1 张图" };
  }
  return { ok: true };
}

/**
 * 回退到 target 时各类产物怎么处理：
 * - target 阶段自己的产物：已确认 → 待确认（可以直接改了再确认）
 * - target 之后各阶段的产物：一律已失效（它们建立在旧的上游之上）
 */
export function rollbackEffects(
  current: XhsStage,
  target: XhsStage,
): { revertKinds: string[]; staleKinds: string[] } {
  const ci = stageIndex(current);
  const ti = stageIndex(target);
  if (ti < 0 || ci < 0) throw new Error("未知阶段");
  if (ti >= ci) throw new Error("只能回退到当前阶段之前的阶段");
  const revertKinds = STAGE_ARTIFACT_KINDS[target];
  const staleKinds = XHS_STAGES.slice(ti + 1).flatMap((s) => STAGE_ARTIFACT_KINDS[s]);
  return { revertKinds, staleKinds };
}

export const MIN_OVERRIDE_REASON = 5;

/** 质检有 error 仍要放行时，理由至少 5 个字。 */
export function validateOverrideReason(reason: string | null | undefined): string {
  const r = (reason ?? "").trim();
  if (r.length < MIN_OVERRIDE_REASON) {
    throw new Error(`放行理由至少 ${MIN_OVERRIDE_REASON} 个字，写清楚为什么可以忽略这些 error`);
  }
  return r;
}

export type QcReportLike = { passed: boolean; overriddenByUser: boolean } | null | undefined;

/** 发布包门禁：必须已有质检报告，且通过或已填理由放行。 */
export function qcGate(report: QcReportLike): { ok: true } | { ok: false; reason: string } {
  if (!report) return { ok: false, reason: "还没有质检报告" };
  if (report.passed || report.overriddenByUser) return { ok: true };
  return { ok: false, reason: "质检有 error：修复后重新质检，或填写理由后放行" };
}
