/** How long a task is expected to take, and what to suggest when you have not said. Pure. */
import type { PomodoroSessionDetails, Task } from "./types";

export const ESTIMATE_CHOICES = [15, 30, 60, 120] as const;
export const MIN_TASKS_FOR_SUGGESTION = 5;
export const MAX_ESTIMATE_MINUTES = 24 * 60;

/** A whole number of minutes within a day, or null. */
export const normalizeEstimate = (value: unknown): number | null => {
  const minutes = Number(value);
  return Number.isInteger(minutes) && minutes > 0 && minutes <= MAX_ESTIMATE_MINUTES
    ? minutes
    : null;
};

const focusSecondsByTask = (sessions: readonly PomodoroSessionDetails[]): Map<string, number> => {
  const totals = new Map<string, number>();
  for (const session of sessions) {
    if (session.kind !== "focus") continue;
    for (const segment of session.segments) {
      if (!segment.taskId || !segment.endedAt) continue;
      const seconds = (Date.parse(segment.endedAt) - Date.parse(segment.startedAt)) / 1000;
      if (seconds > 0) totals.set(segment.taskId, (totals.get(segment.taskId) ?? 0) + seconds);
    }
  }
  return totals;
};

/**
 * The median focus time of the finished tasks of a project, rounded to 5 minutes. Null with fewer
 * than five such tasks: one long afternoon says little about the next task. Recurring tasks are
 * left out: every occurrence shares one id, so a year of them would read as one very long task.
 */
export const suggestEstimateMinutes = (
  task: Pick<Task, "id" | "projectId">,
  tasks: readonly Task[],
  sessions: readonly PomodoroSessionDetails[],
): number | null => {
  if (!task.projectId) return null;
  const totals = focusSecondsByTask(sessions);
  const durations = tasks
    .filter(
      (other) =>
        other.id !== task.id &&
        other.projectId === task.projectId &&
        other.status === "completed" &&
        !other.isRecurringInstance,
    )
    .map((other) => totals.get(other.id) ?? 0)
    .filter((seconds) => seconds >= 60)
    .sort((left, right) => left - right);
  if (durations.length < MIN_TASKS_FOR_SUGGESTION) return null;
  const middle = Math.floor(durations.length / 2);
  const median =
    durations.length % 2 ? durations[middle] : (durations[middle - 1] + durations[middle]) / 2;
  return normalizeEstimate(Math.max(5, Math.round(median / 60 / 5) * 5));
};
