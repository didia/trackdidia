import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { AssistantAction } from "../../domain/assistant/types";
import { defaultAppSettings } from "../../domain/daily-entry";
import type { AppSettings } from "../../domain/types";
import { MemoryRepository } from "../../lib/storage/memory-repository";
import { renderWithApp } from "../../test/test-utils";
import { EarnedAutonomy } from "./EarnedAutonomy";

const accepted = (index: number) =>
  ({
    id: `action:${index}`,
    clientId: "client:loop",
    actionType: "complete_task",
    status: "accepted",
    edited: false,
    decidedAt: "2026-03-01T12:00:00.000Z",
    undoneAt: null,
  }) as AssistantAction;

describe("EarnedAutonomy", () => {
  it("offers what twenty accepted proposals earned, and grants it on a tap", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    vi.spyOn(repository, "listAssistantClients").mockResolvedValue([
      { id: "client:loop", preset: "loop" } as never,
    ]);
    vi.spyOn(repository, "listAssistantActions").mockResolvedValue(
      Array.from({ length: 20 }, (_, index) => accepted(index)),
    );
    let settings: AppSettings = defaultAppSettings();
    const updateSettings = vi.fn(async (update: (current: AppSettings) => AppSettings) => {
      settings = update(settings);
      return settings;
    });
    await renderWithApp(<EarnedAutonomy />, {
      repository,
      contextOverrides: { settings, updateSettings: updateSettings as never },
    });

    expect(await screen.findByText(/20 sur 20/)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Autoriser" }));

    await waitFor(() => expect(settings.assistantAutonomyGrants.complete_task).toBeTruthy());
  });

  it("lists what a routine does by itself and takes it back", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    let settings: AppSettings = {
      ...defaultAppSettings(),
      assistantAutonomyGrants: { complete_task: new Date().toISOString() },
    };
    const updateSettings = vi.fn(async (update: (current: AppSettings) => AppSettings) => {
      settings = update(settings);
      return settings;
    });
    await renderWithApp(<EarnedAutonomy />, {
      repository,
      contextOverrides: { settings, updateSettings: updateSettings as never },
    });

    expect(
      await screen.findByText(/La routine fait seule : terminer une tâche/),
    ).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Reprendre" }));

    await waitFor(() => expect(settings.assistantAutonomyGrants).toEqual({}));
    expect(settings.assistantAutonomyResets.complete_task).toBeTruthy();
  });
});
