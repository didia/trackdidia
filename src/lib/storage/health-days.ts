import {
  HEALTH_FULL_HISTORY_FROM,
  mergeHealthRange,
  type HealthDailyRecord,
  type HealthMergePreferences,
  type MergedHealthDay,
} from "../../domain/health";
import { applyHealthSuggestions } from "../../domain/health-suggestions";
import type { DailyEntry } from "../../domain/types";
import {
  buildWeightTrend,
  WEIGHT_TREND_REACH_DAYS,
  weightPointsFromRecords,
  type WeightTrendPoint,
} from "../../domain/weight-trend";
import { addDays } from "../date";
import { logDebug } from "../debug";

export interface HealthDaysReader {
  listHealthDailyRecords(range: { from: string; to: string }): Promise<HealthDailyRecord[]>;
  getHealthMergePreferences(): Promise<HealthMergePreferences>;
}

/**
 * Merged health data, by local date, for the span covering `dates`. Never rejects: a failed read
 * only means no health suggestions, never a failed daily read.
 */
export const loadHealthDays = async (
  reader: HealthDaysReader,
  dates: readonly string[],
): Promise<Map<string, MergedHealthDay>> => {
  if (dates.length === 0) {
    return new Map();
  }
  const sorted = [...dates].sort();
  const from = sorted[0] as string;
  const to = sorted[sorted.length - 1] as string;
  try {
    const records = await reader.listHealthDailyRecords({ from, to });
    if (records.length === 0) {
      return new Map();
    }
    const preferences = await reader.getHealthMergePreferences();
    return new Map(
      mergeHealthRange(records, from, to, preferences).map((day) => [day.date, day] as const),
    );
  } catch {
    logDebug("error", "health.suggestions", "Lecture des donnees sante impossible");
    return new Map();
  }
};

/**
 * The smoothed weight up to `to`. A day's trend also depends on the weigh-ins after it, so the days
 * that can still move it are read too, as on the weight page. Never rejects, like `loadHealthDays`: without it a goal bound to it has no value.
 */
export const loadWeightTrend = async (
  reader: HealthDaysReader,
  to: string,
): Promise<WeightTrendPoint[]> => {
  try {
    const records = await reader.listHealthDailyRecords({
      from: HEALTH_FULL_HISTORY_FROM,
      // The reach itself, then the longest gap to the weigh-in that fills its last day.
      to: addDays(to, 2 * WEIGHT_TREND_REACH_DAYS),
    });
    if (!records.some((record) => record.weightKg !== null)) return [];
    const points = weightPointsFromRecords(records, await reader.getHealthMergePreferences());
    return buildWeightTrend(points).filter((point) => point.date <= to);
  } catch {
    logDebug("error", "health.weight", "Lecture du poids impossible");
    return [];
  }
};

/**
 * For entries synthesized outside the repository (a day with no row): the repository's own reads
 * are already decorated.
 */
export const withHealthSuggestions = async (
  reader: HealthDaysReader,
  entries: DailyEntry[],
): Promise<DailyEntry[]> => {
  const days = await loadHealthDays(
    reader,
    entries.map((entry) => entry.date),
  );
  return entries.map((entry) => applyHealthSuggestions(entry, days.get(entry.date)));
};
