import { describe, expect, it } from "vitest";
import {
  CALORIES_DISAGREEMENT_RATIO,
  DEFAULT_HEALTH_MERGE_PREFERENCES,
  defaultHealthMergePreferences,
  type HealthDailyRecord,
  type HealthSource,
  isHealthLocalDate,
  mergeHealthDay,
  mergeHealthRange,
  normalizeHealthDailyRecord,
  normalizeHealthMergePreferences,
  relativeDifference,
  shouldReplaceHealthRecord,
  SLEEP_DISAGREEMENT_MINUTES,
  STEPS_DISAGREEMENT_RATIO,
} from "./health";

const DATE = "2026-12-01";

const record = (
  source: HealthSource,
  overrides: Partial<HealthDailyRecord> = {},
  date = DATE,
): HealthDailyRecord => ({
  source,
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
  sourceUpdatedAt: null,
  fetchedAt: "2026-12-02T08:00:00.000Z",
  ...overrides,
});

describe("defaults", () => {
  it("prefers Google Health for sleep duration/timing, steps and calories; Oura for the rest", () => {
    expect(DEFAULT_HEALTH_MERGE_PREFERENCES).toEqual({
      sleepDuration: ["google_health", "oura"],
      sleepTiming: ["google_health", "oura"],
      sleepStages: ["oura", "google_health"],
      sleepScore: ["oura", "google_health"],
      readinessScore: ["oura", "google_health"],
      hrv: ["oura", "google_health"],
      restingHeartRate: ["oura", "google_health"],
      steps: ["google_health", "oura"],
      activeCalories: ["google_health", "oura"],
      totalCalories: ["google_health", "oura"],
    });
  });

  it("exports the disagreement thresholds", () => {
    expect(SLEEP_DISAGREEMENT_MINUTES).toBe(30);
    expect(STEPS_DISAGREEMENT_RATIO).toBe(0.2);
    expect(CALORIES_DISAGREEMENT_RATIO).toBe(0.15);
  });

  it("returns a fresh mutable copy each call", () => {
    const a = defaultHealthMergePreferences();
    a.steps.reverse();
    expect(defaultHealthMergePreferences().steps).toEqual(["google_health", "oura"]);
  });
});

describe("normalizeHealthMergePreferences", () => {
  it("defaults everything for junk input", () => {
    for (const junk of [undefined, null, "x", 3, [], {}]) {
      expect(normalizeHealthMergePreferences(junk)).toEqual(defaultHealthMergePreferences());
    }
  });

  it("drops unknown sources and duplicates, keeps user order, appends omitted sources", () => {
    const result = normalizeHealthMergePreferences({
      steps: ["oura", "fitbit", "oura", 7],
      hrv: ["google_health", "oura"],
      unknownMetric: ["oura"],
    });
    expect(result.steps).toEqual(["oura", "google_health"]);
    expect(result.hrv).toEqual(["google_health", "oura"]);
    expect(result).not.toHaveProperty("unknownMetric");
    expect(result.sleepDuration).toEqual(["google_health", "oura"]);
  });

  it("falls back to the metric default when nothing valid remains or the entry is not an array", () => {
    const result = normalizeHealthMergePreferences({ steps: ["fitbit"], hrv: "oura" });
    expect(result.steps).toEqual(["google_health", "oura"]);
    expect(result.hrv).toEqual(["oura", "google_health"]);
  });

  it("is idempotent", () => {
    const once = normalizeHealthMergePreferences({ steps: ["oura"] });
    expect(normalizeHealthMergePreferences(once)).toEqual(once);
  });
});

