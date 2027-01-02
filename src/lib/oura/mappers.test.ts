import { describe, expect, it } from "vitest";
import { normalizeHealthDailyRecord } from "../../domain/health";
import { mapOuraAccountEmail, mapOuraToDailyRecords, pickMainSleepPeriods } from "./mappers";

const FETCHED_AT = "2026-03-10T08:00:00.000Z";

// Synthetic items shaped like the Oura v2 docs (unused fields omitted).
const longSleep = (overrides: Record<string, unknown> = {}) => ({
  id: "sleep-1",
  day: "2026-03-09",
  type: "long_sleep",
  bedtime_start: "2026-03-08T23:10:00+01:00",
  bedtime_end: "2026-03-09T07:05:00+01:00",
  total_sleep_duration: 26_400,
  time_in_bed: 28_500,
  deep_sleep_duration: 4_800,
  rem_sleep_duration: 6_000,
  light_sleep_duration: 15_600,
  awake_time: 2_100,
  efficiency: 91,
  average_hrv: 54,
  lowest_heart_rate: 48,
  average_heart_rate: 55.2,
  ...overrides,
});

const collections = (overrides: Partial<Parameters<typeof mapOuraToDailyRecords>[0]> = {}) => ({
  dailySleep: [
    { id: "ds-1", day: "2026-03-09", score: 82, timestamp: "2026-03-09T00:00:00+01:00" },
  ],
  sleep: [longSleep()],
  dailyReadiness: [{ id: "dr-1", day: "2026-03-09", score: 77 }],
  dailyActivity: [
    { id: "da-1", day: "2026-03-09", steps: 8421, active_calories: 412, total_calories: 2385 },
  ],
  ...overrides,
});

