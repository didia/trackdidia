/**
 * Fetching of the Google Health data types behind `fetchGoogleHealthDailyRecords`:
 *
 * | Record field | Data type | Endpoint |
 * |---|---|---|
 * | sleep minutes/start/end/stages/efficiency | `sleep` | `GET dataPoints:reconcile`, filtered by civil end date, page size 25 (366-day chunks) |
 * | steps | `steps` | `POST dataPoints:dailyRollUp` (civil days, 90-day chunks) |
 * | totalCalories | `total-calories` | `POST dataPoints:dailyRollUp` (14-day chunks) |
 * | activeCalories | `active-energy-burned` | `POST dataPoints:dailyRollUp` (90-day chunks) |
 * | restingHeartRate | `daily-resting-heart-rate` | `GET dataPoints` filtered by `.date` (366-day chunks) |
 * | hrvMs | `daily-heart-rate-variability` | `GET dataPoints` filtered by `.date` (366-day chunks) |
 *
 * Raw `heart-rate` samples are not used: nothing in `HealthDailyRecord` stores them.
 */
import { addDays } from "../date";
import {
  GOOGLE_HEALTH_LIST_CHUNK_DAYS,
  GOOGLE_HEALTH_ROLLUP_MAX_DAYS_DEFAULT,
  GOOGLE_HEALTH_ROLLUP_MAX_DAYS_TOTAL_CALORIES,
  GOOGLE_HEALTH_SLEEP_PAGE_SIZE,
} from "./constants";
import { googleHealthPaged } from "./api";
import type { GoogleHealthDeps } from "./deps";

const rollupPath = (dataType: string): string =>
  `/users/me/dataTypes/${dataType}/dataPoints:dailyRollUp`;

/** Splits inclusive `[from, to]` into inclusive chunks of at most `maxDays` civil days. */
export const chunkDateRange = (
  from: string,
  to: string,
  maxDays: number,
): { from: string; to: string }[] => {
  const chunks: { from: string; to: string }[] = [];
  let cursor = from;
  while (cursor <= to) {
    const last = addDays(cursor, maxDays - 1);
    const end = last < to ? last : to;
    chunks.push({ from: cursor, to: end });
    cursor = addDays(end, 1);
  }
  return chunks;
};

const civilDateTime = (date: string) => {
  const [year, month, day] = date.split("-").map(Number);
  return {
    date: { year, month, day },
    time: { hours: 0, minutes: 0, seconds: 0, nanos: 0 },
  };
};

/** Closed-open civil range `[from 00:00, to+1 00:00)`, as the docs require. */
export const buildCivilRange = (from: string, to: string) => ({
  start: civilDateTime(from),
  end: civilDateTime(addDays(to, 1)),
});

/**
 * Sleep `reconcile` returns 25 points per page, so a long history is read in yearly chunks:
 * each chunk finishes well inside the pagination bound and a backfill is never cut short.
 */
export const fetchSleepSessions = async (
  deps: GoogleHealthDeps,
  range: { from: string; to: string },
): Promise<unknown[]> => {
  const points: unknown[] = [];
  for (const chunk of chunkDateRange(range.from, range.to, GOOGLE_HEALTH_LIST_CHUNK_DAYS)) {
    points.push(
      ...(await googleHealthPaged(deps, {
        method: "GET",
        path: "/users/me/dataTypes/sleep/dataPoints:reconcile",
        arrayKey: "dataPoints",
        query: {
          // Sleep may only be filtered by END time (civil), with >= and < joined by AND.
          filter: `sleep.interval.civil_end_time >= "${chunk.from}" AND sleep.interval.civil_end_time < "${addDays(chunk.to, 1)}"`,
          pageSize: GOOGLE_HEALTH_SLEEP_PAGE_SIZE,
        },
      })),
    );
  }
  return points;
};

export const fetchDailyRollup = async (
  deps: GoogleHealthDeps,
  dataType: "steps" | "total-calories" | "active-energy-burned",
  range: { from: string; to: string },
): Promise<unknown[]> => {
  const maxDays =
    dataType === "total-calories"
      ? GOOGLE_HEALTH_ROLLUP_MAX_DAYS_TOTAL_CALORIES
      : GOOGLE_HEALTH_ROLLUP_MAX_DAYS_DEFAULT;
  const points: unknown[] = [];
  for (const chunk of chunkDateRange(range.from, range.to, maxDays)) {
    points.push(
      ...(await googleHealthPaged(deps, {
        method: "POST",
        path: rollupPath(dataType),
        arrayKey: "rollupDataPoints",
        body: {
          range: buildCivilRange(chunk.from, chunk.to),
          windowSizeDays: 1,
        },
      })),
    );
  }
  return points;
};

/** `daily-*` types are filtered by their civil `date` (snake_case data type in the filter). */
export const fetchDailyType = async (
  deps: GoogleHealthDeps,
  dataType: "daily-resting-heart-rate" | "daily-heart-rate-variability",
  range: { from: string; to: string },
): Promise<unknown[]> => {
  const filterName = dataType.replaceAll("-", "_");
  const points: unknown[] = [];
  for (const chunk of chunkDateRange(range.from, range.to, GOOGLE_HEALTH_LIST_CHUNK_DAYS)) {
    points.push(
      ...(await googleHealthPaged(deps, {
        method: "GET",
        path: `/users/me/dataTypes/${dataType}/dataPoints`,
        arrayKey: "dataPoints",
        query: {
          filter: `${filterName}.date >= "${chunk.from}" AND ${filterName}.date < "${addDays(chunk.to, 1)}"`,
        },
      })),
    );
  }
  return points;
};
