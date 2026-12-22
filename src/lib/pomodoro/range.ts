import {
  activityIdentity,
  activitySwitches,
  segmentDurationMs,
  workedSegments,
} from "../../domain/insights/focus-quality";
import type { PomodoroSessionDetails, Project, Task } from "../../domain/types";
import { addDays } from "../date";

export interface PomodoroRangeDay {
  date: string;
  completedFocus: number;
  cancelledFocus: number;
  focusMinutes: number;
  switches: number;
}

export interface PomodoroRangeSummary {
  from: string;
  to: string;
  totals: {
    completedFocus: number;
    cancelledFocus: number;
    focusMinutes: number;
    switchesPerFocus: number;
    offListMinutes: number;
  };
  days: PomodoroRangeDay[];
  byTask: {
    taskId: string | null;
    title: string;
    projectId: string | null;
    minutes: number;
    sessions: number;
    masked: boolean;
  }[];
  byProject: {
    projectId: string | null;
    title: string;
    minutes: number;
    sessions: number;
    masked: boolean;
  }[];
}

export interface PomodoroRangeOptions {
  from: string;
  to: string;
  now: string;
  /** Task rows the caller may not name: merged into one masked row. */
  isHiddenTask?: (taskId: string) => boolean;
  maskedTitle?: string;
  untitled?: string;
  unknownTask?: string;
}

interface Bucket {
  ms: number;
  sessions: Set<string>;
}

const MASKED_KEY = "masked";

const minutesOf = (ms: number): number => Math.round(ms / 60_000);

/**
 * Focus totals over a local date range. Minutes count completed and cancelled focus sessions;
 * `completedFocus` counts completed ones only. Shared by the bridge and the focus findings, so
 * the numbers cannot drift apart.
 */
export const summarizePomodoroRange = (
  sessions: PomodoroSessionDetails[],
  tasks: Task[],
  projects: Project[],
  options: PomodoroRangeOptions,
): PomodoroRangeSummary => {
  const {
    from,
    to,
    now,
    isHiddenTask = () => false,
    maskedTitle = "(masqué)",
    untitled = "(sans titre)",
    unknownTask = "(tâche inconnue)",
  } = options;
  const tasksById = new Map(tasks.map((task) => [task.id, task]));
  const projectTitles = new Map(projects.map((project) => [project.id, project.title]));

  const focus = sessions.filter(
    (session) =>
      session.kind === "focus" &&
      (session.status === "completed" || session.status === "cancelled") &&
      session.date >= from &&
      session.date <= to,
  );

  const days = new Map<string, PomodoroRangeDay & { ms: number }>();
  for (let date = from; date <= to; date = addDays(date, 1)) {
    days.set(date, {
      date,
      completedFocus: 0,
      cancelledFocus: 0,
      focusMinutes: 0,
      switches: 0,
      ms: 0,
    });
  }

  const byTask = new Map<string, Bucket & { taskId: string | null; label: string }>();
  const byProject = new Map<string, Bucket>();
  let totalMs = 0;
  let manualMs = 0;
  let completedSwitches = 0;
  let completedCount = 0;

  for (const session of focus) {
    const day = days.get(session.date);
    if (!day) continue;
    const switches = activitySwitches(session, now);
    day.switches += switches;
    if (session.status === "completed") {
      day.completedFocus += 1;
      completedCount += 1;
      completedSwitches += switches;
    } else {
      day.cancelledFocus += 1;
    }

    for (const segment of workedSegments(session, now)) {
      const duration = segmentDurationMs(segment, now);
      day.ms += duration;
      totalMs += duration;
      if (!segment.taskId) manualMs += duration;

      const hidden = segment.taskId !== null && isHiddenTask(segment.taskId);
      const key = hidden ? MASKED_KEY : activityIdentity(segment);
      const row = byTask.get(key) ?? {
        ms: 0,
        sessions: new Set<string>(),
        taskId: hidden ? null : segment.taskId,
        label: hidden
          ? maskedTitle
          : segment.taskId
            ? (tasksById.get(segment.taskId)?.title ?? unknownTask)
            : (segment.title ?? "").trim() || untitled,
      };
      row.ms += duration;
      row.sessions.add(session.id);
      byTask.set(key, row);

      const projectId = segment.taskId ? (tasksById.get(segment.taskId)?.projectId ?? null) : null;
      const projectKey = hidden ? MASKED_KEY : projectId;
      if (projectKey) {
        const projectRow = byProject.get(projectKey) ?? { ms: 0, sessions: new Set<string>() };
        projectRow.ms += duration;
        projectRow.sessions.add(session.id);
        byProject.set(projectKey, projectRow);
      }
    }
  }

  return {
    from,
    to,
    totals: {
      completedFocus: completedCount,
      cancelledFocus: focus.length - completedCount,
      focusMinutes: minutesOf(totalMs),
      switchesPerFocus:
        completedCount > 0 ? Math.round((completedSwitches / completedCount) * 100) / 100 : 0,
      offListMinutes: minutesOf(manualMs),
    },
    days: [...days.values()]
      .map(({ ms, ...day }) => ({ ...day, focusMinutes: minutesOf(ms) }))
      .reverse(),
    byTask: [...byTask.entries()]
      .map(([key, row]) => ({
        taskId: row.taskId,
        title: row.label,
        projectId: row.taskId ? (tasksById.get(row.taskId)?.projectId ?? null) : null,
        minutes: minutesOf(row.ms),
        sessions: row.sessions.size,
        masked: key === MASKED_KEY,
      }))
      .sort((a, b) => b.minutes - a.minutes || a.title.localeCompare(b.title)),
    byProject: [...byProject.entries()]
      .map(([key, row]) => ({
        projectId: key === MASKED_KEY ? null : key,
        title: key === MASKED_KEY ? maskedTitle : (projectTitles.get(key) ?? unknownTask),
        minutes: minutesOf(row.ms),
        sessions: row.sessions.size,
        masked: key === MASKED_KEY,
      }))
      .sort((a, b) => b.minutes - a.minutes || a.title.localeCompare(b.title)),
  };
};
