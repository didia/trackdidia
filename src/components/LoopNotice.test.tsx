import { waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultAppSettings } from "../domain/daily-entry";
import type { AppSettings } from "../domain/types";
import { loopNoticesOn } from "../lib/assistant/loop-notices";
import { getTodayDate } from "../lib/date";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { renderWithApp } from "../test/test-utils";
import { ANNOUNCED_KEY, LoopNotice } from "./LoopNotice";

const send = vi.hoisted(() => vi.fn(async (_title: string, _body: string) => true));

vi.mock("../lib/pomodoro/sound", async (original) => ({
  ...(await original<typeof import("../lib/pomodoro/sound")>()),
  notifyPomodoroCompletion: send,
}));

const finishedRun = async () => {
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
    kind: "evening",
    scopeKey: getTodayDate(),
  });
  await repository.finishAssistantRun(run.id, "completed", "");
  return repository;
};

const settings = (overrides: Partial<AppSettings> = {}): AppSettings => ({
  ...defaultAppSettings(),
  assistantLoopsEnabled: true,
  ...overrides,
});

describe("LoopNotice", () => {
  beforeEach(() => {
    send.mockClear();
    localStorage.clear();
  });

  it("says once that the evening is prepared, with counts only", async () => {
    const repository = await finishedRun();
    const context = { contextOverrides: { settings: settings() }, repository };
    const first = await renderWithApp(<LoopNotice />, context);

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]).toEqual([
      "Soirée préparée",
      "Appliqués : 0. À décider : 0. Questions : 0.",
    ]);
    first.unmount?.();
    await renderWithApp(<LoopNotice />, context);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("keeps quiet past the day's notification cap", async () => {
    await renderWithApp(<LoopNotice />, {
      repository: await finishedRun(),
      contextOverrides: { settings: settings({ aiPulseMaxNotificationsPerDay: 0 }) },
    });

    await waitFor(() => expect(localStorage.getItem(ANNOUNCED_KEY)).not.toBeNull());
    expect(send).not.toHaveBeenCalled();
  });

  it("counts its own notice against the day's cap", async () => {
    await renderWithApp(<LoopNotice />, {
      repository: await finishedRun(),
      contextOverrides: { settings: settings() },
    });

    await waitFor(() => expect(loopNoticesOn(getTodayDate())).toBe(1));
  });

  it("keeps an undelivered notice to be said later", async () => {
    send.mockResolvedValueOnce(false);
    await renderWithApp(<LoopNotice />, {
      repository: await finishedRun(),
      contextOverrides: { settings: settings() },
    });

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(localStorage.getItem(ANNOUNCED_KEY)).toBeNull());
    expect(loopNoticesOn(getTodayDate())).toBe(0);
  });
});
