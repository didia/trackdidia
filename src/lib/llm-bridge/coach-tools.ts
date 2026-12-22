/** Read-only tools a client coaches from (spec `work-coach.md`, layer 2). */
import { HEALTH_WINDOW_DAYS } from "../../domain/insights/constants";
import { segmentDurationMs, workedSegments } from "../../domain/insights/focus-quality";
import type { PomodoroSessionDetails, Task } from "../../domain/types";
import { addDays, getTodayDate, isValidLocalDate, toLocalDateString } from "../date";
import { buildTaskActivityRange } from "../gtd/activity-range";
import { loadGtdHealthInput } from "../gtd/health-input";
import { buildGtdHealthReport, type GtdHealthItem } from "../gtd/health-report";
import { nowIso } from "../gtd/shared";
import { summarizePomodoroRange } from "../pomodoro/range";
import type { AppRepository } from "../storage/repository";
import {
  type Args,
  type BridgeAccess,
  type BridgeTool,
  boundedInteger,
  optionalString,
  textResult,
} from "./common";
import { loadVisibility } from "./visibility";

const MASKED = "(masqué)";

const dateProperty = (description: string) => ({ type: "string", description });

export const COACH_TOOLS: BridgeTool[] = [
  {
    name: "get_gtd_health",
    requires: { section: "tasks" },
    description:
      "Deterministic GTD health check of the user's TrackDidia list: inbox backlog and age, " +
      "projects without a next action, stale next actions, aging waiting-for items, deadline " +
      "clusters, scheduled overload, and Pomodoro focus quality over the last N days. " +
      "Ages based on last edit are approximate. Read-only. Start a coaching session with this.",
    inputSchema: {
      type: "object",
      properties: {
        windowDays: { type: "integer", minimum: 7, maximum: 28 },
        itemLimit: { type: "integer", minimum: 0, maximum: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_pomodoro_stats",
    requires: { section: "tasks" },
    description:
      "Pomodoro focus statistics for a local date range (max 31 days): completed and cancelled " +
      "focus sessions, focus minutes, task switches per focus, and where the time went (by task " +
      "and by project). 'current' is the timer running on this computer. Read-only.",
    inputSchema: {
      type: "object",
      properties: {
        from: dateProperty("YYYY-MM-DD, defaults to six days before 'to'."),
        to: dateProperty("YYYY-MM-DD, defaults to today."),
        top: { type: "integer", minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_pomodoro_sessions",
    requires: { section: "tasks" },
    description:
      "Pomodoro session history for a local date range (max 7 days), newest first, with the " +
      "task or activity worked on in each segment. Read-only.",
    inputSchema: {
      type: "object",
      properties: {
        from: dateProperty("YYYY-MM-DD, defaults to 'to'."),
        to: dateProperty("YYYY-MM-DD, defaults to today."),
        kind: { type: "string", enum: ["focus", "break", "all"] },
        limit: { type: "integer", minimum: 1, maximum: 200 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_task_activity",
    requires: { section: "tasks" },
    description:
      "What happened in the GTD list over a local date range (max 31 days): per-day tasks at " +
      "start, added, completed and remaining (the same numbers as TrackDidia's daily metrics), " +
      "plus the tasks completed in the range. Daily numbers cover the whole list, so they may " +
      "not match the titles when contexts are hidden. 'cancelled' is approximate. Read-only.",
    inputSchema: {
      type: "object",
      properties: {
        from: dateProperty("YYYY-MM-DD, defaults to six days before 'to'."),
        to: dateProperty("YYYY-MM-DD, defaults to today."),
        completedLimit: { type: "integer", minimum: 0, maximum: 200 },
      },
      additionalProperties: false,
    },
  },
];

const readRange = (args: Args, defaultSpan: number, maxSpan: number) => {
  const today = getTodayDate();
  const to = optionalString(args, "to", 10) ?? today;
  if (!isValidLocalDate(to)) throw new Error("to must be a valid YYYY-MM-DD date");
  if (to > today) throw new Error("to cannot be in the future");
  const from = optionalString(args, "from", 10) ?? addDays(to, -(defaultSpan - 1));
  if (!isValidLocalDate(from)) throw new Error("from must be a valid YYYY-MM-DD date");
  if (from > to) throw new Error("from must not be after to");
  if (from < addDays(to, -(maxSpan - 1))) {
    throw new Error(`The range cannot exceed ${maxSpan} days`);
  }
  return { from, to };
};

const loadTasks = (repository: AppRepository) => repository.listTasks({ includeCompleted: true });

/** Project titles and context names are the `names` section: without it they are left out. */
const showsNames = (access: BridgeAccess) => access.sections.includes("names");

const getGtdHealth = async (repository: AppRepository, args: Args, access: BridgeAccess) => {
  const windowDays = boundedInteger(args, "windowDays", HEALTH_WINDOW_DAYS, 7, 28);
  const itemLimit = boundedInteger(args, "itemLimit", 10, 0, 50);
  const input = await loadGtdHealthInput(repository, nowIso(), windowDays);
  const { visibility } = await loadVisibility(repository);

  const tasks = input.tasks.filter((task) => !visibility.isHiddenTask(task));
  const visibleIds = new Set(tasks.map((task) => task.id));
  const report = buildGtdHealthReport({
    ...input,
    tasks,
    projects: visibility.visibleProjects,
    contexts: visibility.visibleContexts,
    // Events of hidden tasks must not count; those of deleted tasks have no task to show anyway.
    events: input.events?.filter((event) => visibleIds.has(event.taskId)),
  });

  const names = showsNames(access);
  const contextNames = new Map(visibility.visibleContexts.map((c) => [c.id, c.name]));
  const projectTitles = new Map(visibility.visibleProjects.map((p) => [p.id, p.title]));
  const contextsOf = (ids: string[]) => ids.map((id) => contextNames.get(id) ?? id);

  const present = (item: GtdHealthItem) => {
    if (item.type === "day") return item;
    if (item.type === "project") {
      return {
        type: item.type,
        id: item.id,
        ...(names ? { title: item.title, contexts: contextsOf(item.contextIds) } : {}),
      };
    }
    const { projectId, contextIds, ...rest } = item;
    return {
      ...rest,
      ...(names
        ? {
            project: projectId ? (projectTitles.get(projectId) ?? null) : null,
            contexts: contextsOf(contextIds),
          }
        : {}),
    };
  };

  return textResult({
    generatedAt: report.generatedAt,
    window: report.window,
    filter: visibility.filterInfo(input.tasks, showsNames(access)),
    counts: report.counts,
    top: report.top?.kind ?? null,
    findings: report.findings.map((finding) => ({
      ...finding,
      items: finding.items.slice(0, itemLimit).map(present),
      truncated: finding.items.length > itemLimit,
    })),
  });
};

const summarize = (
  sessions: PomodoroSessionDetails[],
  tasks: Task[],
  visibility: Awaited<ReturnType<typeof loadVisibility>>["visibility"],
  range: { from: string; to: string },
  now: string,
) => {
  const tasksById = new Map(tasks.map((task) => [task.id, task]));
  return summarizePomodoroRange(sessions, tasks, visibility.visibleProjects, {
    ...range,
    now,
    maskedTitle: MASKED,
    isHiddenTask: (taskId) => {
      const task = tasksById.get(taskId);
      return task !== undefined && visibility.isHiddenTask(task);
    },
  });
};

/** A session segment as a client may see it. A hidden task keeps its time and loses its name. */
const segmentViewer = (
  tasks: Task[],
  visibility: Awaited<ReturnType<typeof loadVisibility>>["visibility"],
) => {
  const tasksById = new Map(tasks.map((task) => [task.id, task]));
  return (segment: { taskId: string | null; title: string | null }) => {
    if (!segment.taskId) {
      return { title: (segment.title ?? "").trim(), taskId: null, projectId: null };
    }
    const task = tasksById.get(segment.taskId);
    if (task && visibility.isHiddenTask(task)) {
      return { title: MASKED, taskId: null, projectId: null };
    }
    return {
      title: task?.title ?? segment.title ?? "",
      taskId: segment.taskId,
      projectId: task?.projectId ?? null,
    };
  };
};

const getPomodoroStats = async (repository: AppRepository, args: Args, access: BridgeAccess) => {
  const range = readRange(args, 7, 31);
  const top = boundedInteger(args, "top", 15, 1, 50);
  const now = nowIso();
  const [sessions, tasks, state, { visibility }] = await Promise.all([
    repository.listPomodoroSessionsBetween(range.from, range.to),
    loadTasks(repository),
    repository.getPomodoroState(),
    loadVisibility(repository),
  ]);
  const summary = summarize(sessions, tasks, visibility, range, now);
  const names = showsNames(access);
  const projectTitles = new Map(visibility.visibleProjects.map((p) => [p.id, p.title]));

  const active = state.activeSession;
  const view = segmentViewer(tasks, visibility);
  const activeSegment = active?.segments.at(-1);

  return textResult({
    from: summary.from,
    to: summary.to,
    filter: visibility.filterInfo(tasks, showsNames(access)),
    totals: summary.totals,
    days: summary.days,
    byTask: summary.byTask.slice(0, top).map((row) => ({
      ...(row.masked ? {} : { taskId: row.taskId }),
      title: row.title,
      ...(names && row.projectId ? { project: projectTitles.get(row.projectId) ?? null } : {}),
      minutes: row.minutes,
      sessions: row.sessions,
    })),
    byProject: summary.byProject.slice(0, top).map((row) => ({
      ...(row.masked ? {} : { projectId: row.projectId }),
      ...(names || row.masked ? { title: row.title } : {}),
      minutes: row.minutes,
      sessions: row.sessions,
    })),
    current: active
      ? {
          kind: active.kind,
          status: active.status,
          startedAt: active.startedAt,
          endsAt: active.endsAt,
          title: activeSegment ? view(activeSegment).title : null,
        }
      : null,
  });
};

/** A break has no segment: its time is the clock's, up to its planned end while it runs. */
const sessionDurationMs = (
  session: PomodoroSessionDetails,
  segments: PomodoroSessionDetails["segments"],
  now: string,
): number => {
  if (session.kind === "focus") {
    return segments.reduce((sum, segment) => sum + segmentDurationMs(segment, now), 0);
  }
  const end =
    session.completedAt ?? session.cancelledAt ?? (now < session.endsAt ? now : session.endsAt);
  return Math.max(0, Date.parse(end) - Date.parse(session.startedAt));
};

const listPomodoroSessions = async (
  repository: AppRepository,
  args: Args,
  access: BridgeAccess,
) => {
  const range = readRange(args, 1, 7);
  const kind = optionalString(args, "kind", 10) ?? "focus";
  if (kind !== "focus" && kind !== "break" && kind !== "all") {
    throw new Error("kind must be focus, break or all");
  }
  const limit = boundedInteger(args, "limit", 100, 1, 200);
  const now = nowIso();
  const [sessions, tasks, { visibility }] = await Promise.all([
    repository.listPomodoroSessionsBetween(range.from, range.to),
    loadTasks(repository),
    loadVisibility(repository),
  ]);
  const matching = sessions
    .filter((session) => kind === "all" || (session.kind === "focus") === (kind === "focus"))
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const view = segmentViewer(tasks, visibility);
  const names = showsNames(access);
  const projectTitles = new Map(visibility.visibleProjects.map((p) => [p.id, p.title]));
  const minutes = (ms: number) => Math.round(ms / 60_000);

  return textResult({
    ...range,
    filter: visibility.filterInfo(tasks, showsNames(access)),
    total: matching.length,
    returned: Math.min(matching.length, limit),
    sessions: matching.slice(0, limit).map((session) => {
      const segments = workedSegments(session, now);
      return {
        id: session.id,
        kind: session.kind,
        status: session.status,
        date: session.date,
        startedAt: session.startedAt,
        endedAt: session.completedAt ?? session.cancelledAt,
        minutes: minutes(sessionDurationMs(session, segments, now)),
        segments: segments.map((segment) => {
          const { title, taskId, projectId } = view(segment);
          return {
            title,
            taskId,
            ...(names && projectId ? { project: projectTitles.get(projectId) ?? null } : {}),
            startedAt: segment.startedAt,
            endedAt: segment.endedAt,
            minutes: minutes(segmentDurationMs(segment, now)),
          };
        }),
      };
    }),
  });
};

const getTaskActivity = async (repository: AppRepository, args: Args, access: BridgeAccess) => {
  const range = readRange(args, 7, 31);
  const limit = boundedInteger(args, "completedLimit", 50, 0, 200);
  const [tasks, events, { visibility }] = await Promise.all([
    loadTasks(repository),
    repository.listTaskEvents(),
    loadVisibility(repository),
  ]);
  const activity = buildTaskActivityRange(tasks, events, range.from, range.to);
  const names = showsNames(access);
  const projectTitles = new Map(visibility.visibleProjects.map((p) => [p.id, p.title]));
  const completed = tasks
    .filter((task) => {
      if (task.status !== "completed" || !task.completedAt || visibility.isHiddenTask(task)) {
        return false;
      }
      const date = toLocalDateString(task.completedAt);
      return date >= range.from && date <= range.to;
    })
    .sort((a, b) => (b.completedAt as string).localeCompare(a.completedAt as string));

  return textResult({
    ...range,
    filter: visibility.filterInfo(tasks, showsNames(access)),
    days: activity.days,
    totals: activity.totals,
    completed: completed.slice(0, limit).map((task) => ({
      id: task.id,
      title: task.title,
      ...(names
        ? { project: task.projectId ? (projectTitles.get(task.projectId) ?? null) : null }
        : {}),
      completedAt: task.completedAt,
    })),
    completedTruncated: completed.length > limit,
  });
};

/** `null` when the name is not one of these tools. */
export const callCoachTool = (
  repository: AppRepository,
  name: string,
  args: Args,
  access: BridgeAccess,
) => {
  switch (name) {
    case "get_gtd_health":
      return getGtdHealth(repository, args, access);
    case "get_pomodoro_stats":
      return getPomodoroStats(repository, args, access);
    case "list_pomodoro_sessions":
      return listPomodoroSessions(repository, args, access);
    case "get_task_activity":
      return getTaskActivity(repository, args, access);
    default:
      return null;
  }
};
