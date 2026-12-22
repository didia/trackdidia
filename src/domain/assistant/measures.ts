/**
 * "How we will know it works": the measures of the plan, from what this device already holds. Pure.
 * A measure with nothing to measure yet is null, never zero.
 */
import { addDays, toLocalDateString } from "../../lib/date";
import type { AssistantAction, AssistantRun } from "./types";

export const MEASURE_DAYS = 28;
/** Evening openings kept to time the closing. */
export const MAX_EVENING_TIMINGS = 40;
/** Come back to after this long without touching it, the evening screen is being started again. */
const IDLE_MS = 30 * 60_000;

/** When the evening screen was started and last touched on a day, and when that day was closed. */
export interface EveningTiming {
  date: string;
  openedAt: string;
  seenAt: string;
  closedAt: string | null;
}

export const normalizeEveningTimings = (value: unknown): EveningTiming[] =>
  (Array.isArray(value) ? value : [])
    .filter(
      (item): item is EveningTiming =>
        typeof item?.date === "string" &&
        typeof item.openedAt === "string" &&
        typeof item.seenAt === "string" &&
        (item.closedAt === null || typeof item.closedAt === "string"),
    )
    .slice(-MAX_EVENING_TIMINGS);

/**
 * The screen was opened or touched. A glance in the afternoon does not count against the evening:
 * after half an hour without a touch the clock starts again. A closed day keeps its time.
 */
export const openedEvening = (
  timings: readonly EveningTiming[],
  date: string,
  at: string,
): EveningTiming[] => {
  if (!timings.some((timing) => timing.date === date)) {
    const added = { date, openedAt: at, seenAt: at, closedAt: null };
    return [...timings, added].slice(-MAX_EVENING_TIMINGS);
  }
  return timings.map((timing) => {
    if (timing.date !== date || timing.closedAt) return timing;
    const away = Date.parse(at) - Date.parse(timing.seenAt) > IDLE_MS;
    return { ...timing, openedAt: away ? at : timing.openedAt, seenAt: at };
  });
};

export const closedEvening = (
  timings: readonly EveningTiming[],
  date: string,
  at: string,
): EveningTiming[] =>
  timings.map((timing) =>
    timing.date === date && !timing.closedAt ? { ...timing, closedAt: at } : timing,
  );

export interface AssistantMeasures {
  /** Days closed per week, over what the last four weeks hold. */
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
  /** The clients that are scheduled routines. */
  routineIds: ReadonlySet<string>;
  /** Coach suggestions still waiting although their date passed. */
  overdueCoach: number;
}

/** Per week since the first closed day seen, today only counting once closed. */
const perWeek = (closed: ReadonlySet<string>, today: string): number => {
  const first = [...closed].sort()[0];
  if (!first) return 0;
  const last = closed.has(today) ? today : addDays(today, -1);
  let days = 1;
  for (let date = first; date < last; date = addDays(date, 1)) days += 1;
  return Math.round((closed.size / Math.max(days, 7)) * 70) / 10;
};

export const assistantMeasures = ({
  today,
  now,
  closedDates,
  timings,
  actions,
  runs,
  routineIds,
  overdueCoach,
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
  // Only a proposal waited for you; accepted then undone, it is decided but no longer a yes.
  const takenBack = suggestions.filter(
    (action) => action.status === "undone" && action.expiresAt !== null,
  ).length;
  // One evening is one, however many times the routine tried.
  const evenings = new Map<string, boolean>();
  for (const run of runs) {
    if (run.kind !== "evening" || run.status === "running") continue;
    if (!routineIds.has(run.clientId) || !recent(run.scopeKey)) continue;
    evenings.set(run.scopeKey, evenings.get(run.scopeKey) === true || run.status === "completed");
  }
  return {
    closedPerWeek: perWeek(new Set(closedDates.filter(recent)), today),
    medianCloseMinutes: minutes === null ? null : Math.round(minutes * 10) / 10,
    overdue:
      overdueCoach +
      actions.filter(
        (action) => action.status === "proposed" && action.expiresAt && action.expiresAt <= now,
      ).length,
    acceptedShare: share(count("accepted"), count("accepted") + count("dismissed") + takenBack),
    undoneShare: share(count("undone"), count("applied") + count("accepted") + count("undone")),
    eveningSuccessShare: share([...evenings.values()].filter(Boolean).length, evenings.size),
  };
};
