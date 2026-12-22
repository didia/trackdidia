/** Busy times read from a calendar, without titles: only when you are taken. Pure. */
export interface BusyRange {
  /** ISO instants; `end` is excluded. */
  start: string;
  end: string;
}

export type BusyTimesState = "off" | "connected" | "reconnect_required";

export interface BusyTimesSettings {
  state: BusyTimesState;
  /** ISO, when this connection was made: an answer asked for by an earlier one is dropped. */
  connectedAt: string;
  /** The OAuth client the refresh token was issued to. */
  clientId: string;
  /** Calendars read besides the primary one. */
  calendarIds: string[];
  ranges: BusyRange[];
  /** ISO, empty when never read. */
  fetchedAt: string;
  /** Code of the last failure, empty when the last read worked. */
  error: string;
}

/** How far ahead busy times are read and kept. */
export const BUSY_DAYS = 14;
/** Busy times read longer ago than this are read again before they are used. */
export const BUSY_FRESH_MINUTES = 30;

export const defaultBusyTimes = (): BusyTimesSettings => ({
  state: "off",
  connectedAt: "",
  clientId: "",
  calendarIds: [],
  ranges: [],
  fetchedAt: "",
  error: "",
});

const isRange = (value: unknown): value is BusyRange => {
  const range = value as BusyRange | null;
  return (
    typeof range?.start === "string" &&
    typeof range.end === "string" &&
    Date.parse(range.start) < Date.parse(range.end)
  );
};

export const normalizeBusyTimes = (value: unknown): BusyTimesSettings => {
  const defaults = defaultBusyTimes();
  const input = (typeof value === "object" && value !== null ? value : {}) as BusyTimesSettings;
  return {
    state:
      input.state === "connected" || input.state === "reconnect_required" ? input.state : "off",
    connectedAt: typeof input.connectedAt === "string" ? input.connectedAt : defaults.connectedAt,
    clientId: typeof input.clientId === "string" ? input.clientId : defaults.clientId,
    calendarIds: Array.isArray(input.calendarIds)
      ? input.calendarIds.filter((id): id is string => typeof id === "string" && id !== "")
      : defaults.calendarIds,
    ranges: Array.isArray(input.ranges) ? input.ranges.filter(isRange) : defaults.ranges,
    fetchedAt: typeof input.fetchedAt === "string" ? input.fetchedAt : defaults.fetchedAt,
    error: typeof input.error === "string" ? input.error : defaults.error,
  };
};

/** Sorted, with overlapping and touching ranges joined. */
export const mergeBusyRanges = (ranges: readonly BusyRange[]): BusyRange[] => {
  const sorted = ranges
    .filter(isRange)
    .map(({ start, end }) => ({
      start: new Date(start).toISOString(),
      end: new Date(end).toISOString(),
    }))
    .sort((left, right) => left.start.localeCompare(right.start));
  const merged: BusyRange[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) {
      if (range.end > last.end) last.end = range.end;
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
};
