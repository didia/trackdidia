import type { Task, TaskEvent } from "./types";

export interface TodayTasks {
  /** Deadline before today. */
  late: Task[];
  /** Deadline today, or moved from Scheduled to Next Actions today. */
  today: Task[];
  /** Waiting For items whose follow-up date has come. */
  followUps: Task[];
}

/**
 * What Today asks of the person: overdue deadlines, then what is due or was scheduled for today.
 * Promotion clears `scheduledFor`, so "was scheduled for today" is read from the
 * `task_moved_to_next_action` event it leaves behind.
 */
export const selectTodayTasks = (
  tasks: readonly Task[],
  events: readonly TaskEvent[],
  today: string,
): TodayTasks => {
  const promotedToday = new Set(
    events
      .filter(
        (event) =>
          event.type === "task_moved_to_next_action" &&
          event.eventDate === today &&
          event.metadata.from === "scheduled",
      )
      .map((event) => event.taskId),
  );
  const actionable = tasks.filter(
    (task) =>
      task.status === "active" && (task.bucket === "next_action" || task.bucket === "scheduled"),
  );
  const byDeadline = (left: Task, right: Task) =>
    (left.deadline ?? "9999").localeCompare(right.deadline ?? "9999");

  const late = actionable
    .filter((task) => task.deadline !== null && task.deadline < today)
    .sort(byDeadline);
  const lateIds = new Set(late.map((task) => task.id));

  const followUps = tasks
    .filter(
      (task) =>
        task.status === "active" &&
        task.bucket === "waiting_for" &&
        Boolean(task.followUpOn) &&
        (task.followUpOn as string) <= today,
    )
    .sort((left, right) => (left.followUpOn ?? "").localeCompare(right.followUpOn ?? ""));

  return {
    followUps,
    late,
    today: actionable
      .filter(
        (task) => !lateIds.has(task.id) && (task.deadline === today || promotedToday.has(task.id)),
      )
      .sort(byDeadline),
  };
};
