import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { getTodayDate } from "../../lib/date";
import { MemoryRepository } from "../../lib/storage/memory-repository";
import { renderWithApp } from "../../test/test-utils";
import { PresenceSection } from "./PresenceSection";

const row = (label: string) => screen.getByText(label).parentElement as HTMLElement;

describe("PresenceSection", () => {
  it("says what is missing and turns it on", async () => {
    const { repository } = await renderWithApp(<PresenceSection />, {
      contextOverrides: { browserPreview: false },
    });

    expect(row("Reste dans la barre système").textContent).toContain("Non");
    expect(row("Dernière routine réussie").textContent).toContain("Aucune");

    fireEvent.click(screen.getByRole("button", { name: "Rester dans la barre" }));
    await waitFor(async () => {
      expect((await repository.getSettings()).runInTray).toBe(true);
    });
    fireEvent.click(screen.getByRole("button", { name: "Activer le pont" }));
    await waitFor(async () => {
      expect((await repository.getSettings()).llmBridgeEnabled).toBe(true);
    });
  });

  it("dates the last routine of a scheduled client, not a single call's run", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.updateSettings((current) => ({ ...current, assistantLoopsEnabled: true }));
    await repository.saveAssistantClient({
      id: "assistant-client:loop",
      name: "Routine",
      preset: "loop",
      tokenHash: "hash",
      scopes: ["tasks"],
      readSections: ["tasks"],
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
      revokedAt: null,
    });
    const run = await repository.startAssistantRun({
      clientId: "assistant-client:loop",
      kind: "adhoc",
      scopeKey: getTodayDate(),
    });
    await repository.finishAssistantRun(run.id, "completed", "");
    await renderWithApp(<PresenceSection />, { repository });

    await waitFor(() => expect(row("Dernière routine réussie").textContent).toContain("Aucune"));

    const routine = await repository.startAssistantRun({
      clientId: "assistant-client:loop",
      kind: "evening",
      scopeKey: getTodayDate(),
    });
    await repository.finishAssistantRun(routine.id, "completed", "");
    // Coming back to the window reads it again.
    fireEvent.focus(window);

    await waitFor(() =>
      expect(row("Dernière routine réussie").textContent).not.toContain("Aucune"),
    );
  });
});
