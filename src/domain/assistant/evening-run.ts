/** What became of the scheduled evening run, seen from the app. Pure. */
import { toLocalDateString } from "../../lib/date";
import { RUN_IDLE_MINUTES } from "./limits";
import type { AssistantAction, AssistantClient, AssistantRun } from "./types";

/** How long after the planned time a run that did not come is said to be missing. */
export const MISSED_AFTER_MINUTES = 60;
/** A run that ended longer ago than this is no longer announced. */
export const ANNOUNCE_WITHIN_MINUTES = 60;

/** Before this hour, the evening is still the one of the day before. Same as the job's script. */
const LAST_HOUR = 3;

const previousDay = (now: Date): string => {
  const day = new Date(now);
  day.setDate(day.getDate() - 1);
  return toLocalDateString(day);
};

/** The runs of routines for an evening, week or month in a given state, the latest first. */
const routineRuns = (
  runs: readonly AssistantRun[],
  clients: readonly AssistantClient[],
  kind: AssistantRun["kind"],
  scopeKey: string,
  status: AssistantRun["status"],
): AssistantRun[] => {
  const routines = new Set(
    clients.filter((client) => client.preset === "loop").map((client) => client.id),
  );
  return runs
    .filter(
      (run) =>
        run.kind === kind &&
        run.status === status &&
        run.scopeKey === scopeKey &&
        routines.has(run.clientId),
    )
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
};

/** The completed run of a routine for an evening, week or month, the latest if several. */
export const completedRoutineRun = (
  runs: readonly AssistantRun[],
  clients: readonly AssistantClient[],
  kind: AssistantRun["kind"],
  scopeKey: string,
): AssistantRun | null => routineRuns(runs, clients, kind, scopeKey, "completed")[0] ?? null;

/** The completed evening run of a routine for that date, the latest if several. */
export const completedEveningRun = (
  runs: readonly AssistantRun[],
  clients: readonly AssistantClient[],
  date: string,
): AssistantRun | null => completedRoutineRun(runs, clients, "evening", date);

/** The evening run being written for that date, idle or not. */
export const openEveningRun = (
  runs: readonly AssistantRun[],
  clients: readonly AssistantClient[],
  date: string,
): AssistantRun | null => routineRuns(runs, clients, "evening", date, "running")[0] ?? null;

/** Whether an open run still counts as working: it did something a short while ago. */
export const isRunAlive = (now: Date, run: AssistantRun, lastActionAt: string | null): boolean => {
  const last = lastActionAt && lastActionAt > run.startedAt ? lastActionAt : run.startedAt;
  return now.getTime() - new Date(last).getTime() < RUN_IDLE_MINUTES * 60_000;
};

/**
 * The evening whose run should have come by now, or null. It is the evening a run started now would
 * prepare: after midnight and before 03:00, still the day before.
 */
export const overdueEvening = (now: Date, time: string): string | null => {
  const [hour, minute] = time.split(":").map(Number);
  const late = now.getHours() < LAST_HOUR;
  const minutes = now.getHours() * 60 + now.getMinutes() + (late ? 24 * 60 : 0);
  if (minutes < hour * 60 + minute + MISSED_AFTER_MINUTES) return null;
  return late ? previousDay(now) : toLocalDateString(now);
};

export interface RunCounts {
  applied: number;
  proposed: number;
  questions: number;
}

export const countRunActions = (actions: readonly AssistantAction[]): RunCounts => ({
  applied: actions.filter((action) => action.status === "applied").length,
  proposed: actions.filter(
    (action) => action.status === "proposed" && action.actionType !== "ask_question",
  ).length,
  questions: actions.filter(
    (action) => action.status === "proposed" && action.actionType === "ask_question",
  ).length,
});

/** A run to announce: finished a moment ago and not said yet. */
export const runToAnnounce = (
  runs: readonly AssistantRun[],
  clients: readonly AssistantClient[],
  now: Date,
  announcedId: string | null,
): AssistantRun | null => {
  const since = new Date(now.getTime() - ANNOUNCE_WITHIN_MINUTES * 60_000).toISOString();
  // After midnight the evening is yesterday's.
  for (const date of [toLocalDateString(now), previousDay(now)]) {
    const run = completedEveningRun(runs, clients, date);
    if (run?.endedAt && run.endedAt >= since) return run.id === announcedId ? null : run;
  }
  return null;
};
