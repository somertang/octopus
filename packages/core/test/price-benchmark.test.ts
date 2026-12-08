import { describe, expect, it } from "vitest";
import {
  COMMON_MODEL_PRICE_BENCHMARKS,
  matchPriceBenchmark,
  modelCoreName,
} from "@ws/shared";

/**
 * 单价基准匹配。
 *
 * 背景：同一模型在不同网关下 id 不同（`workbuddy/x` 与 `workbuddy-ai/x-sg`），
 * 旧的整串包含匹配会漏配，导致「一键套用基准参考价」对这类模型无效、
 * agent_runs 的 costUsd 恒为 null。
 */
describe("模型单价基准匹配", () => {
  it("主干提取：去掉网关前缀与部署后缀", () => {
    expect(modelCoreName("workbuddy-ai/deepseek-v4.1-flash-sg")).toBe("deepseek-v4.1-flash");
    expect(modelCoreName("gemini-3.8-flash-preview")).toBe("gemini-3.8-flash");
    expect(modelCoreName("deepseek-v3")).toBe("deepseek-v3");
  });

  it("跨网关前缀与 -sg 后缀仍能命中同系列基准", () => {
    const hit = matchPriceBenchmark(
      "workbuddy-ai/deepseek-v4.1-flash-sg",
      COMMON_MODEL_PRICE_BENCHMARKS,
    );
    expect(hit?.key).toBe("workbuddy/deepseek-v4.1-flash");
    expect(hit?.price.inputPerMTok).toBe(0.14);
    expect(hit?.price.outputPerMTok).toBe(0.28);
  });

  it("原样命中继续有效（图像按张计价）", () => {
    const hit = matchPriceBenchmark("ai-studio/gemini-3-pro-image", COMMON_MODEL_PRICE_BENCHMARKS);
    expect(hit?.price.perImage).toBe(0.08);
  });

  it("带 -image 的模型命中自己的按张价，而不是同系列文本价", () => {
    const hit = matchPriceBenchmark(
      "ai-studio/gemini-2.5-flash-image",
      COMMON_MODEL_PRICE_BENCHMARKS,
    );
    expect(hit?.key).toBe("ai-studio/gemini-2.5-flash-image");
    expect(hit?.price.perImage).toBe(0.03);
    expect(hit?.price.inputPerMTok).toBeUndefined();
  });

  it("用途不同的后缀不会被误配（-tts 不吃文本价）", () => {
    expect(
      matchPriceBenchmark("ai-studio/gemini-3.8-flash-tts", COMMON_MODEL_PRICE_BENCHMARKS),
    ).toBeNull();
  });

  it("只差一个档位词时按同系列匹配", () => {
    const hit = matchPriceBenchmark("gemini-3.8-flash-lite", COMMON_MODEL_PRICE_BENCHMARKS);
    expect(hit?.key).toBe("gemini-3.8-flash");
  });

  it("无基准的模型返回 null，不瞎猜价格", () => {
    expect(matchPriceBenchmark("some-unknown-model-xyz", COMMON_MODEL_PRICE_BENCHMARKS)).toBeNull();
  });
});
