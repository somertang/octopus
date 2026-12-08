/**
 * 模型单价基准库与匹配规则。
 *
 * 背景：同一个模型在不同网关下的 id 并不一致
 * （`workbuddy/deepseek-v4.1-flash` 与 `workbuddy-ai/deepseek-v4.1-flash-sg`），
 * 早先的「整串 includes」匹配会漏配，导致「一键套用基准参考价」对这类模型无效、
 * 运行记录里 costUsd 恒为 null。
 *
 * 这里把匹配收敛成一个纯函数：先按原样包含（保留既有行为），
 * 再退回「模型名主干」比较——去掉 `<provider>/` 前缀与常见部署后缀。
 */

export type PriceBenchmark = {
  inputPerMTok?: number;
  outputPerMTok?: number;
  perImage?: number;
};

/** 官方/主流市场常用参考单价基准库（美元） */
export const COMMON_MODEL_PRICE_BENCHMARKS: Record<string, PriceBenchmark> = {
  // DeepSeek
  "deepseek-v3": { inputPerMTok: 0.14, outputPerMTok: 0.28 },
  "deepseek-chat": { inputPerMTok: 0.14, outputPerMTok: 0.28 },
  "deepseek-r1": { inputPerMTok: 0.55, outputPerMTok: 2.19 },
  "deepseek-reasoner": { inputPerMTok: 0.55, outputPerMTok: 2.19 },
  "workbuddy/deepseek-v4.1-flash": { inputPerMTok: 0.14, outputPerMTok: 0.28 },

  // Gemini
  "gemini-2.5-flash": { inputPerMTok: 0.075, outputPerMTok: 0.3 },
  "gemini-3.5-flash": { inputPerMTok: 0.075, outputPerMTok: 0.3 },
  "gemini-3.8-flash": { inputPerMTok: 0.075, outputPerMTok: 0.3 },
  "gemini-3.1-pro-preview": { inputPerMTok: 1.25, outputPerMTok: 5.0 },
  "ai-studio/gemini-2.5-flash-image": { perImage: 0.03 },
  "ai-studio/gemini-3.1-flash-image": { perImage: 0.05 },
  "ai-studio/gemini-3-pro-image": { perImage: 0.08 },

  // OpenAI
  "gpt-4o-mini": { inputPerMTok: 0.15, outputPerMTok: 0.6 },
  "gpt-4o": { inputPerMTok: 2.5, outputPerMTok: 10.0 },

  // MiniMax
  "minimax-code-global/MiniMax-Image": { perImage: 0.03 },
  "minimax-code-global/MiniMax-H3": { inputPerMTok: 0.2, outputPerMTok: 0.8 },
};

/** 只保留模型名本身：去掉 `<provider>/` 前缀与 `-sg / -preview / -latest` 等部署后缀 */
export function modelCoreName(id: string): string {
  const base = id.split("/").pop() ?? id;
  return base
    .toLowerCase()
    .replace(/-(sg|preview|latest|beta|alpha|exp)$/g, "")
    .trim();
}

/** 同系列里只差一个档位词时视为同价（其余后缀如 -tts / -image 不算） */
const PRICE_VARIANT_WORDS = ["lite", "pro", "mini", "max", "turbo", "plus", "air", "edge"];

function stripVariantWord(core: string): string | null {
  for (const v of PRICE_VARIANT_WORDS) {
    if (core.endsWith(`-${v}`)) return core.slice(0, -(v.length + 1));
  }
  return null;
}

/**
 * 为一个模型 id 找到最匹配的基准条目。
 *
 * 匹配顺序（从严到宽，最后不再做模糊包含）：
 *   1. 完全相等
 *   2. 主干相同（跨网关前缀 / `-sg`、`-preview` 等部署后缀）
 *   3. 主干只差一个档位词（lite / pro / mini / max / turbo / plus / air / edge）
 *
 * 刻意**不做**「整串包含」兜底：`gemini-3.8-flash-tts` 会被 `gemini-3.8-flash`
 * 吞掉、`gemini-2.5-flash-image` 会被文本价抢先命中，这两类误配比「未定价」更糟。
 * 没有可信基准时返回 null，让界面显示「未定价」而不是给出错误金额。
 */
export function matchPriceBenchmark(
  modelId: string,
  benchmarks: Record<string, PriceBenchmark> = COMMON_MODEL_PRICE_BENCHMARKS,
): { key: string; price: PriceBenchmark } | null {
  const target = modelId.toLowerCase();
  const targetCore = modelCoreName(modelId);
  const entries = Object.entries(benchmarks);

  // 1) 完全相等
  const exact = entries.find(([key]) => key.toLowerCase() === target);
  if (exact) return { key: exact[0], price: exact[1] };

  // 2) 主干相同
  const sameCore = entries.find(([key]) => modelCoreName(key) === targetCore);
  if (sameCore) return { key: sameCore[0], price: sameCore[1] };

  // 3) 只差一个档位词
  const targetBase = stripVariantWord(targetCore);
  const variant = entries.find(([key]) => {
    const keyCore = modelCoreName(key);
    if (stripVariantWord(keyCore) === targetCore) return true;
    return targetBase != null && targetBase === keyCore;
  });
  if (variant) return { key: variant[0], price: variant[1] };

  return null;
}
