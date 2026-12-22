/**
 * "How we will know it works": the measures of the plan, from what this device already holds. Pure.
 * A measure with nothing to measure yet is null, never zero.
 */
import { addDays, toLocalDateString } from "../../lib/date";
import type { AssistantAction, AssistantRun } from "./types";

export const MEASURE_DAYS = 28;
/** Evening openings kept to time the closing. */
export const MAX_EVENING_TIMINGS = 40;

/** When the evening screen was first opened on a day, and when that day was closed. */
export interface EveningTiming {
  date: string;
  openedAt: string;
  closedAt: string | null;
}

export const normalizeEveningTimings = (value: unknown): EveningTiming[] =>
  (Array.isArray(value) ? value : [])
    .filter(
      (item): item is EveningTiming =>
        typeof item?.date === "string" &&
        typeof item.openedAt === "string" &&
        (item.closedAt === null || typeof item.closedAt === "string"),
    )
    .slice(-MAX_EVENING_TIMINGS);

/** The first opening of a day counts: reading it again later does not restart the clock. */
export const openedEvening = (
  timings: readonly EveningTiming[],
  date: string,
  at: string,
): EveningTiming[] =>
  timings.some((timing) => timing.date === date)
    ? [...timings]
    : [...timings, { date, openedAt: at, closedAt: null }].slice(-MAX_EVENING_TIMINGS);

export const closedEvening = (
  timings: readonly EveningTiming[],
  date: string,
  at: string,
): EveningTiming[] =>
  timings.map((timing) =>
    timing.date === date && !timing.closedAt ? { ...timing, closedAt: at } : timing,
  );

export interface AssistantMeasures {
  /** Days closed per week over the last four weeks. */
  closedPerWeek: number;
  medianCloseMinutes: number | null;
  /** Suggestions still waiting past their date. Anything above zero is a fault. */
  overdue: number;
  /** Shares between 0 and 1. */
  acceptedShare: number | null;
  undoneShare: number | null;
  eveningSuccessShare: number | null;
}

const median = (values: number[]): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

const share = (part: number, whole: number): number | null => (whole > 0 ? part / whole : null);

export interface MeasuresInput {
  today: string;
  now: string;
  /** Dates of the closed days, any range. */
  closedDates: readonly string[];
  timings: readonly EveningTiming[];
  actions: readonly AssistantAction[];
  runs: readonly AssistantRun[];
}

export const assistantMeasures = ({
  today,
  now,
  closedDates,
  timings,
  actions,
  runs,
}: MeasuresInput): AssistantMeasures => {
  const since = addDays(today, -(MEASURE_DAYS - 1));
  const recent = (date: string) => date >= since && date <= today;
  const durations = timings.flatMap((timing) =>
    recent(timing.date) && timing.closedAt
      ? [Math.max(0, Date.parse(timing.closedAt) - Date.parse(timing.openedAt)) / 60_000]
      : [],
  );
  const minutes = median(durations);
  const suggestions = actions.filter(
    (action) =>
      action.actionType !== "ask_question" &&
      recent(toLocalDateString(action.decidedAt ?? action.createdAt)),
  );
  const count = (status: AssistantAction["status"]) =>
    suggestions.filter((action) => action.status === status).length;
  const evenings = runs.filter(
    (run) =>
      run.kind === "evening" &&
      run.status !== "running" &&
      recent(toLocalDateString(run.startedAt)),
  );
  return {
    closedPerWeek:
      Math.round((new Set(closedDates.filter(recent)).size / (MEASURE_DAYS / 7)) * 10) / 10,
    medianCloseMinutes: minutes === null ? null : Math.round(minutes * 10) / 10,
    overdue: actions.filter(
      (action) => action.status === "proposed" && action.expiresAt && action.expiresAt <= now,
    ).length,
    acceptedShare: share(count("accepted"), count("accepted") + count("dismissed")),
    undoneShare: share(count("undone"), count("applied") + count("accepted") + count("undone")),
    eveningSuccessShare: share(
      evenings.filter((run) => run.status === "completed").length,
      evenings.length,
    ),
  };
};