describe("mapOuraToDailyRecords", () => {
  it("groups the four endpoints into one record per day", () => {
    const records = mapOuraToDailyRecords(collections(), { fetchedAt: FETCHED_AT });
    expect(records).toEqual([
      {
        source: "oura",
        date: "2026-03-09",
        sleepMinutes: 440,
        sleepStart: "2026-03-08T22:10:00.000Z",
        sleepEnd: "2026-03-09T06:05:00.000Z",
        sleepStages: { deepMin: 80, remMin: 100, lightMin: 260, awakeMin: 35 },
        sleepEfficiency: 91,
        sleepScore: 82,
        readinessScore: 77,
        hrvMs: 54,
        restingHeartRate: 48,
        steps: 8421,
        activeCalories: 412,
        totalCalories: 2385,
        weightKg: null,
        sourceUpdatedAt: null,
        fetchedAt: FETCHED_AT,
      },
    ]);
    // The domain accepts the record unchanged.
    expect(normalizeHealthDailyRecord(records[0])).toEqual(records[0]);
  });

  it("keeps Oura's `day` as the date instead of re-deriving it from a UTC timestamp", () => {
    // 23:30 local on the 8th is 22:30Z on the 8th, but a wake-up at 00:20+14:00 is the 7th in UTC.
    const records = mapOuraToDailyRecords(
      collections({
        sleep: [
          longSleep({
            day: "2026-03-09",
            bedtime_start: "2026-03-09T00:20:00+14:00",
            bedtime_end: "2026-03-09T07:00:00+14:00",
          }),
        ],
        dailySleep: [],
        dailyReadiness: [],
        dailyActivity: [],
      }),
      { fetchedAt: FETCHED_AT },
    );
    expect(records.map((record) => record.date)).toEqual(["2026-03-09"]);
  });

  it("uses nulls for missing fields and all-or-nothing stages", () => {
    const records = mapOuraToDailyRecords(
      collections({
        sleep: [
          longSleep({
            deep_sleep_duration: null,
            average_hrv: null,
            lowest_heart_rate: undefined,
            efficiency: null,
          }),
        ],
        dailySleep: [{ day: "2026-03-09", score: null }],
        dailyReadiness: [],
        dailyActivity: [{ day: "2026-03-09", steps: null, active_calories: 10 }],
      }),
      { fetchedAt: FETCHED_AT },
    );
    expect(records[0]).toMatchObject({
      sleepMinutes: 440,
      sleepStages: null,
      hrvMs: null,
      restingHeartRate: null,
      sleepEfficiency: null,
      sleepScore: null,
      readinessScore: null,
      steps: null,
      activeCalories: 10,
      totalCalories: null,
    });
  });

  it("ignores naps, rests and deleted periods", () => {
    const records = mapOuraToDailyRecords(
      collections({
        sleep: [
          longSleep({ id: "nap", type: "sleep", total_sleep_duration: 90_000 }),
          longSleep({ id: "late", type: "late_nap", total_sleep_duration: 90_000 }),
          longSleep({ id: "rest", type: "rest", total_sleep_duration: 90_000 }),
          longSleep({ id: "del", type: "deleted", total_sleep_duration: 90_000 }),
        ],
        dailySleep: [],
        dailyReadiness: [],
        dailyActivity: [],
      }),
      { fetchedAt: FETCHED_AT },
    );
    expect(records).toEqual([]);
  });

  it("picks the main long sleep deterministically whatever the order", () => {
    const short = longSleep({ id: "a", total_sleep_duration: 12_000, average_hrv: 10 });
    const long = longSleep({ id: "b", total_sleep_duration: 27_000, average_hrv: 60 });
    const tieEarly = longSleep({
      id: "c",
      total_sleep_duration: 27_000,
      bedtime_start: "2026-03-08T21:00:00+01:00",
      average_hrv: 20,
    });
    const orders = [
      [short, long, tieEarly],
      [tieEarly, long, short],
      [long, tieEarly, short],
    ];
    for (const items of orders) {
      expect(pickMainSleepPeriods(items).get("2026-03-09")?.hrvMs).toBe(60);
    }
  });

  it("drops days outside the requested range and days without any metric", () => {
    const records = mapOuraToDailyRecords(
      collections({
        dailySleep: [
          { day: "2026-03-08", score: 70 },
          { day: "2026-03-09", score: 82 },
          { day: "2026-03-10", score: 90 },
          { day: "2026-03-07", score: null },
        ],
        sleep: [],
        dailyReadiness: [],
        dailyActivity: [],
      }),
      { from: "2026-03-08", to: "2026-03-09", fetchedAt: FETCHED_AT },
    );
    expect(records.map((record) => record.date)).toEqual(["2026-03-08", "2026-03-09"]);
  });

  it("skips malformed items and negative values instead of throwing", () => {
    const records = mapOuraToDailyRecords(
      {
        dailySleep: [null, "x", { day: "not-a-date", score: 80 }, { day: "2026-03-09", score: -4 }],
        sleep: [{ type: "long_sleep" }, 42],
        dailyReadiness: [{ day: "2026-03-09", score: 60 }],
        dailyActivity: [{ day: "2026-03-09", steps: Number.NaN }],
      },
      { fetchedAt: FETCHED_AT },
    );
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ sleepScore: null, readinessScore: 60, steps: null });
  });

  it("keeps a real score when several documents exist for a day", () => {
    const records = mapOuraToDailyRecords(
      collections({
        dailySleep: [
          { day: "2026-03-09", score: 82 },
          { day: "2026-03-09", score: null },
        ],
      }),
      { fetchedAt: FETCHED_AT },
    );
    expect(records[0].sleepScore).toBe(82);
  });

  it("rounds seconds to whole minutes", () => {
    const records = mapOuraToDailyRecords(
      collections({ sleep: [longSleep({ total_sleep_duration: 26_429 })] }),
      { fetchedAt: FETCHED_AT },
    );
    expect(records[0].sleepMinutes).toBe(440);
  });
});

describe("mapOuraAccountEmail", () => {
  it("returns the e-mail only when present", () => {
    expect(mapOuraAccountEmail({ id: "u1", email: "person@example.test" })).toBe(
      "person@example.test",
    );
    expect(mapOuraAccountEmail({ id: "u1", email: null })).toBeNull();
    expect(mapOuraAccountEmail(null)).toBeNull();
  });
});
