import {
  mergeHealthRange,
  type HealthDailyRecord,
  type HealthMergePreferences,
  type MergedHealthDay,
} from "../../domain/health";
import { applyHealthSuggestions } from "../../domain/health-suggestions";
import type { DailyEntry } from "../../domain/types";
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
