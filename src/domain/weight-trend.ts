/**
 * Body weight by local day and its smoothed trend. Pure.
 *
 * The trend is the exponentially smoothed moving average of John Walker's "The Hacker's Diet":
 * `trend = previous + 0.1 * (weight - previous)`, starting at the first weight
 * (https://fourmilab.ch/hackdiet/e4/pencilpaper.html). Happy Scale publishes neither its formula nor
 * its coefficients (https://happyscale.com/support): its recommended method also looks at later
 * weigh-ins, so these figures are not meant to match it.
 */
import { addDays, atLocalNoon, isValidLocalDate } from "../lib/date";
import {
  type HealthDailyRecord,
  type HealthMergePreferences,
  type HealthSource,
  mergeHealthRange,
} from "./health";

/** Share of the gap between a weight and the trend that one day closes. */
export const WEIGHT_TREND_SMOOTHING = 0.1;
/** The weekly rate is read from the trend over this many days ending at the last weigh-in. */
export const WEIGHT_RATE_WINDOW_DAYS = 14;
/** Below this span, or under three weigh-ins, a weekly rate would be noise. */
export const WEIGHT_RATE_MIN_SPAN_DAYS = 7;
const WEIGHT_RATE_MIN_POINTS = 3;

export interface WeightPoint {
  /** Local calendar day, `YYYY-MM-DD`. */
  date: string;
  weightKg: number;
}

export interface WeightTrendPoint extends WeightPoint {
  trendKg: number;
}

const isUsableWeight = (value: number): boolean => Number.isFinite(value) && value > 0;

/** The day's weight is its lowest weigh-in (also Happy Scale's rule); `null` without a usable one. */
export const lowestWeight = (weights: readonly number[]): number | null => {
  const usable = weights.filter(isUsableWeight);
  return usable.length === 0 ? null : Math.min(...usable);
};

const daysBetween = (from: string, to: string): number =>
  Math.round((atLocalNoon(to).getTime() - atLocalNoon(from).getTime()) / 86_400_000);

/**
 * One trend point per day that has a weight, in date order whatever the input order.
 *
 * - First weight: the trend starts there.
 * - Several weights on one day: the lowest counts.
 * - Missing days: no point is invented. The next weight counts once per elapsed day, so after `n`
 *   days it closes `1 - 0.9^n` of the gap: after a long break the trend follows the new weight
 *   instead of staying near one from months ago. (The Hacker's Diet does not cover missed days.)
 * - Invalid dates and weights are ignored.
 */
export const buildWeightTrend = (points: readonly WeightPoint[]): WeightTrendPoint[] => {
  const byDate = new Map<string, number>();
  for (const { date, weightKg } of points) {
    if (!isValidLocalDate(date) || !isUsableWeight(weightKg)) continue;
    byDate.set(date, Math.min(weightKg, byDate.get(date) ?? weightKg));
  }
  const trend: WeightTrendPoint[] = [];
  for (const date of [...byDate.keys()].sort()) {
    const weightKg = byDate.get(date) as number;
    const previous = trend[trend.length - 1];
    const trendKg = previous
      ? weightKg +
        (previous.trendKg - weightKg) *
          (1 - WEIGHT_TREND_SMOOTHING) ** daysBetween(previous.date, date)
      : weightKg;
    trend.push({ date, weightKg, trendKg });
  }
  return trend;
};

/**
 * Kilograms per week: seven times the least-squares slope of the trend over the last
 * `WEIGHT_RATE_WINDOW_DAYS` days, as in The Hacker's Diet. `null` while there is too little to tell.
 */
export const weeklyWeightChange = (trend: readonly WeightTrendPoint[]): number | null => {
  const last = trend[trend.length - 1];
  if (!last) return null;
  const from = addDays(last.date, -(WEIGHT_RATE_WINDOW_DAYS - 1));
  const recent = trend.filter((point) => point.date >= from);
  const days = recent.map((point) => daysBetween(from, point.date));
  const span = days[days.length - 1] - days[0];
  if (recent.length < WEIGHT_RATE_MIN_POINTS || span < WEIGHT_RATE_MIN_SPAN_DAYS) return null;
  const meanDay = days.reduce((sum, day) => sum + day, 0) / days.length;
  const meanTrend = recent.reduce((sum, point) => sum + point.trendKg, 0) / recent.length;
  let covariance = 0;
  let variance = 0;
  recent.forEach((point, index) => {
    covariance += (days[index] - meanDay) * (point.trendKg - meanTrend);
    variance += (days[index] - meanDay) ** 2;
  });
  return (covariance / variance) * 7;
};

export interface MergedWeightPoint extends WeightPoint {
  source: HealthSource;
}

/** The merged weight of each day that has one. */
export const weightPointsFromRecords = (
  records: readonly HealthDailyRecord[],
  preferences?: HealthMergePreferences,
): MergedWeightPoint[] => {
  const weighed = records.filter((record) => record.weightKg !== null);
  if (weighed.length === 0) return [];
  const dates = weighed.map((record) => record.date).sort();
  return mergeHealthRange(weighed, dates[0], dates[dates.length - 1], preferences).flatMap(
    ({ date, metrics: { weight } }) =>
      weight.value !== null && weight.chosenSource
        ? [{ date, weightKg: weight.value, source: weight.chosenSource }]
        : [],
  );
};
