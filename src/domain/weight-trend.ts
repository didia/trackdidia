/**
 * Body weight by local day and its smoothed trend. Pure.
 *
 * The trend and the weekly rate follow Happy Scale's recommended smoothing. Happy Scale publishes no
 * formula (https://happyscale.com/support only says that it uses past and later weigh-ins): this one
 * was inferred from figures shown by the app, so it is a close match and not its code.
 */
import { atLocalNoon, isValidLocalDate } from "../lib/date";
import {
  type HealthDailyRecord,
  type HealthMergePreferences,
  type HealthSource,
  mergeHealthRange,
} from "./health";

/** Share of the gap between a weight and the average that one day closes. */
export const WEIGHT_TREND_SMOOTHING = 0.1;
/** Days read on each side of a day. A longer break between two weigh-ins starts a new trend. */
export const WEIGHT_TREND_REACH_DAYS = 30;
/**
 * Days read on each side of the newest days. Later days that do not exist yet are read on a straight
 * line through this many days and the newest one.
 */
export const WEIGHT_TREND_MIN_REACH_DAYS = 14;
/** The weekly rate compares the trend with the one this many days earlier. */
export const WEIGHT_RATE_WINDOW_DAYS = 14;

export interface WeightPoint {
  /** Local calendar day, `YYYY-MM-DD`. */
  date: string;
  weightKg: number;
}

export interface WeightTrendPoint extends WeightPoint {
  trendKg: number;
  /**
   * Days up to the nearer end of the weigh-ins, 30 at most: 0 on the first and the newest one. The
   * estimated days after the newest weigh-in do not count.
   */
  reachDays: number;
  /** Kilograms per week; `null` until the trend is `WEIGHT_RATE_WINDOW_DAYS` days old. */
  weeklyChangeKg: number | null;
}

const isUsableWeight = (value: number): boolean => Number.isFinite(value) && value > 0;

/** The day's weight is its lowest weigh-in (also Happy Scale's rule); `null` without a usable one. */
export const lowestWeight = (weights: readonly number[]): number | null => {
  const usable = weights.filter(isUsableWeight);
  return usable.length === 0 ? null : Math.min(...usable);
};

const daysBetween = (from: string, to: string): number =>
  Math.round((atLocalNoon(to).getTime() - atLocalNoon(from).getTime()) / 86_400_000);

/** One weight per day from the first weigh-in to the last, missing days on a straight line. */
const fillMissingDays = (points: readonly WeightPoint[]): number[] =>
  points.flatMap(({ date, weightKg }, index) => {
    if (index === 0) return [weightKg];
    const previous = points[index - 1];
    const gap = daysBetween(previous.date, date);
    return Array.from(
      { length: gap },
      (_, day) => previous.weightKg + ((weightKg - previous.weightKg) * (day + 1)) / gap,
    );
  });

/** Exponential average of `weights` read in order, starting from their mean. */
const exponentialAverage = (weights: readonly number[]): number =>
  weights.reduce(
    (average, weight) => average + WEIGHT_TREND_SMOOTHING * (weight - average),
    weights.reduce((sum, weight) => sum + weight, 0) / weights.length,
  );

/** The days after the last weight, on the least-squares line through the last days. */
const daysAhead = (weights: readonly number[]): number[] => {
  const recent = weights.slice(-(WEIGHT_TREND_MIN_REACH_DAYS + 1));
  const center = (recent.length - 1) / 2;
  const mean = recent.reduce((sum, weight) => sum + weight, 0) / recent.length;
  const spread = recent.reduce((sum, _, day) => sum + (day - center) ** 2, 0);
  const slope =
    spread === 0
      ? 0
      : recent.reduce((sum, weight, day) => sum + (day - center) * (weight - mean), 0) / spread;
  return Array.from(
    { length: WEIGHT_TREND_MIN_REACH_DAYS },
    (_, day) => mean + slope * (recent.length + day - center),
  );
};

/** Days between `day` and the nearer end of the stretch, up to the reach. Days ahead do not count. */
const reachAt = (weights: readonly number[], day: number): number =>
  Math.min(WEIGHT_TREND_REACH_DAYS, day, weights.length - 1 - day);

/** Average of the days leading to `day` and, read backwards, of the days after it. */
const trendAt = (weights: readonly number[], ahead: readonly number[], day: number): number => {
  const daysAfter = Math.max(WEIGHT_TREND_MIN_REACH_DAYS, weights.length - 1 - day);
  const reach = Math.min(WEIGHT_TREND_REACH_DAYS, day, daysAfter);
  const days = [...weights.slice(day - reach, day + reach + 1), ...ahead];
  const before = days.slice(0, reach + 1);
  const after = days.slice(reach, 2 * reach + 1).reverse();
  return (exponentialAverage(before) + exponentialAverage(after)) / 2;
};

/**
 * One trend point per day that has a weight, in date order whatever the input order.
 *
 * - Several weights on one day: the lowest counts.
 * - Both sides of a day reach equally far: 30 days, or less near the first or last weigh-in, but not
 *   less than 14 near the last. There the missing later days follow the line of the last two weeks, so
 *   the last 30 days move as weigh-ins arrive.
 * - The first trend equals the weight itself. So, nearly, does the first one after a long gap while it
 *   is the newest: the filled days lead straight to it. Later weigh-ins then move it like any other.
 * - Missing days: filled for the calculation only, no point is returned for them.
 * - A break of more than 30 days: the trend starts again, or a line drawn over months would bend it.
 * - Invalid dates and weights are ignored.
 */
export const buildWeightTrend = (points: readonly WeightPoint[]): WeightTrendPoint[] => {
  const byDate = new Map<string, number>();
  for (const { date, weightKg } of points) {
    if (!isValidLocalDate(date) || !isUsableWeight(weightKg)) continue;
    byDate.set(date, Math.min(weightKg, byDate.get(date) ?? weightKg));
  }
  const stretches: WeightPoint[][] = [];
  for (const date of [...byDate.keys()].sort()) {
    const point = { date, weightKg: byDate.get(date) as number };
    const stretch = stretches[stretches.length - 1];
    const previous = stretch?.[stretch.length - 1];
    if (previous && daysBetween(previous.date, date) <= WEIGHT_TREND_REACH_DAYS)
      stretch.push(point);
    else stretches.push([point]);
  }
  return stretches.flatMap((stretch) => {
    const weights = fillMissingDays(stretch);
    const ahead = daysAhead(weights);
    return stretch.map((point) => {
      const day = daysBetween(stretch[0].date, point.date);
      const trendKg = trendAt(weights, ahead, day);
      const earlier = day - WEIGHT_RATE_WINDOW_DAYS;
      return {
        ...point,
        trendKg,
        reachDays: reachAt(weights, day),
        weeklyChangeKg:
          earlier < 0
            ? null
            : ((trendKg - trendAt(weights, ahead, earlier)) * 7) / WEIGHT_RATE_WINDOW_DAYS,
      };
    });
  });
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
