import { addDays, toLocalDateString } from "../../lib/date";
import { findMissingMetricKeys, findUnansweredPrincipleKeys } from "../daily-entry";
import { metricDefinitions, principleDefinitions } from "../definitions";
import { selectTodayTasks } from "../today-tasks";
import type {
  DailyEntry,
  MetricKey,
  PomodoroSessionDetails,
  PrincipleKey,
  Task,
  TaskEvent,
} from "../types";

export interface EveningPrepInput {
  date: string;
  entry: DailyEntry;
  /** Completed tasks included. */
  tasks: readonly Task[];
  events: readonly TaskEvent[];
  /** The Pomodoro sessions of the day. */
  sessions: readonly PomodoroSessionDetails[];
  /** Picked for the day itself. */
  todayPriorities: readonly string[];
  /** Picked for the day after. */
  tomorrowPriorities: readonly string[];
}

export type FocusReason = "picked" | "due" | "unfinished" | "late";

export interface EveningPrep {
  known: {
    metrics: MetricKey[];
    principles: PrincipleKey[];
    completed: Task[];
    focusSessions: number;
  };
  missing: { metrics: MetricKey[]; principles: PrincipleKey[] };
  /** Picked, due or worked on today, and still open. */
  unfinished: Task[];
  late: Task[];
  inboxCount: number;
  /** What tomorrow could start with. Never written without a tap. */
  defaultFocus: { task: Task; reason: FocusReason } | null;
}

/** What the evening already knows and what is left to say, without any model. */
export const buildEveningPrep = (input: EveningPrepInput): EveningPrep => {
  const { date, entry, tasks, events, sessions } = input;
  const open = new Map(
    tasks.filter((task) => task.status === "active").map((task) => [task.id, task]),
  );
  const openAmong = (ids: readonly string[]) =>
    ids.flatMap((id) => {
      const task = open.get(id);
      return task ? [task] : [];
    });

  const focused = sessions.filter(
    (session) => session.kind === "focus" && session.status !== "cancelled",
  );
  const workedOn = focused.flatMap((session) =>
    session.segments.flatMap((segment) => (segment.taskId ? [segment.taskId] : [])),
  );
  const today = selectTodayTasks(tasks, events, date);
  const unfinishedIds = new Set([
    ...openAmong(input.todayPriorities).map((task) => task.id),
    ...openAmong(workedOn).map((task) => task.id),
    ...today.today.map((task) => task.id),
  ]);
  const lateIds = new Set(today.late.map((task) => task.id));
  const unfinished = openAmong([...unfinishedIds]).filter((task) => !lateIds.has(task.id));

  const tomorrow = addDays(date, 1);
  const candidates: Array<[FocusReason, Task | undefined]> = [
    ["picked", openAmong(input.tomorrowPriorities)[0]],
    [
      "due",
      // The lists Today draws from: something waited on or set aside is not tomorrow's focus.
      [...open.values()].find(
        (task) =>
          (task.bucket === "next_action" || task.bucket === "scheduled") &&
          (task.scheduledFor === tomorrow || task.deadline === tomorrow),
      ),
    ],
    ["unfinished", unfinished[0]],
    ["late", today.late[0]],
  ];
  const picked = candidates.find(([, task]) => task);

  const missingMetrics = findMissingMetricKeys(entry);
  const missingPrinciples = findUnansweredPrincipleKeys(entry);

  return {
    known: {
      metrics: metricDefinitions
        .map(({ key }) => key)
        .filter((key) => !missingMetrics.includes(key)),
      principles: principleDefinitions
        .map(({ key }) => key)
        .filter((key) => !missingPrinciples.includes(key)),
      completed: tasks.filter(
        (task) =>
          task.status === "completed" &&
          task.completedAt !== null &&
          toLocalDateString(task.completedAt) === date,
      ),
      focusSessions: focused.filter((session) => session.status === "completed").length,
    },
    missing: { metrics: missingMetrics, principles: missingPrinciples },
    unfinished,
    late: today.late,
    inboxCount: [...open.values()].filter((task) => task.bucket === "inbox").length,
    defaultFocus: picked ? { reason: picked[0], task: picked[1] as Task } : null,
  };
};