describe("mergeHealthDay precedence and fallback", () => {
  it("picks the preferred source per metric", () => {
    const merged = mergeHealthDay(DATE, [
      record("oura", { sleepMinutes: 420, steps: 8000, hrvMs: 55, sleepScore: 80 }),
      record("google_health", { sleepMinutes: 440, steps: 8200, hrvMs: 60, sleepScore: 70 }),
    ]);
    expect(merged.date).toBe(DATE);
    expect(merged.metrics.sleepDuration).toMatchObject({
      value: 440,
      chosenSource: "google_health",
    });
    expect(merged.metrics.steps).toMatchObject({ value: 8200, chosenSource: "google_health" });
    expect(merged.metrics.hrv).toMatchObject({ value: 55, chosenSource: "oura" });
    expect(merged.metrics.sleepScore).toMatchObject({ value: 80, chosenSource: "oura" });
  });

  it("falls back down the list when the preferred source has no value", () => {
    const merged = mergeHealthDay(DATE, [
      record("oura", { sleepMinutes: 400, steps: 5000 }),
      record("google_health", { sleepMinutes: null, steps: null, hrvMs: 48 }),
    ]);
    expect(merged.metrics.sleepDuration).toMatchObject({ value: 400, chosenSource: "oura" });
    expect(merged.metrics.steps).toMatchObject({ value: 5000, chosenSource: "oura" });
    expect(merged.metrics.hrv).toMatchObject({ value: 48, chosenSource: "google_health" });
  });

  it("treats zero as a value, not as missing", () => {
    const merged = mergeHealthDay(DATE, [
      record("oura", { steps: 5000 }),
      record("google_health", { steps: 0 }),
    ]);
    expect(merged.metrics.steps.value).toBe(0);
    expect(merged.metrics.steps.chosenSource).toBe("google_health");
  });

  it("returns null value and source when no source has the metric", () => {
    const merged = mergeHealthDay(DATE, [record("oura")]);
    expect(merged.metrics.steps).toEqual({
      value: null,
      chosenSource: null,
      alternatives: [],
      disagreement: false,
    });
    expect(mergeHealthDay(DATE, []).metrics.sleepDuration.value).toBeNull();
  });

  it("honors custom preferences", () => {
    const preferences = normalizeHealthMergePreferences({
      sleepDuration: ["oura", "google_health"],
    });
    const merged = mergeHealthDay(
      DATE,
      [record("oura", { sleepMinutes: 400 }), record("google_health", { sleepMinutes: 440 })],
      preferences,
    );
    expect(merged.metrics.sleepDuration).toMatchObject({ value: 400, chosenSource: "oura" });
  });

  it("normalizes unvalidated preferences it is handed", () => {
    const merged = mergeHealthDay(DATE, [record("oura", { steps: 10 })], {
      steps: ["fitbit"],
    } as never);
    expect(merged.metrics.steps.chosenSource).toBe("oura");
  });

  it("ignores records of another date and does not mutate inputs", () => {
    const input = [
      record("oura", { steps: 1 }, "2026-11-30"),
      record("google_health", { steps: 2 }),
    ];
    const copy = structuredClone(input);
    const merged = mergeHealthDay(DATE, input);
    expect(merged.metrics.steps).toMatchObject({ value: 2, chosenSource: "google_health" });
    expect(merged.metrics.steps.alternatives).toEqual([]);
    expect(input).toEqual(copy);
  });

  it("merges sleep timing and stages as units, only when complete", () => {
    const stages = { deepMin: 80, remMin: 90, lightMin: 220, awakeMin: 20 };
    const merged = mergeHealthDay(DATE, [
      record("oura", {
        sleepStart: "2026-11-30T23:10:00.000Z",
        sleepEnd: "2026-12-01T06:50:00.000Z",
        sleepStages: stages,
      }),
      record("google_health", { sleepStart: "2026-11-30T23:00:00.000Z", sleepEnd: null }),
    ]);
    expect(merged.metrics.sleepTiming).toMatchObject({
      value: { start: "2026-11-30T23:10:00.000Z", end: "2026-12-01T06:50:00.000Z" },
      chosenSource: "oura",
    });
    expect(merged.metrics.sleepStages).toMatchObject({ value: stages, chosenSource: "oura" });
  });
});

describe("mergeHealthDay alternatives and disagreement", () => {
  it("lists the other sources' values and flags sleep differing by 30 minutes or more", () => {
    const merged = mergeHealthDay(DATE, [
      record("oura", { sleepMinutes: 400 }),
      record("google_health", { sleepMinutes: 430 }),
    ]);
    expect(merged.metrics.sleepDuration.alternatives).toEqual([{ source: "oura", value: 400 }]);
    expect(merged.metrics.sleepDuration.disagreement).toBe(true);
  });

  it("does not flag sleep differing by less than 30 minutes", () => {
    const merged = mergeHealthDay(DATE, [
      record("oura", { sleepMinutes: 401 }),
      record("google_health", { sleepMinutes: 430 }),
    ]);
    expect(merged.metrics.sleepDuration.disagreement).toBe(false);
  });

  it("flags steps differing by 20% or more (relative to the larger)", () => {
    const flagged = mergeHealthDay(DATE, [
      record("oura", { steps: 8000 }),
      record("google_health", { steps: 10000 }),
    ]);
    expect(flagged.metrics.steps.disagreement).toBe(true);
    const calm = mergeHealthDay(DATE, [
      record("oura", { steps: 8100 }),
      record("google_health", { steps: 10000 }),
    ]);
    expect(calm.metrics.steps.disagreement).toBe(false);
  });

  it("flags calories at 15% for both active and total", () => {
    const merged = mergeHealthDay(DATE, [
      record("oura", { activeCalories: 850, totalCalories: 2300 }),
      record("google_health", { activeCalories: 1000, totalCalories: 2400 }),
    ]);
    expect(merged.metrics.activeCalories.disagreement).toBe(true);
    expect(merged.metrics.totalCalories.disagreement).toBe(false);
  });

  it("never flags metrics without a threshold and never with a single source", () => {
    const merged = mergeHealthDay(DATE, [
      record("oura", { hrvMs: 20, sleepMinutes: 100 }),
      record("google_health", { hrvMs: 90 }),
    ]);
    expect(merged.metrics.hrv.disagreement).toBe(false);
    expect(merged.metrics.hrv.alternatives).toEqual([{ source: "google_health", value: 90 }]);
    expect(merged.metrics.sleepDuration.alternatives).toEqual([]);
    expect(merged.metrics.sleepDuration.disagreement).toBe(false);
  });

  it("computes relative difference safely", () => {
    expect(relativeDifference(0, 0)).toBe(0);
    expect(relativeDifference(80, 100)).toBeCloseTo(0.2);
  });
});

