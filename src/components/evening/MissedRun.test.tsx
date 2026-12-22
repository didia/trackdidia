import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { notifyAssistantChange } from "../../app/assistant-change";
import { defaultAppSettings } from "../../domain/daily-entry";
import type { AppSettings } from "../../domain/types";
import { getTodayDate } from "../../lib/date";
import { MemoryRepository } from "../../lib/storage/memory-repository";
import { renderWithApp } from "../../test/test-utils";
import { MissedRun } from "./MissedRun";

const loop = vi.hoisted(() => ({
  installed: true,
  last: null as null | { at: string; date: string; status: string; seconds: number },
  again: vi.fn(async () => undefined),
}));

vi.mock("../../lib/evening-loop", () => ({
  readEveningLoop: async () => ({
    supported: true,
    installed: loop.installed,
    time: "00:00",
    clientId: null,
    last: loop.last,
  }),
  runEveningLoopNow: loop.again,
}));

// Planned at midnight, so that an hour later has passed whenever the test runs after 01:00.
const settings: AppSettings = { ...defaultAppSettings(), assistantEveningTime: "00:00" };

describe("MissedRun", () => {
  beforeEach(() => {
    loop.installed = true;
    loop.last = null;
    loop.again.mockClear();
    vi.useFakeTimers({ toFake: ["Date"] });
    const now = new Date();
    now.setHours(22, 0, 0, 0);
    vi.setSystemTime(now);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("says the assistant did not come and starts it again", async () => {
    await renderWithApp(<MissedRun date={getTodayDate()} />, { contextOverrides: { settings } });

    fireEvent.click(await screen.findByRole("button", { name: "Relancer" }));

    expect(loop.again).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByRole("button")).toBeDisabled());
    expect(screen.getByRole("status").textContent).toContain("Aucun passage n'a démarré");
  });

  it("offers to start again once the attempt it started has failed", async () => {
    await renderWithApp(<MissedRun date={getTodayDate()} />, { contextOverrides: { settings } });
    fireEvent.click(await screen.findByRole("button", { name: "Relancer" }));
    await waitFor(() => expect(screen.getByRole("button")).toBeDisabled());

    loop.last = {
      at: new Date().toISOString(),
      date: getTodayDate(),
      status: "failed",
      seconds: 3,
    };
    notifyAssistantChange();

    await waitFor(() => expect(screen.getByRole("button", { name: "Relancer" })).toBeEnabled());
  });

  it("says nothing while a run is being written", async () => {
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
    await repository.startAssistantRun({
      clientId: "assistant-client:loop",
      kind: "evening",
      scopeKey: getTodayDate(),
    });
    await renderWithApp(<MissedRun date={getTodayDate()} />, {
      repository,
      contextOverrides: { settings },
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("stays quiet without an installed routine", async () => {
    loop.installed = false;
    await renderWithApp(<MissedRun date={getTodayDate()} />, { contextOverrides: { settings } });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});
