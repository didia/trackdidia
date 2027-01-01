/** RENPHO rows to one weight per local day. Pure; only the weight is ever read out of a row. */
import type { HealthDailyRecord } from "../../domain/health";
import { emptyHealthDailyRecord } from "../../domain/health";
import { lowestWeight } from "../../domain/weight-trend";
import { isValidLocalDate, toLocalDateString } from "../date";
import { RenphoError } from "./errors";

/** One weigh-in, in the unit RENPHO sent. `bmi` only serves to check that unit. */
export interface RenphoWeighIn {
  date: string;
  /** Epoch milliseconds. */
  at: number;
  weight: number;
  bmi: number | null;
}

type Row = Record<string, unknown>;

const isRow = (value: unknown): value is Row =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const positive = (value: unknown): number | null => {
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof number === "number" && Number.isFinite(number) && number > 0 ? number : null;
};

/** Lists arrive either bare or as `{ list: [...] }`; an absent one is empty. */
export const readRenphoList = (data: unknown): Row[] => {
  if (data === null) return [];
  const list = isRow(data) ? (data.list ?? []) : data;
  if (!Array.isArray(list) || !list.every(isRow)) throw new RenphoError("invalid_response");
  return list;
};

/** RENPHO stamps are in seconds; milliseconds are tolerated. */
const instant = (value: unknown): number | null => {
  const stamp = positive(value);
  return stamp === null ? null : stamp > 1e11 ? stamp : stamp * 1000;
};

/** `"-5"`, `"-5:00"`, `"+5:30"` to minutes; `null` when absent or malformed. */
const offsetMinutes = (value: unknown): number | null => {
  const match = /^([+-]?)(\d{1,2})(?::(\d{2}))?$/.exec(String(value ?? "").trim());
  if (!match || Number(match[2]) > 14) return null;
  const minutes = Number(match[2]) * 60 + Number(match[3] ?? 0);
  return match[1] === "-" ? -minutes : minutes;
};

/** The calendar day where the person stood on the scale; the device's zone when the row has none. */
const localDay = (at: number, timeZone: unknown): string => {
  const offset = offsetMinutes(timeZone);
  return offset === null
    ? toLocalDateString(new Date(at))
    : new Date(at + offset * 60_000).toISOString().slice(0, 10);
};

/** Weigh-ins of a baby held by an adult are stored beside the adult's own. */
const BABY_CATEGORY = "1";

/**
 * The user's own weigh-ins in a page of a scale table. The table is shared by everyone on the
 * account, and although the server filters by the id it is asked for, every row is checked again: one
 * that names someone else is dropped, and one that names nobody fails the import rather than being
 * guessed at.
 */
export const mapRenphoRows = (rows: readonly Row[], userId: string): RenphoWeighIn[] =>
  rows.flatMap((row) => {
    const owner = row.bUserId;
    if (owner === null || owner === undefined || owner === "") {
      throw new RenphoError("invalid_response");
    }
    if (String(owner) !== userId || String(row.categoryType) === BABY_CATEGORY) return [];
    const at = instant(row.timeStamp);
    const weight = positive(row.weight);
    return at === null || weight === null
      ? []
      : [{ at, weight, date: localDay(at, row.timeZone), bmi: positive(row.bmi) }];
  });

/** Points of a friend's trend: already one per day (the day's last weigh-in). */
export const mapRenphoTrendPoints = (rows: readonly Row[]): Omit<RenphoWeighIn, "bmi">[] =>
  rows.flatMap((row) => {
    const at = instant(row.timeStamp);
    const weight = positive(row.value);
    if (at === null || weight === null) return [];
    const day = String(row.groupDay ?? "");
    return [{ at, weight, date: isValidLocalDate(day) ? day : toLocalDateString(new Date(at)) }];
  });

const KG_PER_POUND = 0.45359237;
/** Nobody is this tall: a weight and BMI that imply it mean the weight is in pounds. */
const IMPOSSIBLE_HEIGHT_M = 2.3;

/**
 * RENPHO is reported to send kilograms whatever unit the app displays, but that is not documented by
 * RENPHO, and pounds read as kilograms would look plausible. A BMI is always metric, so
 * `sqrt(weight / bmi)` is the person's height when the weight is in kilograms and about 1.5 times it
 * when in pounds. The median of the batch decides.
 */
export const isRenphoWeightInPounds = (
  weighIns: readonly Pick<RenphoWeighIn, "weight" | "bmi">[],
): boolean => {
  const heights = weighIns
    .flatMap(({ weight, bmi }) => (bmi === null ? [] : [Math.sqrt(weight / bmi)]))
    .sort((a, b) => a - b);
  return heights.length > 0 && heights[Math.floor(heights.length / 2)] > IMPOSSIBLE_HEIGHT_M;
};

/** One record per day in `[from, to]`, holding the day's lowest weight in kilograms. */
export const mapRenphoToDailyRecords = (
  weighIns: readonly RenphoWeighIn[],
  range: { from: string; to: string; fetchedAt: string },
): HealthDailyRecord[] => {
  const factor = isRenphoWeightInPounds(weighIns) ? KG_PER_POUND : 1;
  const byDay = new Map<string, number[]>();
  for (const { date, weight } of weighIns) {
    if (date < range.from || date > range.to) continue;
    byDay.set(date, [...(byDay.get(date) ?? []), weight]);
  }
  return [...byDay.keys()].sort().map((date) => ({
    ...emptyHealthDailyRecord("renpho", date, range.fetchedAt),
    weightKg: Math.round((lowestWeight(byDay.get(date) ?? []) ?? 0) * factor * 100) / 100,
  }));
};
