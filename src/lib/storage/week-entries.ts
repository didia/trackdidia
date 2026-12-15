import { createEmptyDailyEntry } from "../../domain/daily-entry";
import type { DailyEntry } from "../../domain/types";
import { buildWeekDates, listWeekDates } from "../../domain/weekly-review";
import { withHealthSuggestions } from "./health-days";
import type { AppRepository } from "./repository";

/**
 * Loads the seven decorated daily entries of a week (suggested pomodoro, task and health metrics
 * applied), filling days with no entry row with an empty entry.
 *
 * Repository entry reads are all decorated, so this stays a per-day `getDailyEntry` read; a day
 * with no row falls back to an empty entry that carries only its health suggestions.
 */
export const loadDecoratedWeekEntries = async (
  repository: AppRepository,
  weekStartDate: string,
): Promise<DailyEntry[]> => {
  const weekDates = listWeekDates(buildWeekDates(weekStartDate));
  const rows = await Promise.all(weekDates.map((date) => repository.getDailyEntry(date)));
  const missing = await withHealthSuggestions(
    repository,
    weekDates.filter((_, index) => !rows[index]).map((date) => createEmptyDailyEntry(date)),
  );
  const byDate = new Map(missing.map((entry) => [entry.date, entry] as const));
  return weekDates.map(
    (date, index) => rows[index] ?? byDate.get(date) ?? createEmptyDailyEntry(date),
  );
};
