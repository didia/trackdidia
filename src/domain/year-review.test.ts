import { createEmptyDailyEntry, updateMetric, updatePrinciple } from "./daily-entry";
import type { Task } from "./types";
import { buildYearSummary, defaultReviewYear } from "./year-review";

describe("year review", () => {
  it("reviews the year just ended in January, the current one otherwise", () => {
    expect(defaultReviewYear("2027-01-15")).toBe(2026);
    expect(defaultReviewYear("2026-12-22")).toBe(2026);
  });

  it("adds up only the reviewed year", () => {
    let day = createEmptyDailyEntry("2026-05-02");
    day = updateMetric(day, "pomodoris", 4);
    day = updatePrinciple(day, "priereDuMatin", true);
    day = updatePrinciple(day, "ecriture", false);
    const other = updateMetric(createEmptyDailyEntry("2025-05-02"), "pomodoris", 9);
    const done = [{ completedAt: "2026-03-01T12:00:00.000Z" }, { completedAt: null }] as Task[];

    expect(buildYearSummary(2026, [day, other], done)).toMatchObject({
      daysTracked: 1,
      daysClosed: 0,
      pomodoris: 4,
      tasksCompleted: 1,
      discipline: 0.5,
    });
  });

  it("says nothing about discipline when nothing was answered", () => {
    expect(buildYearSummary(2026, [createEmptyDailyEntry("2026-01-01")], []).discipline).toBeNull();
  });
});
