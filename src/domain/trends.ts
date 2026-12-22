import { computeAnsweredDisciplineScore, resolveMetricValue } from "./daily-entry";
import type { DailyEntry } from "./types";
import { addDays, getWeekStartSunday } from "../lib/date";

export const TREND_WEEKS = 8;

export type TrendKey = "sleep" | "screen" | "focus" | "discipline";

export interface TrendPoint {
  weekStartDate: string;
  /** Null when the week holds nothing to measure: a gap, not a zero. */
  value: number | null;
}

export type Trends = Record<TrendKey, TrendPoint[]>;

const average = (values: number[]): number | null =>
  values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length;

const present = (values: (number | null)[]): number[] =>
  values.filter((value): value is number => value !== null);

/** First day of the `TREND_WEEKS` weeks ending with the week that holds `endDate`. */
export const trendsStartDate = (endDate: string): string =>
  addDays(getWeekStartSunday(endDate), -7 * (TREND_WEEKS - 1));

export const buildTrends = (entries: readonly DailyEntry[], endDate: string): Trends => {
  const first = trendsStartDate(endDate);
  const weeks = Array.from({ length: TREND_WEEKS }, (_, index) => {
    const start = addDays(first, index * 7);
    const end = addDays(start, 6);
    return { start, days: entries.filter((entry) => entry.date >= start && entry.date <= end) };
  });
  const series = (measure: (days: DailyEntry[]) => number | null): TrendPoint[] =>
    weeks.map((week) => ({ weekStartDate: week.start, value: measure(week.days) }));

  return {
    sleep: series((days) =>
      average(present(days.map((day) => resolveMetricValue(day, "qualiteSommeil")))),
    ),
    screen: series((days) =>
      average(present(days.map((day) => resolveMetricValue(day, "tempsEcranTelephone")))),
    ),
    focus: series((days) => {
      const values = present(days.map((day) => resolveMetricValue(day, "pomodoris")));
      return values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0);
    }),
    discipline: series((days) => average(present(days.map(computeAnsweredDisciplineScore)))),
  };
};
