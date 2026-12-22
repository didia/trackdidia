import type { Task, TaskEvent } from "../../domain/types";
import { addDays, toLocalDateString } from "../date";
import { buildDailyTaskStats } from "./engine";

export interface TaskActivityRange {
  /** Newest first, with the same numbers as the daily metrics. */
  days: ReturnType<typeof buildDailyTaskStats>[];
  totals: { added: number; completed: number; captured: number; cancelled: number };
}

/**
 * What happened in the list over a local date range. `cancelled` is approximate: there is no
 * cancel event, so it counts cancelled tasks last changed in the range.
 */
export const buildTaskActivityRange = (
  tasks: Task[],
  events: TaskEvent[],
  from: string,
  to: string,
): TaskActivityRange => {
  const days: TaskActivityRange["days"] = [];
  for (let date = to; date >= from; date = addDays(date, -1)) {
    days.push(buildDailyTaskStats(tasks, events, date));
  }
  const inRange = (date: string) => date >= from && date <= to;
  return {
    days,
    totals: {
      added: days.reduce((sum, day) => sum + day.tasksAdded, 0),
      completed: days.reduce((sum, day) => sum + day.tasksCompleted, 0),
      captured: events.filter(
        (event) => event.type === "task_created" && inRange(event.eventDate),
      ).length,
      cancelled: tasks.filter(
        (task) => task.status === "cancelled" && inRange(toLocalDateString(task.updatedAt)),
      ).length,
    },
  };
};
