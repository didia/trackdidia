/**
 * Pure mappers from Oura v2 `usercollection` items to `HealthDailyRecord` (`source: "oura"`).
 * No I/O, no clock: `fetchedAt` is injected by the caller.
 *
 * - Oura's `day` is already the user's local calendar date (the wake-up day for sleep), so it is
 *   used as the record `date` as-is and never re-derived from a UTC timestamp.
 * - Durations arrive in seconds and are stored in whole minutes.
 * - Anything missing, null or not a finite non-negative number becomes `null`.
 * - Only the main `long_sleep` period of a day feeds the sleep fields; naps (`sleep`,
 *   `late_nap`), `rest` and `deleted` periods are ignored.
 * - Raw payloads are not kept: only the derived numbers.
 */
import {
  isHealthLocalDate,
  type HealthDailyRecord,
  type HealthSleepStages,
} from "../../domain/health";

type Json = Record<string, unknown>;

const asRecord = (value: unknown): Json | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : null;

const asNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

const secondsToMinutes = (value: unknown): number | null => {
  const seconds = asNumber(value);
  return seconds === null ? null : Math.round(seconds / 60);
};

/** An ISO instant normalized to UTC, or `null` when it does not parse. */
const asInstant = (value: unknown): string | null => {
  if (typeof value !== "string" || value === "") return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
};

const asDay = (value: unknown): string | null => (isHealthLocalDate(value) ? value : null);

export interface OuraSleepPeriodFields {
  sleepMinutes: number | null;
  sleepStart: string | null;
  sleepEnd: string | null;
  sleepStages: HealthSleepStages | null;
  sleepEfficiency: number | null;
  hrvMs: number | null;
  restingHeartRate: number | null;
}

interface SleepCandidate {
  day: string;
  id: string;
  totalSeconds: number;
  bedtimeStart: string | null;
  fields: OuraSleepPeriodFields;
}

const toSleepCandidate = (item: unknown): SleepCandidate | null => {
  const record = asRecord(item);
  const day = record?.type === "long_sleep" ? asDay(record.day) : null;
  if (!record || !day) return null;
  const sleepStart = asInstant(record.bedtime_start);
  const sleepEnd = asInstant(record.bedtime_end);
  const hasPeriod = sleepStart !== null && sleepEnd !== null;
  const deepMin = secondsToMinutes(record.deep_sleep_duration);
  const remMin = secondsToMinutes(record.rem_sleep_duration);
  const lightMin = secondsToMinutes(record.light_sleep_duration);
  const awakeMin = secondsToMinutes(record.awake_time);
  const hasStages = deepMin !== null && remMin !== null && lightMin !== null && awakeMin !== null;
  return {
    day,
    id: typeof record.id === "string" ? record.id : "",
    totalSeconds: asNumber(record.total_sleep_duration) ?? -1,
    bedtimeStart: sleepStart,
    fields: {
      sleepMinutes: secondsToMinutes(record.total_sleep_duration),
      sleepStart: hasPeriod ? sleepStart : null,
      sleepEnd: hasPeriod ? sleepEnd : null,
      sleepStages: hasStages ? { deepMin, remMin, lightMin, awakeMin } : null,
      sleepEfficiency: asNumber(record.efficiency),
      hrvMs: asNumber(record.average_hrv),
      restingHeartRate: asNumber(record.lowest_heart_rate),
    },
  };
};

/** Longest sleep wins; ties go to the later bedtime, then to the larger id (deterministic). */
const compareCandidates = (a: SleepCandidate, b: SleepCandidate): number =>
  a.totalSeconds - b.totalSeconds ||
  (a.bedtimeStart ?? "").localeCompare(b.bedtimeStart ?? "") ||
  a.id.localeCompare(b.id);

/** The main sleep fields per day, from raw `sleep` items. */
export const pickMainSleepPeriods = (items: unknown[]): Map<string, OuraSleepPeriodFields> => {
  const best = new Map<string, SleepCandidate>();
  for (const item of items) {
    const candidate = toSleepCandidate(item);
    if (!candidate) continue;
    const current = best.get(candidate.day);
    if (!current || compareCandidates(candidate, current) > 0) best.set(candidate.day, candidate);
  }
  return new Map([...best].map(([day, candidate]) => [day, candidate.fields]));
};

