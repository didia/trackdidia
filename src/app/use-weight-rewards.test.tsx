import { renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { emptyHealthDailyRecord } from "../domain/health";
import type { WeightMilestonePlan } from "../domain/weight-milestones";
import { addDays } from "../lib/date";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { useWeightRewards } from "./use-weight-rewards";

const TODAY = "2026-12-31";
const plan: WeightMilestonePlan = {
  startKg: 80,
  targetKg: 70,
  count: 20,
  startedOn: "2026-12-01",
  rewards: ["Glace"],
  unlocked: [],
};

const setup = async () => {
  const repository = new MemoryRepository();
  await repository.initialize();
  await repository.updateSettings((current) => ({ ...current, weightMilestones: plan }));
  const weigh = (weightKg: number) =>
    repository.upsertHealthDailyRecords(
      Array.from({ length: 10 }, (_, index) => ({
        ...emptyHealthDailyRecord("renpho", addDays(TODAY, -index), "2026-12-31T12:00:00.000Z"),
        weightKg,
      })),
    );
  const updateSettings = vi.fn(repository.updateSettings.bind(repository));
  const hook = renderHook(
    (props: { healthRevision: number; allowStart: boolean }) =>
      useWeightRewards(repository, structuredClone(plan), {
        ...props,
        calendarDay: TODAY,
        updateSettings,
      }),
    { initialProps: { healthRevision: 0, allowStart: false } },
  );
  const won = async () => (await repository.getSettings()).weightMilestones?.unlocked ?? [];
  return { repository, weigh, updateSettings, won, ...hook };
};

describe("useWeightRewards", () => {
  it("saves a reward when new weigh-ins reach the milestone, once", async () => {
    const { weigh, updateSettings, won, rerender } = await setup();
    await weigh(79.5);
    expect(updateSettings).not.toHaveBeenCalled();
    rerender({ healthRevision: 0, allowStart: true });
    await waitFor(async () => expect(await won()).toHaveLength(1));
    // The hook still holds the plan from before: the stored one decides.
    rerender({ healthRevision: 1, allowStart: true });
    await waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(2));
    await updateSettings.mock.results[1].value;
    expect(await won()).toEqual([
      { weightKg: 79.5, reachedOn: "2026-12-25", reward: "Glace", claimedOn: null },
    ]);
  });

  it("does not read the history again when another setting is saved", async () => {
    const { repository, weigh, rerender } = await setup();
    await weigh(80);
    const read = vi.spyOn(repository, "listHealthDailyRecords");
    rerender({ healthRevision: 0, allowStart: true });
    expect(read).toHaveBeenCalledTimes(1);
    rerender({ healthRevision: 0, allowStart: true });
    expect(read).toHaveBeenCalledTimes(1);
    rerender({ healthRevision: 1, allowStart: true });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("writes nothing while the milestone is not reached", async () => {
    const { weigh, updateSettings, rerender } = await setup();
    await weigh(80);
    rerender({ healthRevision: 1, allowStart: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(updateSettings).not.toHaveBeenCalled();
  });
});
