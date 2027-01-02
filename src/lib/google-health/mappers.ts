/**
 * Pure mappers from Google Health API JSON to `HealthDailyRecord` (source `google_health`).
 * No I/O; `fetchedAt` is injected. Everything is read defensively (the API serializes int64 as
 * strings and omits fields it has no value for) and a missing metric stays `null`.
 *
 * Day attribution uses LOCAL calendar dates, never a UTC slice of an instant:
 * - sleep belongs to the civil date its session ENDS on (`interval.civilEndTime`, else the end
 *   instant shifted by its recorded `endUtcOffset`, else the supplied IANA time zone);
 * - rollups and daily types carry the user's own civil `date` / `civilStartTime`, used as is.
 */
import {
  isHealthLocalDate,
  normalizeHealthDailyRecord,
  type HealthDailyRecord,
  type HealthSleepStages,
} from "../../domain/health";

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** Reads a number that may be serialized as a decimal string (int64) or be missing. */
export const readNumber = (value: unknown): number | null => {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

const readString = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

const pad = (value: number, width: number): string => String(value).padStart(width, "0");

/** `{ year, month, day }` (a Google `Date`) -> `YYYY-MM-DD`, or null when not a real date. */
export const civilDateToString = (value: unknown): string | null => {
  const date = asRecord(value);
  if (!date) return null;
  const year = readNumber(date.year);
  const month = readNumber(date.month);
  const day = readNumber(date.day);
  if (year === null || month === null || day === null) return null;
  const text = `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
  return isHealthLocalDate(text) ? text : null;
};

/** `"-14400s"` / `"3600s"` -> seconds. */
export const parseUtcOffsetSeconds = (value: unknown): number | null => {
  if (typeof value !== "string") return null;
  const match = /^(-?\d+(?:\.\d+)?)s$/.exec(value);
  return match ? Number(match[1]) : null;
};

/** Civil date of an instant in a fixed UTC offset (shift, then read the calendar fields). */
export const civilDateAtOffset = (instant: string, offsetSeconds: number): string | null => {
  const ms = Date.parse(instant);
  if (Number.isNaN(ms)) return null;
  const shifted = new Date(ms + offsetSeconds * 1000);
  const text = `${pad(shifted.getUTCFullYear(), 4)}-${pad(shifted.getUTCMonth() + 1, 2)}-${pad(shifted.getUTCDate(), 2)}`;
  return isHealthLocalDate(text) ? text : null;
};

/** Civil date of an instant in an IANA time zone (last-resort fallback). */
export const civilDateInTimeZone = (instant: string, timeZone: string): string | null => {
  const ms = Date.parse(instant);
  if (Number.isNaN(ms)) return null;
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date(ms));
    const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
    const text = `${get("year")}-${get("month")}-${get("day")}`;
    return isHealthLocalDate(text) ? text : null;
  } catch {
    return null;
  }
};

/** The local date a sleep session ends on (the wake-up date). */
export const sleepWakeDate = (
  interval: Record<string, unknown>,
  timeZone: string | undefined,
): string | null => {
  const civil = civilDateToString(asRecord(interval.civilEndTime)?.date);
  if (civil) return civil;
  const endTime = readString(interval.endTime);
  if (!endTime) return null;
  const offset = parseUtcOffsetSeconds(interval.endUtcOffset);
  if (offset !== null) return civilDateAtOffset(endTime, offset);
  return timeZone ? civilDateInTimeZone(endTime, timeZone) : null;
};

// ---------------------------------------------------------------------------------------------
// Sleep
// ---------------------------------------------------------------------------------------------

export interface GoogleHealthSleepDay {
  sleepMinutes: number | null;
  sleepStart: string;
  sleepEnd: string;
  sleepStages: HealthSleepStages | null;
  sleepEfficiency: number | null;
  sourceUpdatedAt: string | null;
}

const STAGE_KEYS = {
  DEEP: "deepMin",
  REM: "remMin",
  LIGHT: "lightMin",
  AWAKE: "awakeMin",
} as const;

const stageMinutesFromSummary = (
  summary: Record<string, unknown> | null,
): HealthSleepStages | null => {
  const entries = summary && Array.isArray(summary.stagesSummary) ? summary.stagesSummary : [];
  const stages: HealthSleepStages = { deepMin: 0, remMin: 0, lightMin: 0, awakeMin: 0 };
  let found = false;
  for (const entry of entries) {
    const record = asRecord(entry);
    const type = readString(record?.type);
    const minutes = readNumber(record?.minutes);
    if (type && type in STAGE_KEYS && minutes !== null) {
      stages[STAGE_KEYS[type as keyof typeof STAGE_KEYS]] = minutes;
      found = true;
    }
  }
  return found ? stages : null;
};

const stageMinutesFromIntervals = (stages: unknown): HealthSleepStages | null => {
  if (!Array.isArray(stages)) return null;
  const totals: HealthSleepStages = { deepMin: 0, remMin: 0, lightMin: 0, awakeMin: 0 };
  let found = false;
  for (const stage of stages) {
    const record = asRecord(stage);
    const type = readString(record?.type);
    const start = Date.parse(readString(record?.startTime) ?? "");
    const end = Date.parse(readString(record?.endTime) ?? "");
    if (!type || !(type in STAGE_KEYS) || Number.isNaN(start) || Number.isNaN(end) || end < start) {
      continue;
    }
    totals[STAGE_KEYS[type as keyof typeof STAGE_KEYS]] += Math.round((end - start) / 60_000);
    found = true;
  }
  return found ? totals : null;
};

interface SleepCandidate {
  date: string;
  /** 2: Google flagged it `mainSleep: true`; 1: unflagged (not a nap); 0: a nap. */
  priority: 0 | 1 | 2;
  day: GoogleHealthSleepDay;
}

const toSleepCandidate = (point: unknown, timeZone: string | undefined): SleepCandidate | null => {
  const sleep = asRecord(asRecord(point)?.sleep);
  const interval = asRecord(sleep?.interval);
  if (!sleep || !interval) return null;
  const start = readString(interval.startTime);
  const end = readString(interval.endTime);
  if (!start || !end || Number.isNaN(Date.parse(start)) || Number.isNaN(Date.parse(end))) {
    return null;
  }
  const date = sleepWakeDate(interval, timeZone);
  if (!date) return null;

  const metadata = asRecord(sleep.metadata);
  // `mainSleep` is set by `reconcile`; a nap is `false` or flagged `nap`. A session with neither
  // flag is a fallback candidate, ranked below an explicit `mainSleep: true`.
  const flag = metadata?.mainSleep ?? metadata?.main;
  const summary = asRecord(sleep.summary);
  const isClassic = sleep.type === "CLASSIC";
  const stages = isClassic
    ? null
    : (stageMinutesFromSummary(summary) ?? stageMinutesFromIntervals(sleep.stages));

  const minutesAsleep =
    readNumber(summary?.minutesAsleep) ??
    (stages ? stages.deepMin + stages.remMin + stages.lightMin : null);
  const inPeriod = readNumber(summary?.minutesInSleepPeriod);
  const efficiency =
    minutesAsleep !== null && inPeriod !== null && inPeriod > 0
      ? Math.min(100, Math.round((minutesAsleep / inPeriod) * 100))
      : null;

  return {
    date,
    priority: flag === true ? 2 : flag !== false && metadata?.nap !== true ? 1 : 0,
    day: {
      sleepMinutes: minutesAsleep,
      sleepStart: new Date(Date.parse(start)).toISOString(),
      sleepEnd: new Date(Date.parse(end)).toISOString(),
      sleepStages: stages,
      sleepEfficiency: efficiency,
      sourceUpdatedAt: readString(sleep.updateTime),
    },
  };
};

/** True when `candidate` should replace `current` as the day's session. Deterministic. */
const beatsSleepCandidate = (candidate: SleepCandidate, current: SleepCandidate): boolean => {
  if (candidate.priority !== current.priority) return candidate.priority > current.priority;
  const minutes = (candidate.day.sleepMinutes ?? -1) - (current.day.sleepMinutes ?? -1);
  if (minutes !== 0) return minutes > 0;
  // Same priority and duration: the later-ending session, then the earlier-starting one.
  const ends = candidate.day.sleepEnd.localeCompare(current.day.sleepEnd);
  if (ends !== 0) return ends > 0;
  return candidate.day.sleepStart.localeCompare(current.day.sleepStart) < 0;
};

/**
 * One main sleep per wake-up date. Naps (`mainSleep: false` or `nap: true`) are ignored. Google
 * designates `mainSleep` (preferring a session with stages), so an explicit `mainSleep: true`
 * beats any unflagged session regardless of length; among sessions of the same priority the one
 * with the most sleep wins. Dates outside `[from, to]` are dropped.
 */
export const mapSleepSessions = (
  dataPoints: readonly unknown[],
  options: { from: string; to: string; timeZone?: string },
): Map<string, GoogleHealthSleepDay> => {
  const best = new Map<string, SleepCandidate>();
  for (const point of dataPoints) {
    const candidate = toSleepCandidate(point, options.timeZone);
    if (!candidate || candidate.priority === 0) continue;
    if (candidate.date < options.from || candidate.date > options.to) continue;
    const current = best.get(candidate.date);
    if (!current || beatsSleepCandidate(candidate, current)) {
      best.set(candidate.date, candidate);
    }
  }
  return new Map([...best].map(([date, candidate]) => [date, candidate.day]));
};

// ---------------------------------------------------------------------------------------------
// Daily rollups and daily types
// ---------------------------------------------------------------------------------------------

export type GoogleHealthRollupType = "steps" | "totalCalories" | "activeEnergyBurned";

const ROLLUP_VALUE_FIELD: Record<GoogleHealthRollupType, string> = {
  steps: "countSum",
  totalCalories: "kcalSum",
  activeEnergyBurned: "kcalSum",
};

/**
 * `dailyRollUp` response points -> value per civil date. A window without the value field (device
 * not worn: no on-wrist/manual data) yields no entry, i.e. `null` rather than a fake zero.
 */
export const mapDailyRollup = (
  points: readonly unknown[],
  type: GoogleHealthRollupType,
  range: { from: string; to: string },
): Map<string, number> => {
  const result = new Map<string, number>();
  for (const point of points) {
    const record = asRecord(point);
    const date = civilDateToString(asRecord(record?.civilStartTime)?.date);
    if (!record || !date || date < range.from || date > range.to) continue;
    const value = readNumber(asRecord(record[type])?.[ROLLUP_VALUE_FIELD[type]]);
    if (value !== null && value >= 0) {
      result.set(date, value);
    }
  }
  return result;
};

const mapDailyType = (
  points: readonly unknown[],
  key: string,
  read: (value: Record<string, unknown>) => number | null,
  range: { from: string; to: string },
): Map<string, number> => {
  const result = new Map<string, number>();
  for (const point of points) {
    const value = asRecord(asRecord(point)?.[key]);
    const date = civilDateToString(value?.date);
    if (!value || !date || date < range.from || date > range.to) continue;
    const number = read(value);
    if (number !== null && number >= 0) {
      result.set(date, number);
    }
  }
  return result;
};

/** `daily-resting-heart-rate` points -> bpm per civil date. */
export const mapRestingHeartRate = (
  points: readonly unknown[],
  range: { from: string; to: string },
): Map<string, number> =>
  mapDailyType(points, "dailyRestingHeartRate", (value) => readNumber(value.beatsPerMinute), range);

/** `daily-heart-rate-variability` points -> average RMSSD (ms) per civil date. */
export const mapHeartRateVariability = (
  points: readonly unknown[],
  range: { from: string; to: string },
): Map<string, number> =>
  mapDailyType(
    points,
    "dailyHeartRateVariability",
    (value) => readNumber(value.averageHeartRateVariabilityMilliseconds),
    range,
  );

// ---------------------------------------------------------------------------------------------
// Assembly
// ---------------------------------------------------------------------------------------------

export interface GoogleHealthDayInputs {
  sleep?: Map<string, GoogleHealthSleepDay>;
  steps?: Map<string, number>;
  totalCalories?: Map<string, number>;
  activeCalories?: Map<string, number>;
  restingHeartRate?: Map<string, number>;
  hrvMs?: Map<string, number>;
}

/**
 * Groups every data type per local date into one record. A date with no metric at all is omitted.
 * Output is ascending by date.
 */
export const buildGoogleHealthRecords = (
  inputs: GoogleHealthDayInputs,
  fetchedAt: string,
): HealthDailyRecord[] => {
  const dates = new Set<string>();
  for (const map of Object.values(inputs)) {
    for (const date of map?.keys() ?? []) dates.add(date);
  }
  return [...dates].sort().map((date) => {
    const sleep = inputs.sleep?.get(date) ?? null;
    return normalizeHealthDailyRecord({
      source: "google_health",
      date,
      sleepMinutes: sleep?.sleepMinutes ?? null,
      sleepStart: sleep?.sleepStart ?? null,
      sleepEnd: sleep?.sleepEnd ?? null,
      sleepStages: sleep?.sleepStages ?? null,
      sleepEfficiency: sleep?.sleepEfficiency ?? null,
      sleepScore: null,
      readinessScore: null,
      hrvMs: inputs.hrvMs?.get(date) ?? null,
      restingHeartRate: inputs.restingHeartRate?.get(date) ?? null,
      steps: inputs.steps?.get(date) ?? null,
      activeCalories: inputs.activeCalories?.get(date) ?? null,
      totalCalories: inputs.totalCalories?.get(date) ?? null,
      weightKg: null,
      sourceUpdatedAt: sleep?.sourceUpdatedAt ?? null,
      fetchedAt,
    });
  });
};