const scoresByDay = (items: unknown[]): Map<string, number | null> => {
  const byDay = new Map<string, number | null>();
  for (const item of items) {
    const record = asRecord(item);
    const day = record ? asDay(record.day) : null;
    if (!record || !day) continue;
    const score = asNumber(record.score);
    // Several documents for one day: keep a real score over a null one.
    if (score !== null || !byDay.has(day)) byDay.set(day, score ?? byDay.get(day) ?? null);
  }
  return byDay;
};

interface ActivityFields {
  steps: number | null;
  activeCalories: number | null;
  totalCalories: number | null;
}

const activityByDay = (items: unknown[]): Map<string, ActivityFields> => {
  const byDay = new Map<string, ActivityFields>();
  for (const item of items) {
    const record = asRecord(item);
    const day = record ? asDay(record.day) : null;
    if (!record || !day) continue;
    byDay.set(day, {
      steps: asNumber(record.steps),
      activeCalories: asNumber(record.active_calories),
      totalCalories: asNumber(record.total_calories),
    });
  }
  return byDay;
};

export interface OuraCollections {
  dailySleep: unknown[];
  sleep: unknown[];
  dailyReadiness: unknown[];
  dailyActivity: unknown[];
}

export interface MapOuraOptions {
  /** Only days within `[from, to]` (inclusive, YYYY-MM-DD) are returned when given. */
  from?: string;
  to?: string;
  /** ISO instant stamped on every record. */
  fetchedAt: string;
}

/**
 * Groups the four endpoints by day into one record per day, sorted by date. A day with no usable
 * metric at all is omitted rather than stored as an empty row.
 */
export const mapOuraToDailyRecords = (
  collections: OuraCollections,
  options: MapOuraOptions,
): HealthDailyRecord[] => {
  const sleep = pickMainSleepPeriods(collections.sleep);
  const sleepScores = scoresByDay(collections.dailySleep);
  const readiness = scoresByDay(collections.dailyReadiness);
  const activity = activityByDay(collections.dailyActivity);

  const days = new Set<string>([
    ...sleep.keys(),
    ...sleepScores.keys(),
    ...readiness.keys(),
    ...activity.keys(),
  ]);

  const records: HealthDailyRecord[] = [];
  for (const date of [...days].sort()) {
    if (options.from && date < options.from) continue;
    if (options.to && date > options.to) continue;
    const period = sleep.get(date);
    const day = activity.get(date);
    const record: HealthDailyRecord = {
      source: "oura",
      date,
      sleepMinutes: period?.sleepMinutes ?? null,
      sleepStart: period?.sleepStart ?? null,
      sleepEnd: period?.sleepEnd ?? null,
      sleepStages: period?.sleepStages ?? null,
      sleepEfficiency: period?.sleepEfficiency ?? null,
      sleepScore: sleepScores.get(date) ?? null,
      readinessScore: readiness.get(date) ?? null,
      hrvMs: period?.hrvMs ?? null,
      restingHeartRate: period?.restingHeartRate ?? null,
      steps: day?.steps ?? null,
      activeCalories: day?.activeCalories ?? null,
      totalCalories: day?.totalCalories ?? null,
      weightKg: null,
      sourceUpdatedAt: null,
      fetchedAt: options.fetchedAt,
    };
    const hasMetric =
      record.sleepMinutes !== null ||
      record.sleepStart !== null ||
      record.sleepStages !== null ||
      record.sleepEfficiency !== null ||
      record.sleepScore !== null ||
      record.readinessScore !== null ||
      record.hrvMs !== null ||
      record.restingHeartRate !== null ||
      record.steps !== null ||
      record.activeCalories !== null ||
      record.totalCalories !== null;
    if (hasMetric) records.push(record);
  }
  return records;
};

/** Account label from `personal_info`: the e-mail when granted, else `null`. */
export const mapOuraAccountEmail = (info: Record<string, unknown> | null): string | null => {
  const email = info?.email;
  return typeof email === "string" && email.includes("@") ? email.trim() : null;
};
