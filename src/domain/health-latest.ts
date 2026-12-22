/** The last value of each health metric and how old it is. Pure. */
import { atLocalNoon } from "../lib/date";
import {
  HEALTH_METRICS,
  type HealthDailyRecord,
  type HealthMergePreferences,
  type HealthMetric,
  type HealthSource,
  mergeHealthRange,
} from "./health";

export interface LatestHealthValue {
  metric: HealthMetric;
  /** Null when no day of the window has it. */
  latest: { value: unknown; source: HealthSource; date: string; ageDays: number } | null;
}

export const latestHealthValues = (
  records: readonly HealthDailyRecord[],
  from: string,
  today: string,
  preferences: HealthMergePreferences,
): LatestHealthValue[] => {
  const days = mergeHealthRange(records, from, today, preferences).reverse();
  return HEALTH_METRICS.map((metric) => {
    const day = days.find((candidate) => candidate.metrics[metric].value !== null);
    const merged = day?.metrics[metric];
    return {
      metric,
      latest:
        day && merged?.chosenSource
          ? {
              value: merged.value,
              source: merged.chosenSource,
              date: day.date,
              ageDays: Math.round(
                (atLocalNoon(today).getTime() - atLocalNoon(day.date).getTime()) / 86_400_000,
              ),
            }
          : null,
    };
  });
};
