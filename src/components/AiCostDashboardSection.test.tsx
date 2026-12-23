import { render, screen, within } from "@testing-library/react";
import type { AppRepository } from "../lib/storage/repository";
import { buildAiUsageTotals } from "../lib/ai/analytics/cost";
import { AiCostDashboardSection } from "./AiCostDashboardSection";

const repositoryWith = (rows: Parameters<typeof buildAiUsageTotals>[1]) =>
  ({
    computeAiUsageForMonth: async (monthKey: string) => buildAiUsageTotals(monthKey, rows),
  }) as unknown as AppRepository;

describe("AiCostDashboardSection", () => {
  it("lists each provider and prices OpenRouter only", async () => {
    render(
      <AiCostDashboardSection
        costPerMillionTokens={2}
        repository={repositoryWith([
          { provider: "claude", callCount: 3, tokensPrompt: 900_000, tokensCompletion: 100_000 },
          {
            provider: "openrouter",
            callCount: 1,
            tokensPrompt: 400_000,
            tokensCompletion: 100_000,
          },
        ])}
      />,
    );

    const table = await screen.findByRole("table", { name: "Par fournisseur" });
    const [, openrouter, claude] = within(table).getAllByRole("row");
    expect(openrouter).toHaveTextContent("OpenRouter");
    expect(openrouter).toHaveTextContent("1,00");
    expect(claude).toHaveTextContent("Claude");
    expect(claude).toHaveTextContent("Inclus dans l'abonnement");
    // The total card prices the same OpenRouter tokens, and none of the subscription's.
    expect(screen.getByText("Coût estimé", { selector: "span" }).parentElement).toHaveTextContent(
      "1,00",
    );
  });
});
