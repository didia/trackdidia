/**
 * Read-only fetch of one day of RescueTime interval data. The API key travels only in the
 * `Authorization` header (`fetchRescueTimeJson`); errors carry a code and never the key, the URL
 * or anything from the response body (which holds window titles).
 */
import type { ActivityRow } from "../../domain/time-allocation/types";
import { fetchRescueTimeJson } from "../rescuetime/http-transport";

export type RescueTimeErrorCode = "auth" | "http" | "timeout" | "invalid_response" | "network";

export class RescueTimeIntervalError extends Error {
  constructor(
    readonly code: RescueTimeErrorCode,
    readonly status?: number,
  ) {
    super(status ? `rescuetime_${code}_${status}` : `rescuetime_${code}`);
    this.name = "RescueTimeIntervalError";
  }
}

export interface IntervalPayload {
  row_headers?: unknown;
  rows?: unknown;
  error?: unknown;
}

export type RescueTimeJsonFetcher = (url: string, apiKey: string) => Promise<unknown>;

export const buildIntervalUrl = (date: string): string => {
  const url = new URL("https://www.rescuetime.com/anapi/data");
  url.searchParams.set("format", "json");
  url.searchParams.set("perspective", "interval");
  url.searchParams.set("resolution_time", "minute");
  url.searchParams.set("restrict_kind", "document");
  url.searchParams.set("restrict_begin", date);
  url.searchParams.set("restrict_end", date);
  return url.toString();
};

const COLUMNS = {
  date: "date",
  seconds: "time spent (seconds)",
  people: "number of people",
  activity: "activity",
  document: "document",
  category: "category",
  productivity: "productivity",
} as const;

const WALL_TIME = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::\d{2})?/;

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const number = (value: unknown): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

/** Columns are located by header name. Rows without a readable time or duration are dropped. */
export const parseIntervalPayload = (payload: unknown): ActivityRow[] => {
  const body = (payload ?? {}) as IntervalPayload;
  if (body.error !== undefined) {
    // RescueTime answers 200 with an `error` field for a bad key.
    throw new RescueTimeIntervalError(
      /key/i.test(String(body.error)) ? "auth" : "invalid_response",
    );
  }
  if (!Array.isArray(body.row_headers) || !Array.isArray(body.rows)) {
    throw new RescueTimeIntervalError("invalid_response");
  }
  const headers = body.row_headers.map((header) => String(header).trim().toLowerCase());
  const column = (name: string) => headers.indexOf(name);
  const date = column(COLUMNS.date);
  const seconds = column(COLUMNS.seconds);
  const activity = column(COLUMNS.activity);
  if (date < 0 || seconds < 0 || activity < 0) {
    throw new RescueTimeIntervalError("invalid_response");
  }
  const people = column(COLUMNS.people);
  const documentColumn = column(COLUMNS.document);
  const category = column(COLUMNS.category);
  const productivity = column(COLUMNS.productivity);

  return body.rows.flatMap((row): ActivityRow[] => {
    if (!Array.isArray(row)) return [];
    const match = WALL_TIME.exec(text(row[date]));
    const spent = Math.round(number(row[seconds]));
    if (!match || spent <= 0) return [];
    const minute = String(Math.floor(Number(match[3]) / 5) * 5).padStart(2, "0");
    return [
      {
        wallTime: `${match[1]}T${match[2]}:${minute}:00`,
        seconds: spent,
        people: number(row[people]),
        activity: text(row[activity]),
        document: text(row[documentColumn]),
        category: text(row[category]),
        productivity: number(row[productivity]),
      },
    ];
  });
};

const toIntervalError = (error: unknown): RescueTimeIntervalError => {
  if (error instanceof RescueTimeIntervalError) return error;
  const message = error instanceof Error ? error.message : "";
  const status = Number(/^RescueTime API[ :](\d{3})/.exec(message)?.[1] ?? 0);
  if (status === 401 || status === 403) return new RescueTimeIntervalError("auth", status);
  if (status) return new RescueTimeIntervalError("http", status);
  if (message === "RescueTime request timed out.") return new RescueTimeIntervalError("timeout");
  if (error instanceof SyntaxError) return new RescueTimeIntervalError("invalid_response");
  return new RescueTimeIntervalError("network");
};

export const fetchDayActivity = async (
  apiKey: string,
  date: string,
  fetchJson: RescueTimeJsonFetcher = fetchRescueTimeJson,
): Promise<ActivityRow[]> => {
  try {
    return parseIntervalPayload(await fetchJson(buildIntervalUrl(date), apiKey));
  } catch (error) {
    throw toIntervalError(error);
  }
};
