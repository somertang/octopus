import type { ModelPrices } from "@ws/shared";

/** AI SDK 的 usage 形状（字段都可能缺）。 */
export type UsageLike = {
  inputTokens?: number | undefined;
  outputTokens?: number | undefined;
  totalTokens?: number | undefined;
};

export type RunCost = {
  inputTokens: number | null;
  outputTokens: number | null;
  /** null = 这个模型没有单价，不能当作 0 */
  costUsd: number | null;
};

/** 按单价表估算一次文字调用的费用。 */
export function estimateTextCost(
  prices: ModelPrices,
  modelId: string,
  usage: UsageLike | null | undefined,
): RunCost {
  const inputTokens = usage?.inputTokens ?? null;
  const outputTokens = usage?.outputTokens ?? null;
  const price = prices[modelId];
  if (
    !price ||
    price.inputPerMTok == null ||
    price.outputPerMTok == null ||
    inputTokens == null ||
    outputTokens == null
  ) {
    return { inputTokens, outputTokens, costUsd: null };
  }
  const costUsd =
    (inputTokens / 1_000_000) * price.inputPerMTok +
    (outputTokens / 1_000_000) * price.outputPerMTok;
  return { inputTokens, outputTokens, costUsd: Math.round(costUsd * 1e6) / 1e6 };
}

/** 生图按张计价；没有单价返回 null。 */
export function estimateImageCost(
  prices: ModelPrices,
  modelId: string,
  count: number,
): number | null {
  const per = prices[modelId]?.perImage;
  if (per == null) return null;
  return Math.round(per * count * 1e6) / 1e6;
}

/** 汇总一期的费用：已知的加起来，未知的单独计数。 */
export function summarizeCosts(costs: Array<number | null>) {
  let knownUsd = 0;
  let unknownCount = 0;
  for (const c of costs) {
    if (c == null) unknownCount += 1;
    else knownUsd += c;
  }
  return { knownUsd: Math.round(knownUsd * 1e4) / 1e4, unknownCount, runs: costs.length };
}
