import { defaultHealthMergePreferences, type HealthDailyRecord } from "./health";
import { latestHealthValues } from "./health-latest";

const record = (date: string, overrides: Partial<HealthDailyRecord>): HealthDailyRecord => ({
  source: "oura",
  date,
  sleepMinutes: null,
  sleepStart: null,
  sleepEnd: null,
  sleepStages: null,
  sleepEfficiency: null,
  sleepScore: null,
  readinessScore: null,
  hrvMs: null,
  restingHeartRate: null,
  steps: null,
  activeCalories: null,
  totalCalories: null,
  weightKg: null,
  sourceUpdatedAt: null,
  fetchedAt: `${date}T12:00:00.000Z`,
  ...overrides,
});

describe("latestHealthValues", () => {
  it("gives each metric its own last day and age", () => {
    const values = latestHealthValues(
      [
        record("2026-03-07", { steps: 100, sleepMinutes: 400 }),
        record("2026-03-10", { steps: 200 }),
      ],
      "2026-03-01",
      "2026-03-10",
      defaultHealthMergePreferences(),
    );
    const of = (metric: string) => values.find((value) => value.metric === metric)?.latest;

    expect(of("steps")).toMatchObject({ value: 200, ageDays: 0, source: "oura" });
    expect(of("sleepDuration")).toMatchObject({ value: 400, ageDays: 3, date: "2026-03-07" });
    expect(of("hrv")).toBeNull();
  });
});