describe("mergeHealthRange", () => {
  it("merges each date with records inside the inclusive range, ascending", () => {
    const merged = mergeHealthRange(
      [
        record("oura", { steps: 3 }, "2026-12-03"),
        record("google_health", { steps: 1 }, "2026-12-01"),
        record("oura", { steps: 2 }, "2026-12-01"),
        record("oura", { steps: 9 }, "2026-11-30"),
        record("oura", { steps: 9 }, "2026-12-04"),
      ],
      "2026-12-01",
      "2026-12-03",
    );
    expect(merged.map((day) => day.date)).toEqual(["2026-12-01", "2026-12-03"]);
    expect(merged[0].metrics.steps).toMatchObject({ value: 1, chosenSource: "google_health" });
    expect(merged[1].metrics.steps).toMatchObject({ value: 3, chosenSource: "oura" });
  });

  it("returns an empty array for an empty range", () => {
    expect(mergeHealthRange([], "2026-12-01", "2026-12-07")).toEqual([]);
  });
});

describe("record normalization", () => {
  it("validates dates", () => {
    expect(isHealthLocalDate("2026-02-28")).toBe(true);
    expect(isHealthLocalDate("2026-02-30")).toBe(false);
    expect(isHealthLocalDate("2026-2-3")).toBe(false);
    expect(isHealthLocalDate(20260101)).toBe(false);
  });

  it("rejects unknown sources, bad dates and bad fetchedAt", () => {
    expect(() => normalizeHealthDailyRecord(record("fitbit" as never))).toThrow(/source/);
    expect(() => normalizeHealthDailyRecord(record("oura", {}, "2026-13-01"))).toThrow(/date/);
    expect(() => normalizeHealthDailyRecord(record("oura", { fetchedAt: "nope" }))).toThrow(
      /fetchedAt/,
    );
  });

  it("nulls invalid numbers, keeps stages all-or-nothing and the sleep period both-or-neither", () => {
    const normalized = normalizeHealthDailyRecord(
      record("oura", {
        steps: -1,
        hrvMs: Number.NaN,
        sleepMinutes: 400,
        sleepStart: "2026-11-30T23:00:00.000Z",
        sleepEnd: null,
        sleepStages: { deepMin: 1, remMin: 2, lightMin: 3, awakeMin: Number.NaN },
        fetchedAt: "2026-12-02T09:00:00+01:00",
      }),
    );
    expect(normalized.steps).toBeNull();
    expect(normalized.hrvMs).toBeNull();
    expect(normalized.sleepMinutes).toBe(400);
    expect(normalized.sleepStart).toBeNull();
    expect(normalized.sleepStages).toBeNull();
    expect(normalized.fetchedAt).toBe("2026-12-02T08:00:00.000Z");
  });

  it("replaces unless the stored row is newer", () => {
    const stored = { fetchedAt: "2026-12-02T08:00:00.000Z" };
    expect(shouldReplaceHealthRecord(null, stored)).toBe(true);
    expect(shouldReplaceHealthRecord(stored, { fetchedAt: "2026-12-02T08:00:00.000Z" })).toBe(true);
    expect(shouldReplaceHealthRecord(stored, { fetchedAt: "2026-12-02T09:00:00.000Z" })).toBe(true);
    expect(shouldReplaceHealthRecord(stored, { fetchedAt: "2026-12-02T07:00:00.000Z" })).toBe(
      false,
    );
  });
});
