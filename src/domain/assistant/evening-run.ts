/** What became of the scheduled evening run, seen from the app. Pure. */
import { toLocalDateString } from "../../lib/date";
import type { AssistantAction, AssistantClient, AssistantRun } from "./types";

/** How long after the planned time a run that did not come is said to be missing. */
export const MISSED_AFTER_MINUTES = 60;
/** A run that ended longer ago than this is no longer announced. */
export const ANNOUNCE_WITHIN_MINUTES = 60;

/** The completed run of a routine for an evening, week or month, the latest if several. */
export const completedRoutineRun = (
  runs: readonly AssistantRun[],
  clients: readonly AssistantClient[],
  kind: AssistantRun["kind"],
  scopeKey: string,
): AssistantRun | null => {
  const routines = new Set(
    clients.filter((client) => client.preset === "loop").map((client) => client.id),
  );
  return (
    runs
      .filter(
        (run) =>
          run.kind === kind &&
          run.status === "completed" &&
          run.scopeKey === scopeKey &&
          routines.has(run.clientId),
      )
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0] ?? null
  );
};

export const completedEveningRun = (
  runs: readonly AssistantRun[],
  clients: readonly AssistantClient[],
  date: string,
): AssistantRun | null => completedRoutineRun(runs, clients, "evening", date);

/** Whether the run of `date` should have come by now. Only said on the day itself. */
export const isEveningRunOverdue = (now: Date, time: string, date: string): boolean => {
  if (date !== toLocalDateString(now)) return false;
  const [hour, minute] = time.split(":").map(Number);
  return now.getHours() * 60 + now.getMinutes() >= hour * 60 + minute + MISSED_AFTER_MINUTES;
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
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  for (const date of [toLocalDateString(now), toLocalDateString(yesterday)]) {
    const run = completedEveningRun(runs, clients, date);
    if (run?.endedAt && run.endedAt >= since) return run.id === announcedId ? null : run;
  }
  return null;
};
