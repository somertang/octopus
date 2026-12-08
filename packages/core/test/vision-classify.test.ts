import { describe, expect, it } from "vitest";
import { classifyFigureVerdict } from "../src/llm/vision.js";

/**
 * 核字判定分级：
 * - 缺字 / 错字 → 阻断
 * - 仅全半角标点差异 → 忽略
 * - 画面里多出的文字 → 只提示，不阻断
 *
 * 背景：Q3 反馈「P3/P8 画面里多出了分镜没写的文字」曾把整期卡在质检，
 * 但文件头注释本就写明「多出的字只降级为提示，避免过度拦截」，
 * 这里把该语义固化下来，防止回归。
 */
function verdict(extra: Partial<{
  matches: Array<{ expected: string; actual: string; verdict: "exact" | "mismatch" | "missing"; note?: string }>;
  extraText: string;
}> = {}) {
  return {
    readable: true,
    matches: extra.matches ?? [
      { expected: "一杯三十多", actual: "一杯三十多", verdict: "exact" as const },
    ],
    extraText: extra.extraText,
    summary: "结论",
  };
}

describe("classifyFigureVerdict", () => {
  it("全部一致时没有任何问题", () => {
    const r = classifyFigureVerdict(verdict());
    expect(r.issues).toHaveLength(0);
    expect(r.warnings).toHaveLength(0);
    expect(r.punctIgnored).toBe(0);
  });

  it("画面多出文字只进 warnings，不阻断", () => {
    const r = classifyFigureVerdict(verdict({ extraText: "设计说明：留白区域" }));
    expect(r.issues).toHaveLength(0);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]?.kind).toBe("extra");
  });

  it("错字仍然阻断", () => {
    const r = classifyFigureVerdict(
      verdict({
        matches: [{ expected: "一杯三十多", actual: "一杯三十乡", verdict: "mismatch" }],
      }),
    );
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]?.kind).toBe("mismatch");
  });

  it("缺字仍然阻断", () => {
    const r = classifyFigureVerdict(
      verdict({ matches: [{ expected: "单价 5 元", actual: "", verdict: "missing" }] }),
    );
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]?.kind).toBe("missing");
  });

  it("仅全半角标点差异被忽略并计入 punctIgnored", () => {
    const r = classifyFigureVerdict(
      verdict({
        matches: [{ expected: "现制，不等于现磨", actual: "现制,不等于现磨", verdict: "mismatch" }],
      }),
    );
    expect(r.issues).toHaveLength(0);
    expect(r.punctIgnored).toBe(1);
  });

  it("错字 + 多余文字：阻断项与提示项并存", () => {
    const r = classifyFigureVerdict(
      verdict({
        matches: [{ expected: "一杯三十多", actual: "一杯三十乡", verdict: "mismatch" }],
        extraText: "箭头标注",
      }),
    );
    expect(r.issues).toHaveLength(1);
    expect(r.warnings).toHaveLength(1);
  });
});
