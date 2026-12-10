/**
 * Wall time <-> instant conversion for one IANA time zone, through `Intl` only. RescueTime reports
 * the account's local time without an offset, so daylight saving has to be resolved here.
 */
import { addDays } from "../../lib/date";

export const DEFAULT_ALLOCATION_TIME_ZONE = "America/Toronto";

const formatters = new Map<string, Intl.DateTimeFormat>();

const formatterFor = (timeZone: string): Intl.DateTimeFormat => {
  const cached = formatters.get(timeZone);
  if (cached) return cached;
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  formatters.set(timeZone, formatter);
  return formatter;
};

export const isValidTimeZone = (value: unknown): value is string => {
  if (typeof value !== "string" || value.trim() === "") return false;
  try {
    formatterFor(value);
    return true;
  } catch {
    return false;
  }
};

export interface ZonedParts {
  date: string;
  time: string;
  /** The wall clock read as if it were UTC, in ms: handy for offset arithmetic. */
  wallAsUtcMs: number;
}

export const toZonedParts = (instantMs: number, timeZone: string): ZonedParts => {
  const parts: Record<string, string> = {};
  for (const part of formatterFor(timeZone).formatToParts(new Date(instantMs))) {
    parts[part.type] = part.value;
  }
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const time = `${parts.hour}:${parts.minute}:${parts.second}`;
  return { date, time, wallAsUtcMs: Date.parse(`${date}T${time}Z`) };
};

const offsetAt = (instantMs: number, timeZone: string): number => {
  const wholeSecond = Math.floor(instantMs / 1000) * 1000;
  return toZonedParts(wholeSecond, timeZone).wallAsUtcMs - wholeSecond;
};

export interface WallTimeInstants {
  /** The instant for this wall time; the earlier one when the time happens twice. */
  earlier: number;
  /** The second occurrence on a fall-back day, else null. */
  later: number | null;
}

/**
 * Resolves `YYYY-MM-DDTHH:MM:SS` in `timeZone`. A time skipped by spring forward shifts forward by
 * the size of the jump (02:30 becomes 03:30). A time repeated by fall back reports both instants.
 */
export const resolveWallTime = (wallTime: string, timeZone: string): WallTimeInstants => {
  const wallAsUtc = Date.parse(`${wallTime}Z`);
  if (Number.isNaN(wallAsUtc)) {
    throw new Error("invalid_wall_time");
  }
  const day = 86_400_000;
  const offsetBefore = offsetAt(wallAsUtc - day, timeZone);
  const offsetAfter = offsetAt(wallAsUtc + day, timeZone);
  const candidates = [...new Set([wallAsUtc - offsetBefore, wallAsUtc - offsetAfter])]
    .filter((instant) => toZonedParts(instant, timeZone).wallAsUtcMs === wallAsUtc)
    .sort((a, b) => a - b);

  if (candidates.length === 0) {
    return { earlier: wallAsUtc - offsetBefore, later: null };
  }
  return { earlier: candidates[0], later: candidates.length > 1 ? candidates[1] : null };
};

/** Local midnight to the next local midnight: 23, 24 or 25 hours. */
export const getZonedDayRange = (
  date: string,
  timeZone: string,
): { startMs: number; endMs: number } => ({
  startMs: resolveWallTime(`${date}T00:00:00`, timeZone).earlier,
  endMs: resolveWallTime(`${addDays(date, 1)}T00:00:00`, timeZone).earlier,
});

export const toZonedDate = (instant: string | number | Date, timeZone: string): string =>
  toZonedParts(new Date(instant).getTime(), timeZone).date;

/** `HH:MM` in the account time zone. */
export const formatZonedTime = (instant: string | number, timeZone: string): string =>
  toZonedParts(new Date(instant).getTime(), timeZone).time.slice(0, 5);
