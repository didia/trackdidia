import { createEmptyDailyEntry, resolveMetricValue, updateMetric } from "./daily-entry";
import { metricDefinitions } from "./definitions";
import { type HealthDailyRecord, type HealthSource, mergeHealthDay } from "./health";
import {
  applyHealthSuggestions,
  buildHealthSuggestions,
  copyHealthSuggestions,
  toDailyMetricValue,
} from "./health-suggestions";

const date = "2026-12-09";

const record = (
  source: HealthSource,
  overrides: Partial<HealthDailyRecord>,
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
  weightKg: null,
  sourceUpdatedAt: null,
  fetchedAt: "2026-12-09T08:00:00.000Z",
  ...overrides,
});

const day = (...records: HealthDailyRecord[]) => mergeHealthDay(date, records);

describe("buildHealthSuggestions", () => {
  it("maps steps, total calories and the sleep score, in whole units", () => {
    const suggestions = buildHealthSuggestions(
      day(
        record("oura", { sleepScore: 82.4 }),
        record("google_health", { steps: 8123, totalCalories: 2987.6, activeCalories: 640 }),
      ),
    );

    expect(suggestions).toEqual({
      marche: { value: 8123, source: "google_health", disagreement: false },
      depenseCalorique: { value: 2988, source: "google_health", disagreement: false },
      qualiteSommeil: { value: 82, source: "oura", disagreement: false },
    });
  });

  it("never uses active calories or sleep duration as a stand-in", () => {
    expect(
      buildHealthSuggestions(
        day(record("oura", { activeCalories: 500, sleepMinutes: 460, sleepEfficiency: 93 })),
      ),
    ).toEqual({});
  });

  it("keeps a real zero, skips nulls and no data", () => {
    expect(buildHealthSuggestions(day(record("oura", { steps: 0 })))).toEqual({
      marche: { value: 0, source: "oura", disagreement: false },
    });
    expect(buildHealthSuggestions(day(record("oura", {})))).toEqual({});
    expect(buildHealthSuggestions(null)).toEqual({});
  });

  it("carries the merge engine's disagreement flag", () => {
    const suggestions = buildHealthSuggestions(
      day(record("oura", { steps: 5000 }), record("google_health", { steps: 9000 })),
    );
    expect(suggestions.marche).toEqual({
      value: 9000,
      source: "google_health",
      disagreement: true,
    });
  });

  it("drops a value outside the metric's bounds instead of clamping it", () => {
    expect(buildHealthSuggestions(day(record("oura", { sleepScore: 140 })))).toEqual({});
    const definition = metricDefinitions.find((item) => item.key === "qualiteSommeil");
    expect(toDailyMetricValue(100.4, definition ?? {})).toBe(100);
    expect(toDailyMetricValue(Number.NaN, {})).toBeNull();
  });
});

describe("applyHealthSuggestions", () => {
  const steps = (value: number) => day(record("google_health", { steps: value }));

  it("fills only suggestions, and an explicit value still wins", () => {
    const empty = applyHealthSuggestions(createEmptyDailyEntry(date), steps(8000));
    expect(empty.metrics.marche).toBeNull();
    expect(resolveMetricValue(empty, "marche")).toBe(8000);

    const explicit = applyHealthSuggestions(
      updateMetric(createEmptyDailyEntry(date), "marche", 0),
      steps(8000),
    );
    expect(resolveMetricValue(explicit, "marche")).toBe(0);
    // Clearing the explicit value brings the suggestion back.
    expect(resolveMetricValue(updateMetric(explicit, "marche", null), "marche")).toBe(8000);
  });

  it("yields to an engine suggestion for the same metric", () => {
    const entry = { ...createEmptyDailyEntry(date), suggestedMetrics: { marche: 12 } };
    const next = applyHealthSuggestions(entry, steps(8000));
    expect(next.suggestedMetrics?.marche).toBe(12);
    expect(next.healthSuggestions).toBeUndefined();
  });

  it("replaces earlier health suggestions and leaves the engine ones", () => {
    const first = applyHealthSuggestions(
      { ...createEmptyDailyEntry(date), suggestedMetrics: { pomodoris: 3 } },
      steps(8000),
    );
    expect(applyHealthSuggestions(first, steps(9000)).suggestedMetrics).toEqual({
      pomodoris: 3,
      marche: 9000,
    });

    const cleared = applyHealthSuggestions(first, null);
    expect(cleared.suggestedMetrics).toEqual({ pomodoris: 3 });
    expect(cleared.healthSuggestions).toBeUndefined();
  });

  it("leaves an entry without health data, or of another date, untouched", () => {
    const entry = createEmptyDailyEntry(date);
    expect(applyHealthSuggestions(entry, null)).toBe(entry);
    const other = createEmptyDailyEntry("2026-12-08");
    expect(applyHealthSuggestions(other, steps(8000))).toBe(other);
  });

  it("copies fresh suggestions onto an unsaved edit without touching what was typed", () => {
    const local = updateMetric(createEmptyDailyEntry(date), "pushups", 20);
    local.morningIntention = "pas encore enregistrée";
    const fresh = applyHealthSuggestions(createEmptyDailyEntry(date), steps(8000));

    const next = copyHealthSuggestions(local, fresh);
    expect(next.metrics.pushups).toBe(20);
    expect(next.morningIntention).toBe("pas encore enregistrée");
    expect(resolveMetricValue(next, "marche")).toBe(8000);
  });
});
