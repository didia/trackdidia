import type {
  AiProviderId,
  AiProviderUsage,
  AiUsageSummary,
  AiUsageTotals,
} from "../../../domain/types";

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

/** Who was asked for a saved answer, or null for one the app wrote itself. A subscription stores
 * `claude:<id>` or `chatgpt:<id>`, OpenRouter the plain id. */
export const aiProviderOfModel = (model: string): AiProviderId | null => {
  if (!model || model === "local" || model === "derived") return null;
  if (model.startsWith("claude:")) return "claude";
  return model.startsWith("chatgpt:") ? "chatgpt" : "openrouter";
};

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
    byProvider: [],
    estimatedCostUsd: estimateTokenCostUsd(tokensTotal, costPerMillionTokens),
  };
};

const PROVIDER_ORDER: readonly AiProviderId[] = ["openrouter", "claude", "chatgpt"];

/** The month's totals from each provider's own, the same way for both repositories. */
export const buildAiUsageTotals = (monthKey: string, rows: AiProviderUsage[]): AiUsageTotals => {
  const byProvider = PROVIDER_ORDER.flatMap((provider) =>
    rows.filter((row) => row.provider === provider),
  );
  const sum = (list: AiProviderUsage[], pick: (row: AiProviderUsage) => number): number =>
    list.reduce((total, row) => total + pick(row), 0);
  const tokensPrompt = sum(byProvider, (row) => row.tokensPrompt);
  const tokensCompletion = sum(byProvider, (row) => row.tokensCompletion);
  return {
    monthKey,
    callCount: sum(byProvider, (row) => row.callCount),
    tokensPrompt,
    tokensCompletion,
    tokensTotal: tokensPrompt + tokensCompletion,
    tokensInSubscription: sum(
      byProvider.filter((row) => row.provider !== "openrouter"),
      (row) => row.tokensPrompt + row.tokensCompletion,
    ),
    byProvider,
  };
};
