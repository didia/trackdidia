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
import { addDays, getTodayDate } from "./date";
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

export const planTask = (
  task: Task,
  tasks: readonly Task[],
  sessions: readonly PomodoroSessionDetails[],
): PlanTask => ({
  id: task.id,
  minutes:
    task.estimateMinutes ?? suggestEstimateMinutes(task, tasks, sessions) ?? DEFAULT_TASK_MINUTES,
  estimated: Boolean(task.estimateMinutes),
});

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
  const { dayPlanProposal } = settings;
  const proposal = dayPlanProposal.date === date ? dayPlanProposal : null;
  const ids = order ?? proposal?.taskIds ?? defaultDayOrder(tasks, events, settings, date);
  // A proposal made this morning still holds the priorities picked since.
  const extra =
    !order && proposal
      ? prioritiesFor(settings, date).filter((id) => !proposal.taskIds.includes(id))
      : [];
  const planned = [...ids, ...extra]
    .map((id) => byId.get(id))
    .filter((task): task is Task => task?.status === "active");
  return {
    plan: buildDayPlan({
      date,
      now,
      workHours: settings.workHours,
      busy: settings.busyTimes.ranges,
      tasks: planned.map((task) => planTask(task, tasks, sessions)),
    }),
    tasks: byId,
    proposed: !order && proposal !== null,
    note: !order && proposal ? proposal.note : "",
  };
};
