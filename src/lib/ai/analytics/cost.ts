import type { AiUsageSummary, AiUsageTotals } from "../../../domain/types";

/** Static rough rate table (USD per 1M tokens). OpenRouter pricing varies by model. */
export const DEFAULT_COST_PER_MILLION_TOKENS = 1;

export const estimateTokenCostUsd = (tokensTotal: number, costPerMillionTokens: number): number =>
  (tokensTotal / 1_000_000) * costPerMillionTokens;

export const applyCostEstimate = (
  summary: AiUsageTotals,
  costPerMillionTokens: number,
): AiUsageSummary => ({
  ...summary,
  estimatedCostUsd: estimateTokenCostUsd(
    summary.tokensTotal - summary.tokensInSubscription,
    costPerMillionTokens,
  ),
});

/** How a saved answer from a subscription names its model: `claude:<id>` or `chatgpt:<id>`. */
export const SUBSCRIPTION_MODEL_PREFIXES = ["claude:", "chatgpt:"];

export const isSubscriptionModel = (model: string): boolean =>
  SUBSCRIPTION_MODEL_PREFIXES.some((prefix) => model.startsWith(prefix));

export const buildAiUsageSummary = (
  monthKey: string,
  callCount: number,
  tokensPrompt: number,
  tokensCompletion: number,
  costPerMillionTokens: number,
): AiUsageSummary => {
  const tokensTotal = tokensPrompt + tokensCompletion;
  return {
    monthKey,
    callCount,
    tokensPrompt,
    tokensCompletion,
    tokensTotal,
    tokensInSubscription: 0,
    estimatedCostUsd: estimateTokenCostUsd(tokensTotal, costPerMillionTokens),
  };
};
