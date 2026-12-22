import { describe, expect, it } from "vitest";
import type { WeeklyReviewSummary } from "./types";
import { buildWeeklyScorecard } from "./weekly-scorecard";

const week = (overrides: Partial<WeeklyReviewSummary>) =>
  ({
    days: [],
    sleepAverage: 80,
    sleepQuality: 80,
    respectTrc: 50,
    screenTimeTotalMinutes: 0,
    phoneScreenTime: 0,
    pomodorisTotal: 0,
    pomodoris: 0,
    calorieAverage: 0,
    physicalActivity: 0,
    disciplineAverage: 0.5,
    discipline: 50,
    tasksAddedTotal: 0,
    tasksCompletedTotal: 0,
    tasksCompletionRate: 0,
    ...overrides,
  }) as WeeklyReviewSummary;

describe("buildWeeklyScorecard", () => {
  it("compares each axis with the week before", () => {
    const card = buildWeeklyScorecard(week({ sleepQuality: 84 }), week({}));

    expect(card.sleep).toEqual({ score: 84, change: 4 });
  });

  it("leaves unmeasured axes and missing comparisons empty", () => {
    const card = buildWeeklyScorecard(week({ pomodorisTotal: 10, pomodoris: 18 }), week({}));

    expect(card.focusTime).toEqual({ score: 18, change: null });
    expect(card.physicalActivity).toEqual({ score: null, change: null });
    expect(buildWeeklyScorecard(week({}), null).sleep.change).toBeNull();
  });
});
