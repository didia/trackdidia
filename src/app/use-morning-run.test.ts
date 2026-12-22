import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { MORNING_RUN_KEY, useMorningRun } from "./use-morning-run";

const job = vi.hoisted(() => ({ installed: true, stale: false, run: vi.fn(async () => {}) }));

vi.mock("../lib/evening-loop", () => ({
  readEveningLoop: async () => ({ installed: job.installed, stale: job.stale }),
  runMorningPlanNow: job.run,
}));

const at = (hour: number) => vi.setSystemTime(new Date(2026, 2, 10, hour, 0));

describe("useMorningRun", () => {
  let repository: MemoryRepository;

  beforeEach(async () => {
    repository = new MemoryRepository();
    await repository.initialize();
    localStorage.clear();
    job.installed = true;
    job.stale = false;
    job.run.mockClear();
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  it("asks once at the first look of the morning", async () => {
    at(8);
    renderHook(() => useMorningRun({ repository, allowed: true }));
    await waitFor(() => expect(job.run).toHaveBeenCalledTimes(1));

    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(job.run).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem(MORNING_RUN_KEY) ?? "null")).toMatchObject({
      date: "2026-03-10",
      count: 1,
    });
  });

  it("asks again after a run that could not start, twice at most", async () => {
    at(8);
    renderHook(() => useMorningRun({ repository, allowed: true }));
    await waitFor(() => expect(job.run).toHaveBeenCalledTimes(1));

    at(9);
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(job.run).toHaveBeenCalledTimes(2));

    at(10);
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(job.run).toHaveBeenCalledTimes(2);
  });

  it("does not ask on a day off, nor over a plan already agreed", async () => {
    vi.setSystemTime(new Date(2026, 2, 14, 8, 0)); // a Saturday
    renderHook(() => useMorningRun({ repository, allowed: true }));
    await settle();
    at(8);
    await repository.updateSettings((current) => ({
      ...current,
      dayPlanProposal: { date: "2026-03-10", taskIds: ["a"], note: "" },
    }));
    renderHook(() => useMorningRun({ repository, allowed: true }));
    await settle();

    expect(job.run).not.toHaveBeenCalled();
  });

  it("does not ask in the afternoon, when off, or with an older script", async () => {
    at(15);
    renderHook(() => useMorningRun({ repository, allowed: true }));
    at(8);
    renderHook(() => useMorningRun({ repository, allowed: false }));
    await settle();
    job.stale = true;
    renderHook(() => useMorningRun({ repository, allowed: true }));
    await settle();

    expect(job.run).not.toHaveBeenCalled();
  });
});
