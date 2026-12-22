import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { defaultAppSettings } from "../../domain/daily-entry";
import { MemoryRepository } from "../../lib/storage/memory-repository";
import { renderWithApp } from "../../test/test-utils";
import { AssistantReviewSection } from "./AssistantReviewSection";

const render = async (llmBridgeEnabled: boolean) => {
  const repository = new MemoryRepository();
  await repository.initialize();
  await renderWithApp(<AssistantReviewSection />, {
    repository,
    contextOverrides: { settings: { ...defaultAppSettings(), llmBridgeEnabled } },
  });
};

describe("AssistantReviewSection", () => {
  it("shows the outcomes, all at zero on an empty journal", async () => {
    await render(true);

    await waitFor(() => expect(screen.getByText("Refusées")).toBeInTheDocument());
    for (const label of ["Faites sans demander", "Acceptées", "Expirées", "Annulées"]) {
      expect(screen.getByText(label).parentElement?.textContent).toContain("0");
    }
  });

  it("is absent with the bridge off", async () => {
    await render(false);

    expect(screen.queryByText("Bilan de l'assistant")).not.toBeInTheDocument();
  });
});
