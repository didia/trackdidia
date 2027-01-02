/**
 * Turns merged health days into SUGGESTED daily metric values. Pure, no I/O. Suggestions sit
 * beside the GTD/Pomodoro ones in `DailyEntry.suggestedMetrics` (never in `metrics`, never
 * persisted), so `resolveMetricValue` keeps an explicit value on top. Precedence per metric:
 * explicit value, then a GTD/Pomodoro suggestion, then a health suggestion.
 */
import { cloneEntry } from "./daily-entry";
import { metricDefinitions, type MetricDefinition } from "./definitions";
import type { HealthMetric, HealthSource, MergedHealthDay } from "./health";
import type { DailyEntry, HealthSuggestionProvenance, MetricKey } from "./types";

export const HEALTH_SOURCE_LABELS: Readonly<Record<HealthSource, string>> = {
  oura: "Oura",
  google_health: "Google Health",
  renpho: "RENPHO",
};

/**
 * The only daily metrics a health value can fill, each with a matching unit: steps, total
 * expenditure in kcal (the app's calorie target is a total, not an active-only, figure) and the
 * 0..100 sleep score. Other health values have no daily metric.
 */
export const HEALTH_METRIC_MAPPINGS = [
  { key: "marche", healthMetric: "steps" },
  { key: "depenseCalorique", healthMetric: "totalCalories" },
  { key: "qualiteSommeil", healthMetric: "sleepScore" },
] as const satisfies readonly { key: MetricKey; healthMetric: HealthMetric }[];

export interface HealthSuggestion extends HealthSuggestionProvenance {
  value: number;
}

export type HealthSuggestions = Partial<Record<MetricKey, HealthSuggestion>>;

/** Whole units only; a value outside the metric's bounds is dropped, not clamped. */
export const toDailyMetricValue = (
  value: number,
  definition: Pick<MetricDefinition, "min" | "max">,
): number | null => {
  if (!Number.isFinite(value)) {
    return null;
  }
  const rounded = Math.round(value);
  if (definition.min !== undefined && rounded < definition.min) {
    return null;
  }
  if (definition.max !== undefined && rounded > definition.max) {
    return null;
  }
  return rounded;
};

export const buildHealthSuggestions = (
  day: MergedHealthDay | null | undefined,
  definitions: readonly MetricDefinition[] = metricDefinitions,
): HealthSuggestions => {
  const suggestions: HealthSuggestions = {};
  if (!day) {
    return suggestions;
  }
  for (const { key, healthMetric } of HEALTH_METRIC_MAPPINGS) {
    const definition = definitions.find((item) => item.key === key);
    const merged = day.metrics[healthMetric];
    if (!definition || merged.value === null || merged.chosenSource === null) {
      continue;
    }
    const value = toDailyMetricValue(merged.value, definition);
    if (value === null) {
      continue;
    }
    suggestions[key] = { value, source: merged.chosenSource, disagreement: merged.disagreement };
  }
  return suggestions;
};

/**
 * Replaces whatever health suggestions the entry carried. Returns the same object when there was
 * none before and there is none now, so entries without health data are left untouched.
 */
const replaceHealthSuggestions = (entry: DailyEntry, next: HealthSuggestions): DailyEntry => {
  const previousKeys = Object.keys(entry.healthSuggestions ?? {}) as MetricKey[];
  if (previousKeys.length === 0 && Object.keys(next).length === 0) {
    return entry;
  }

  const suggestedMetrics = { ...entry.suggestedMetrics };
  for (const key of previousKeys) {
    delete suggestedMetrics[key];
  }

  const provenance: Partial<Record<MetricKey, HealthSuggestionProvenance>> = {};
  for (const [key, suggestion] of Object.entries(next) as [MetricKey, HealthSuggestion][]) {
    const engineValue = suggestedMetrics[key];
    if (engineValue !== undefined && engineValue !== null) {
      continue;
    }
    suggestedMetrics[key] = suggestion.value;
    provenance[key] = { source: suggestion.source, disagreement: suggestion.disagreement };
  }

  return {
    ...cloneEntry(entry),
    suggestedMetrics,
    healthSuggestions: Object.keys(provenance).length > 0 ? provenance : undefined,
  };
};

/** Attaches the day's health suggestions. A `day` of another date counts as no data. */
export const applyHealthSuggestions = (
  entry: DailyEntry,
  day: MergedHealthDay | null | undefined,
): DailyEntry =>
  replaceHealthSuggestions(entry, buildHealthSuggestions(day?.date === entry.date ? day : null));

/**
 * Gives `target` (a local, unsaved edit) the health suggestions of `fresh` (a new read of the
 * same date) without touching anything the user typed.
 */
export const copyHealthSuggestions = (target: DailyEntry, fresh: DailyEntry): DailyEntry => {
  const next: HealthSuggestions = {};
  for (const [key, provenance] of Object.entries(fresh.healthSuggestions ?? {}) as [
    MetricKey,
    HealthSuggestionProvenance,
  ][]) {
    const value = fresh.suggestedMetrics?.[key];
    if (value !== undefined && value !== null) {
      next[key] = { ...provenance, value };
    }
  }
  return replaceHealthSuggestions(target, next);
};
