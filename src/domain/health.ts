/**
 * Health sources (Oura Ring, Google Health, RENPHO): normalized daily records and the pure per-metric
 * merge engine. No I/O. Provider clients and sync normalize into `HealthDailyRecord`; the Today
 * and review screens read `MergedHealthDay` values as SUGGESTIONS only (an explicit daily-entry
 * value always wins; see docs/health-sources.md).
 */

export const HEALTH_SOURCES = ["oura", "google_health", "renpho"] as const;
export type HealthSource = (typeof HEALTH_SOURCES)[number];

/** Before any connected scale or ring: where a read or an import of the whole history starts. */
export const HEALTH_FULL_HISTORY_FROM = "2000-01-01";

export const HEALTH_METRICS = [
  "sleepDuration",
  "sleepTiming",
  "sleepStages",
  "sleepScore",
  "readinessScore",
  "hrv",
  "restingHeartRate",
  "steps",
  "activeCalories",
  "totalCalories",
  "weight",
] as const;
export type HealthMetric = (typeof HEALTH_METRICS)[number];

export const isHealthSource = (value: unknown): value is HealthSource =>
  typeof value === "string" && (HEALTH_SOURCES as readonly string[]).includes(value);

export interface HealthSleepStages {
  deepMin: number;
  remMin: number;
  lightMin: number;
  awakeMin: number;
}

/**
 * One normalized row per `(source, date)`, `date` being the local calendar day `YYYY-MM-DD`
 * (the day the sleep ends on, the day the activity happened on). Every metric is nullable: a
 * provider that does not report it, or a day without data, stores `null`. Raw provider payloads
 * are never stored (privacy): only these derived numbers.
 */
export interface HealthDailyRecord {
  source: HealthSource;
  date: string;
  /** Total time asleep, in minutes. */
  sleepMinutes: number | null;
  /** ISO timestamps of the main sleep period. Both present or both null. */
  sleepStart: string | null;
  sleepEnd: string | null;
  /** `null` unless the provider reports a stage breakdown. */
  sleepStages: HealthSleepStages | null;
  /** 0..100 as reported by the provider. Not a merge metric; kept for display. */
  sleepEfficiency: number | null;
  sleepScore: number | null;
  readinessScore: number | null;
  hrvMs: number | null;
  restingHeartRate: number | null;
  steps: number | null;
  activeCalories: number | null;
  totalCalories: number | null;
  /** Body weight in kilograms: the lowest weigh-in of the day. */
  weightKg: number | null;
  /** The provider's own last-modified stamp for the day, when it gives one. */
  sourceUpdatedAt: string | null;
  /** When this app fetched the row (ISO UTC). A newer `fetchedAt` replaces an older row. */
  fetchedAt: string;
}

/** A day's row without any value yet. */
export const emptyHealthDailyRecord = (
  source: HealthSource,
  date: string,
  fetchedAt: string,
): HealthDailyRecord => ({
  source,
  date,
  sleepMinutes: null,
  sleepStart: null,
  sleepEnd: null,
  sleepStages: null,
  sleepEfficiency: null,
  sleepScore: null,
  readinessScore: null,
  hrvMs: null,
  restingHeartRate: null,
  steps: null,
  activeCalories: null,
  totalCalories: null,
  weightKg: null,
  sourceUpdatedAt: null,
  fetchedAt,
});

export type HealthSyncStatus = "never" | "ok" | "error";

/** Per-source connection state. Tokens and secrets are NOT part of this type or its tables. */
export interface HealthConnection {
  source: HealthSource;
  enabled: boolean;
  connected: boolean;
  accountLabel: string;
  connectedAt: string | null;
  lastSyncAt: string | null;
  lastSyncStatus: HealthSyncStatus;
  lastError: string | null;
  needsReconnect: boolean;
  updatedAt: string;
}

export const defaultHealthConnection = (source: HealthSource): HealthConnection => ({
  source,
  enabled: false,
  connected: false,
  accountLabel: "",
  connectedAt: null,
  lastSyncAt: null,
  lastSyncStatus: "never",
  lastError: null,
  needsReconnect: false,
  updatedAt: "",
});

const HEALTH_SYNC_STATUSES: readonly HealthSyncStatus[] = ["never", "ok", "error"];

