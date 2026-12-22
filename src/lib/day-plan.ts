/**
 * Reads what a day plan needs and builds it: the order (yours by default, or one proposed), each
 * task's minutes, your work hours and busy times.
 */
import {
  buildDayPlan,
  type DayPlan,
  DEFAULT_TASK_MINUTES,
  type PlanTask,
} from "../domain/day-plan";
import { prioritiesFor } from "../domain/priorities";
import { suggestEstimateMinutes } from "../domain/task-estimate";
import { selectTodayTasks } from "../domain/today-tasks";
import type { AppSettings, PomodoroSessionDetails, Task, TaskEvent } from "../domain/types";
import { addDays, getTodayDate, toLocalDateString } from "./date";
import type { AppRepository } from "./storage/repository";

/** How far back focus time is read to suggest the minutes of a task. */
const HISTORY_DAYS = 365;

export interface DayPlanView {
  plan: DayPlan;
  tasks: Map<string, Task>;
  /** The order came from the assistant's proposal for that day. */
  proposed: boolean;
  note: string;
}

/**
 * Your priorities, then what is late, then what is due or scheduled that day. Tasks you only have
 * on a list are not planned on your behalf.
 */
export const defaultDayOrder = (
  tasks: readonly Task[],
  events: readonly TaskEvent[],
  settings: AppSettings,
  date: string,
): string[] => {
  const { late, today } = selectTodayTasks(tasks, events, date);
  const open = new Set(tasks.filter((task) => task.status === "active").map((task) => task.id));
  return [
    ...new Set([
      ...prioritiesFor(settings, date).filter((id) => open.has(id)),
      ...late.map((task) => task.id),
      ...today.map((task) => task.id),
    ]),
  ];
};

/** What is kept for a task already worked on past its duration: it is still open. */
const MIN_REMAINING_MINUTES = 10;

/**
 * Focus minutes already spent on a task, the running segment included. Recurring occurrences share
 * one id, so only today's count for them.
 */
const spentMinutes = (
  task: Task,
  sessions: readonly PomodoroSessionDetails[],
  now: Date,
): number => {
  const today = toLocalDateString(now);
  let seconds = 0;
  for (const session of sessions) {
    if (session.kind !== "focus") continue;
    for (const segment of session.segments) {
      if (segment.taskId !== task.id) continue;
      if (task.isRecurringInstance && toLocalDateString(segment.startedAt) !== today) continue;
      const end = segment.endedAt ? Date.parse(segment.endedAt) : now.getTime();
      seconds += Math.max(0, end - Date.parse(segment.startedAt)) / 1000;
    }
  }
  return Math.floor(seconds / 60);
};

/** The task the running Pomodoro is on. */
const taskInFocus = (sessions: readonly PomodoroSessionDetails[]): string | null =>
  sessions
    .filter((session) => session.kind === "focus")
    .flatMap((session) => session.segments)
    .find((segment) => !segment.endedAt && segment.taskId)?.taskId ?? null;

/** What is left to do of a task: its duration less the focus time it already had. */
export const planTask = (
  task: Task,
  tasks: readonly Task[],
  sessions: readonly PomodoroSessionDetails[],
  now: Date,
): PlanTask => {
  const whole =
    task.estimateMinutes ?? suggestEstimateMinutes(task, tasks, sessions) ?? DEFAULT_TASK_MINUTES;
  const spent = spentMinutes(task, sessions, now);
  return {
    id: task.id,
    minutes: spent > 0 ? Math.max(Math.min(MIN_REMAINING_MINUTES, whole), whole - spent) : whole,
    estimated: Boolean(task.estimateMinutes),
  };
};

/** `order` replaces both the default order and the stored proposal: it is one being checked. */
export const loadDayPlan = async (
  repository: AppRepository,
  date: string,
  now: Date = new Date(),
  order?: readonly string[],
): Promise<DayPlanView> => {
  const today = getTodayDate();
  const [settings, tasks, events, sessions] = await Promise.all([
    repository.getSettings(),
    repository.listTasks({ includeCompleted: true }),
    repository.listTaskEvents(),
    repository.listPomodoroSessionsBetween(addDays(today, -HISTORY_DAYS), today),
  ]);
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const proposal =
    [settings.dayPlanProposal, settings.upcomingDayPlan].find(
      (candidate) => candidate.date === date,
    ) ?? null;
  const ids = order ?? proposal?.taskIds ?? defaultDayOrder(tasks, events, settings, date);
  // A proposal does not make your priorities or what is due disappear: what it left out follows.
  const extra =
    !order && proposal
      ? defaultDayOrder(tasks, events, settings, date).filter(
          (id) => !proposal.taskIds.includes(id),
        )
      : [];
  const current = date === today ? taskInFocus(sessions) : null;
  const planned = [...new Set([...(current ? [current] : []), ...ids, ...extra])]
    .map((id) => byId.get(id))
    .filter((task): task is Task => task?.status === "active");
  return {
    plan: buildDayPlan({
      date,
      now,
      workHours: settings.workHours,
      busy: settings.busyTimes.ranges,
      tasks: planned.map((task) => planTask(task, tasks, sessions, now)),
    }),
    tasks: byId,
    proposed: !order && proposal !== null,
    note: !order && proposal ? proposal.note : "",
  };
};