export const normalizeHealthConnection = (connection: HealthConnection): HealthConnection => {
  if (!isHealthSource(connection.source)) {
    throw new Error(`Unknown health source: ${String(connection.source)}`);
  }
  const nullableString = (value: unknown): string | null =>
    typeof value === "string" && value.length > 0 ? value : null;
  return {
    source: connection.source,
    enabled: connection.enabled === true,
    connected: connection.connected === true,
    accountLabel: typeof connection.accountLabel === "string" ? connection.accountLabel : "",
    connectedAt: nullableString(connection.connectedAt),
    lastSyncAt: nullableString(connection.lastSyncAt),
    lastSyncStatus: HEALTH_SYNC_STATUSES.includes(connection.lastSyncStatus)
      ? connection.lastSyncStatus
      : "never",
    lastError: nullableString(connection.lastError),
    needsReconnect: connection.needsReconnect === true,
    updatedAt: typeof connection.updatedAt === "string" ? connection.updatedAt : "",
  };
};

// ---------------------------------------------------------------------------------------------
// Record normalization (shared by both repositories, so they store identical values)
// ---------------------------------------------------------------------------------------------

const LOCAL_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** True for a real calendar date written `YYYY-MM-DD`. */
export const isHealthLocalDate = (value: unknown): value is string => {
  if (typeof value !== "string" || !LOCAL_DATE_PATTERN.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

const finiteNonNegative = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

const TIMESTAMP_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Parses a strict ISO-8601 instant to epoch milliseconds, or `null`. Requires a four-digit year,
 * a real calendar date and clock time, and an explicit `Z` or `±hh:mm` offset: a timezone-free
 * stamp is ambiguous (it means a different instant per machine) and `Date.parse` silently rolls
 * an impossible date such as `2026-02-30` into March, so neither is accepted. Fractional seconds
 * are truncated to milliseconds.
 */
export const parseHealthTimestamp = (value: unknown): number | null => {
  if (typeof value !== "string") {
    return null;
  }
  const match = TIMESTAMP_PATTERN.exec(value);
  if (!match) {
    return null;
  }
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const millis = match[7] ? Number(match[7].slice(0, 3).padEnd(3, "0")) : 0;
  const offset = match[8] as string;
  let offsetMinutes = 0;
  if (offset !== "Z") {
    const offsetHours = Number(offset.slice(1, 3));
    const offsetMins = Number(offset.slice(4, 6));
    if (offsetHours > 23 || offsetMins > 59) {
      return null;
    }
    offsetMinutes = (offsetHours * 60 + offsetMins) * (offset.startsWith("-") ? -1 : 1);
  }
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }
  const isLeapYear = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const maxDay = month === 2 ? (isLeapYear ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31;
  if (day < 1 || day > maxDay) {
    return null;
  }
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, millis);
  const epochMs = date.getTime() - offsetMinutes * 60_000;
  // An offset can push the instant outside years 0000-9999, where `toISOString` would emit an
  // expanded `+YYYYYY` year and break lexical ordering.
  if (!/^\d{4}-/.test(new Date(epochMs).toISOString())) {
    return null;
  }
  return epochMs;
};

const nonEmptyString = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

const normalizeStages = (value: HealthSleepStages | null | undefined): HealthSleepStages | null => {
  if (!value) {
    return null;
  }
  const deepMin = finiteNonNegative(value.deepMin);
  const remMin = finiteNonNegative(value.remMin);
  const lightMin = finiteNonNegative(value.lightMin);
  const awakeMin = finiteNonNegative(value.awakeMin);
  if (deepMin === null || remMin === null || lightMin === null || awakeMin === null) {
    return null;
  }
  return { deepMin, remMin, lightMin, awakeMin };
};

/**
 * Returns a clean copy of a record: unknown source or invalid date/fetchedAt throw; a negative or
 * non-finite number becomes `null`; stages are all-or-nothing; the sleep period is kept only when
 * both ends are valid zoned ISO timestamps with end after start, else both become `null`;
 * `fetchedAt` must be a real calendar instant with an explicit `Z`/offset (see
 * `parseHealthTimestamp`) and is canonicalized to `toISOString()` so comparing two stamps as
 * strings is exact.
 */
export const normalizeHealthDailyRecord = (record: HealthDailyRecord): HealthDailyRecord => {
  if (!record) {
    throw new Error("Missing health record");
  }
  if (!isHealthSource(record.source)) {
    throw new Error(`Unknown health source: ${String(record.source)}`);
  }
  if (!isHealthLocalDate(record.date)) {
    throw new Error(`Invalid health record date: ${String(record.date)}`);
  }
  const fetchedAtMs = parseHealthTimestamp(record.fetchedAt);
  if (fetchedAtMs === null) {
    throw new Error(`Invalid health record fetchedAt: ${String(record.fetchedAt)}`);
  }
  const sleepStart = nonEmptyString(record.sleepStart);
  const sleepEnd = nonEmptyString(record.sleepEnd);
  const startMs = parseHealthTimestamp(sleepStart);
  const endMs = parseHealthTimestamp(sleepEnd);
  // A usable period needs two valid zoned timestamps in chronological order; anything else is
  // stored as "no timing" so the merge falls back to another source instead of surfacing it.
  const hasPeriod = startMs !== null && endMs !== null && endMs > startMs;
  return {
    source: record.source,
    date: record.date,
    sleepMinutes: finiteNonNegative(record.sleepMinutes),
    sleepStart: hasPeriod ? sleepStart : null,
    sleepEnd: hasPeriod ? sleepEnd : null,
    sleepStages: normalizeStages(record.sleepStages),
    sleepEfficiency: finiteNonNegative(record.sleepEfficiency),
    sleepScore: finiteNonNegative(record.sleepScore),
    readinessScore: finiteNonNegative(record.readinessScore),
    hrvMs: finiteNonNegative(record.hrvMs),
    restingHeartRate: finiteNonNegative(record.restingHeartRate),
    steps: finiteNonNegative(record.steps),
    activeCalories: finiteNonNegative(record.activeCalories),
    totalCalories: finiteNonNegative(record.totalCalories),
    // Nobody weighs nothing: a zero is a missing value here.
    weightKg: finiteNonNegative(record.weightKg) || null,
    sourceUpdatedAt: nonEmptyString(record.sourceUpdatedAt),
    fetchedAt: new Date(fetchedAtMs).toISOString(),
  };
};

/** A record field that carries provider data (everything but the key and the fetch stamp). */
export type HealthRecordMetricField = Exclude<
  keyof HealthDailyRecord,
  "source" | "date" | "fetchedAt"
>;

/**
 * For a partial fetch: returns `incoming` with each field in `unfetched` taken from `existing`
 * (the stored row of the same source and date), so a data group that was not read never erases
 * stored values. Fields that were read are left as fetched, `null` included.
 */
export const preserveHealthFields = (
  existing: HealthDailyRecord | undefined,
  incoming: HealthDailyRecord,
  unfetched: readonly HealthRecordMetricField[],
): HealthDailyRecord => {
  if (!existing) return incoming;
  const kept = Object.fromEntries(unfetched.map((field) => [field, existing[field]]));
  return { ...incoming, ...kept } as HealthDailyRecord;
};

/**
 * Validates a whole batch before anything is written (both repositories). `Array.from` also visits
 * the holes of a sparse array, so a hole rejects the batch instead of surfacing mid-write.
 */
export const normalizeHealthDailyRecords = (
  records: readonly HealthDailyRecord[],
): HealthDailyRecord[] => Array.from(records, normalizeHealthDailyRecord);

/**
 * Idempotent upsert rule: the incoming row replaces an existing one unless the existing is newer.
 * Compares real instants, so an unparseable stamp never wins: an invalid incoming never replaces
 * anything and an invalid (corrupt) existing row is always replaced.
 */
export const shouldReplaceHealthRecord = (
  existing: Pick<HealthDailyRecord, "fetchedAt"> | null,
  incoming: Pick<HealthDailyRecord, "fetchedAt">,
): boolean => {
  if (existing === null) {
    return true;
  }
  const incomingMs = parseHealthTimestamp(incoming.fetchedAt);
  if (incomingMs === null) {
    return false;
  }
  const existingMs = parseHealthTimestamp(existing.fetchedAt);
  return existingMs === null || incomingMs >= existingMs;
};

// ---------------------------------------------------------------------------------------------
// Merge preferences
// ---------------------------------------------------------------------------------------------

/** Ordered source list per metric: the first source with a value wins, then fall down the list. */
export type HealthMergePreferences = Record<HealthMetric, HealthSource[]>;

export const DEFAULT_HEALTH_MERGE_PREFERENCES: Readonly<
  Record<HealthMetric, readonly HealthSource[]>
> = {
  sleepDuration: ["google_health", "oura"],
  sleepTiming: ["google_health", "oura"],
  sleepStages: ["oura", "google_health"],
  sleepScore: ["oura", "google_health"],
  readinessScore: ["oura", "google_health"],
  hrv: ["oura", "google_health"],
  restingHeartRate: ["oura", "google_health"],
  steps: ["google_health", "oura"],
  activeCalories: ["google_health", "oura"],
  totalCalories: ["google_health", "oura"],
  // The only source that reports it.
  weight: ["renpho"],
};

export const defaultHealthMergePreferences = (): HealthMergePreferences =>
  Object.fromEntries(
    HEALTH_METRICS.map((metric) => [metric, [...DEFAULT_HEALTH_MERGE_PREFERENCES[metric]]]),
  ) as HealthMergePreferences;

/**
 * Validates untrusted input (a stored blob, a UI draft) into complete preferences. Per metric:
 * unknown sources and duplicates are dropped; a source the list omits is appended after the
 * listed ones in default order (it stays a last-resort fallback, so no stored data is silently
 * ignored); a missing or non-array entry takes the default; unknown metrics are dropped.
 */
export const normalizeHealthMergePreferences = (input: unknown): HealthMergePreferences => {
  const raw = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const result = {} as HealthMergePreferences;
  for (const metric of HEALTH_METRICS) {
    const defaults = DEFAULT_HEALTH_MERGE_PREFERENCES[metric];
    const value = raw[metric];
    if (!Array.isArray(value)) {
      result[metric] = [...defaults];
      continue;
    }
    const ordered: HealthSource[] = [];
    for (const candidate of value) {
      if (isHealthSource(candidate) && !ordered.includes(candidate)) {
        ordered.push(candidate);
      }
    }
    if (ordered.length === 0) {
      result[metric] = [...defaults];
      continue;
    }
    for (const source of defaults) {
      if (!ordered.includes(source)) {
        ordered.push(source);
      }
    }
    result[metric] = ordered;
  }
  return result;
};

// ---------------------------------------------------------------------------------------------
// Merge engine
// ---------------------------------------------------------------------------------------------

/** Sleep duration disagreement: the chosen and an alternative value differ by at least this. */
export const SLEEP_DISAGREEMENT_MINUTES = 30;
/** Steps disagreement: relative difference (|a - b| / max(a, b)) at or above this. */
export const STEPS_DISAGREEMENT_RATIO = 0.2;
/** Calories disagreement (active and total): relative difference at or above this. */
export const CALORIES_DISAGREEMENT_RATIO = 0.15;

export interface HealthSleepTiming {
  start: string;
  end: string;
}

export interface HealthMetricValues {
  sleepDuration: number;
  sleepTiming: HealthSleepTiming;
  sleepStages: HealthSleepStages;
  sleepScore: number;
  readinessScore: number;
  hrv: number;
  restingHeartRate: number;
  steps: number;
  activeCalories: number;
  totalCalories: number;
  /** Kilograms. */
  weight: number;
}

export interface HealthMetricAlternative<M extends HealthMetric> {
  source: HealthSource;
  value: HealthMetricValues[M];
}

/** The merged value of one metric. `value`/`chosenSource` are null when no source has data. */
export interface MergedHealthMetric<M extends HealthMetric> {
  value: HealthMetricValues[M] | null;
  chosenSource: HealthSource | null;
  /** Other sources' non-null values, in preference order. */
  alternatives: HealthMetricAlternative<M>[];
  /** True when the chosen value and some alternative differ by at least the metric's threshold. */
  disagreement: boolean;
}

export interface MergedHealthDay {
  date: string;
  metrics: { [M in HealthMetric]: MergedHealthMetric<M> };
}

const extractors: {
  [M in HealthMetric]: (record: HealthDailyRecord) => HealthMetricValues[M] | null;
} = {
  sleepDuration: (record) => record.sleepMinutes,
  sleepTiming: (record) => {
    // Re-validated here (not only in normalization) so a malformed period on a preferred source
    // counts as missing and the merge falls back to the next source.
    const startMs = parseHealthTimestamp(record.sleepStart);
    const endMs = parseHealthTimestamp(record.sleepEnd);
    return startMs !== null && endMs !== null && endMs > startMs
      ? { start: record.sleepStart as string, end: record.sleepEnd as string }
      : null;
  },
  sleepStages: (record) => record.sleepStages,
  sleepScore: (record) => record.sleepScore,
  readinessScore: (record) => record.readinessScore,
  hrv: (record) => record.hrvMs,
  restingHeartRate: (record) => record.restingHeartRate,
  steps: (record) => record.steps,
  activeCalories: (record) => record.activeCalories,
  totalCalories: (record) => record.totalCalories,
  weight: (record) => record.weightKg,
};

/** |a - b| / max(|a|, |b|); 0 when both are 0. */
export const relativeDifference = (a: number, b: number): number => {
  const larger = Math.max(Math.abs(a), Math.abs(b));
  return larger === 0 ? 0 : Math.abs(a - b) / larger;
};

const valuesDisagree = (metric: HealthMetric, a: unknown, b: unknown): boolean => {
  switch (metric) {
    case "sleepDuration":
      return Math.abs((a as number) - (b as number)) >= SLEEP_DISAGREEMENT_MINUTES;
    case "steps":
      return relativeDifference(a as number, b as number) >= STEPS_DISAGREEMENT_RATIO;
    case "activeCalories":
    case "totalCalories":
      return relativeDifference(a as number, b as number) >= CALORIES_DISAGREEMENT_RATIO;
    default:
      return false;
  }
};

const mergeMetric = <M extends HealthMetric>(
  metric: M,
  bySource: ReadonlyMap<HealthSource, HealthDailyRecord>,
  order: readonly HealthSource[],
): MergedHealthMetric<M> => {
  const candidates: HealthMetricAlternative<M>[] = [];
  for (const source of order) {
    const record = bySource.get(source);
    const value = record ? extractors[metric](record) : null;
    if (value !== null) {
      candidates.push({ source, value });
    }
  }
  const [chosen, ...alternatives] = candidates;
  if (!chosen) {
    return { value: null, chosenSource: null, alternatives: [], disagreement: false };
  }
  return {
    value: chosen.value,
    chosenSource: chosen.source,
    alternatives,
    disagreement: alternatives.some((alternative) =>
      valuesDisagree(metric, chosen.value, alternative.value),
    ),
  };
};

/**
 * Merges the records of ONE local date (one per source at most) per metric: the first source in
 * the metric's preference order with a non-null value wins, falling down the list. Records of
 * another date are ignored; if a source appears twice the last one wins. Never mutates inputs.
 */
export const mergeHealthDay = (
  date: string,
  recordsForDate: readonly HealthDailyRecord[],
  preferences: HealthMergePreferences = defaultHealthMergePreferences(),
): MergedHealthDay => {
  const prefs = normalizeHealthMergePreferences(preferences);
  const byRecordSource = new Map<HealthSource, HealthDailyRecord>();
  for (const record of recordsForDate) {
    if (record.date === date && isHealthSource(record.source)) {
      byRecordSource.set(record.source, record);
    }
  }
  return {
    date,
    metrics: {
      sleepDuration: mergeMetric("sleepDuration", byRecordSource, prefs.sleepDuration),
      sleepTiming: mergeMetric("sleepTiming", byRecordSource, prefs.sleepTiming),
      sleepStages: mergeMetric("sleepStages", byRecordSource, prefs.sleepStages),
      sleepScore: mergeMetric("sleepScore", byRecordSource, prefs.sleepScore),
      readinessScore: mergeMetric("readinessScore", byRecordSource, prefs.readinessScore),
      hrv: mergeMetric("hrv", byRecordSource, prefs.hrv),
      restingHeartRate: mergeMetric("restingHeartRate", byRecordSource, prefs.restingHeartRate),
      steps: mergeMetric("steps", byRecordSource, prefs.steps),
      activeCalories: mergeMetric("activeCalories", byRecordSource, prefs.activeCalories),
      totalCalories: mergeMetric("totalCalories", byRecordSource, prefs.totalCalories),
      weight: mergeMetric("weight", byRecordSource, prefs.weight),
    },
  };
};

/**
 * Merges every date in `[from, to]` (inclusive, `YYYY-MM-DD`) that has at least one record, in
 * ascending date order. Dates without records are omitted, not filled with empty days.
 */
export const mergeHealthRange = (
  records: readonly HealthDailyRecord[],
  from: string,
  to: string,
  preferences: HealthMergePreferences = defaultHealthMergePreferences(),
): MergedHealthDay[] => {
  const byDate = new Map<string, HealthDailyRecord[]>();
  for (const record of records) {
    if (record.date < from || record.date > to) {
      continue;
    }
    const bucket = byDate.get(record.date);
    if (bucket) {
      bucket.push(record);
    } else {
      byDate.set(record.date, [record]);
    }
  }
  return [...byDate.keys()]
    .sort()
    .map((date) => mergeHealthDay(date, byDate.get(date) ?? [], preferences));
};
