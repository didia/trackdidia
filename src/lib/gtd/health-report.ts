import { t } from "../../i18n";
import {
  AGING_WAITING_FOR_DAYS,
  DEADLINE_CLUSTER_MIN,
  DEADLINE_CLUSTER_SPAN_DAYS,
  DEADLINE_LOOKAHEAD_DAYS,
  HEALTH_WINDOW_DAYS,
  INBOX_AGING_DAYS,
  INBOX_AGING_WATCH_DAYS,
  INBOX_BACKLOG_WATCH,
  SCHEDULED_DAY_MAX,
  SCHEDULED_LOOKAHEAD_DAYS,
  STALE_NEXT_ACTION_DAYS,
} from "../../domain/insights/constants";
import {
  computeFocusQualityFindings,
  type FocusQualityFindingKind,
} from "../../domain/insights/focus-quality";
import {
  computeGtdHealthFindings,
  type GtdHealthFinding,
  type GtdHealthFindingKind,
} from "../../domain/insights/gtd-health";
import type {
  PomodoroSessionDetails,
  Project,
  Task,
  TaskBucket,
  TaskContext,
  TaskEvent,
} from "../../domain/types";
import { addDays, toLocalDateString } from "../date";
import { effectiveTaskContextIds } from "./engine";
import { daysBetweenLocalDates, nextActionAgeDays } from "./next-action-age";
import { isTaskScheduledForDate } from "./shared";

export type GtdHealthReportKind =
  | GtdHealthFindingKind
  | FocusQualityFindingKind
  | "inbox_aging"
  | "deadline_cluster"
  | "scheduled_overload";

export type GtdHealthItem =
  | {
      type: "task";
      id: string;
      title: string;
      bucket: TaskBucket;
      projectId: string | null;
      contextIds: string[];
      ageDays?: number;
      deadline?: string | null;
      scheduledDate?: string | null;
      hasDeadline?: boolean;
    }
  | { type: "project"; id: string; title: string; contextIds: string[] }
  | { type: "day"; date: string; count: number; taskIds: string[] };

export interface GtdHealthReportFinding {
  kind: GtdHealthReportKind;
  severity: "watch" | "info" | "positive";
  value: number;
  threshold: number | null;
  sampleSize: number;
  meaningful: boolean;
  label: string;
  items: GtdHealthItem[];
}

export interface GtdHealthReport {
  generatedAt: string;
  window: { from: string; to: string; days: number };
  counts: {
    inbox: number;
    nextAction: number;
    scheduled: number;
    waitingFor: number;
    somedayMaybe: number;
    reference: number;
    planned: number;
    activeProjects: number;
  };
  findings: GtdHealthReportFinding[];
  top: GtdHealthReportFinding | null;
}

export interface GtdHealthInput {
  tasks: Task[];
  projects: Project[];
  contexts: TaskContext[];
  events?: TaskEvent[];
  sessions?: PomodoroSessionDetails[];
  now: string;
  windowDays?: number;
}

const severityRank = { watch: 0, info: 1, positive: 2 } as const;

/**
 * The GTD health report: the six existing findings, refined, plus the new ones. Pure. The AI
 * snapshots keep calling `computeGtdHealthFindings`, so their payloads do not change.
 */
export const buildGtdHealthReport = (input: GtdHealthInput): GtdHealthReport => {
  const { tasks, projects, now } = input;
  const events = input.events;
  const windowDays = input.windowDays ?? HEALTH_WINDOW_DAYS;
  const today = toLocalDateString(now);
  const active = tasks.filter((task) => task.status === "active");
  const inBucket = (bucket: TaskBucket) => active.filter((task) => task.bucket === bucket);
  const tasksById = new Map(tasks.map((task) => [task.id, task]));
  const activeProjects = projects.filter((project) => project.status === "active");

  // With the contexts a task inherits from its project, as the lists show it.
  const taskItem = (
    task: Task,
    extra: Partial<Extract<GtdHealthItem, { type: "task" }>> = {},
  ): GtdHealthItem => ({
    type: "task",
    id: task.id,
    title: task.title,
    bucket: task.bucket,
    projectId: task.projectId,
    contextIds: [...effectiveTaskContextIds(task, projects)],
    ...extra,
  });

  const legacy = new Map(
    computeGtdHealthFindings(tasks, projects, now).map((finding) => [finding.kind, finding]),
  );
  const fromLegacy = (
    kind: GtdHealthFindingKind,
    threshold: number | null,
    items: GtdHealthItem[],
    overrides: Partial<GtdHealthReportFinding> = {},
  ): GtdHealthReportFinding => {
    const finding = legacy.get(kind) as GtdHealthFinding;
    return {
      kind,
      severity: finding.severity,
      value: finding.value,
      threshold,
      sampleSize: finding.sampleSize,
      meaningful: finding.sampleSize > 0,
      label: finding.label,
      items,
      ...overrides,
    };
  };
  const taskItems = (ids: string[], extra?: (task: Task) => object): GtdHealthItem[] =>
    ids.flatMap((id) => {
      const task = tasksById.get(id);
      return task ? [taskItem(task, extra?.(task))] : [];
    });

  const findings: GtdHealthReportFinding[] = [];

  const inbox = inBucket("inbox");
  findings.push(
    fromLegacy(
      "inbox_backlog",
      INBOX_BACKLOG_WATCH,
      inbox.map((task) => taskItem(task)),
      { severity: inbox.length > INBOX_BACKLOG_WATCH ? "watch" : "info" },
    ),
  );

  const agedInbox = inbox
    .map((task) => ({
      task,
      ageDays: daysBetweenLocalDates(toLocalDateString(task.createdAt), today),
    }))
    .filter((entry) => entry.ageDays > INBOX_AGING_DAYS)
    .sort((a, b) => b.ageDays - a.ageDays);
  findings.push({
    kind: "inbox_aging",
    severity: agedInbox.some((entry) => entry.ageDays > INBOX_AGING_WATCH_DAYS) ? "watch" : "info",
    value: agedInbox.length,
    threshold: INBOX_AGING_DAYS,
    sampleSize: inbox.length,
    meaningful: inbox.length > 0,
    label: t("report.inboxAging", {
      ns: "insights",
      count: agedInbox.length,
      days: INBOX_AGING_DAYS,
    }),
    items: agedInbox.map(({ task, ageDays }) => taskItem(task, { ageDays })),
  });

  // The Planned queue promotes by itself, so a project with one is not stalled.
  const movingProjectIds = new Set(
    active
      .filter((task) => task.bucket === "next_action" || task.bucket === "planned")
      .map((task) => task.projectId),
  );
  const stalled = activeProjects.filter((project) => !movingProjectIds.has(project.id));
  findings.push(
    fromLegacy(
      "projects_without_next_action",
      0,
      stalled.map((project) => ({
        type: "project",
        id: project.id,
        title: project.title,
        contextIds: [...project.contextIds],
      })),
      {
        value: stalled.length,
        severity: stalled.length > 0 ? "watch" : "info",
        label: t("report.projectsWithoutNext", { ns: "insights", count: stalled.length }),
      },
    ),
  );

  const nextActions = inBucket("next_action");
  const stale = nextActions
    .map((task) => ({
      task,
      ageDays: events
        ? nextActionAgeDays(task, events, today)
        : daysBetweenLocalDates(toLocalDateString(task.updatedAt), today),
    }))
    .filter((entry) => entry.ageDays > STALE_NEXT_ACTION_DAYS)
    .sort((a, b) => b.ageDays - a.ageDays);
  findings.push(
    fromLegacy(
      "stale_next_actions",
      STALE_NEXT_ACTION_DAYS,
      stale.map(({ task, ageDays }) => taskItem(task, { ageDays })),
      {
        value: stale.length,
        severity: stale.length > 0 ? "watch" : "info",
        label: t("report.staleNextActions", {
          ns: "insights",
          count: stale.length,
          days: STALE_NEXT_ACTION_DAYS,
        }),
      },
    ),
  );

  const waiting = (legacy.get("aging_waiting_for") as GtdHealthFinding).taskIds;
  findings.push(
    fromLegacy(
      "aging_waiting_for",
      AGING_WAITING_FOR_DAYS,
      taskItems(waiting, (task) => ({
        hasDeadline: task.deadline !== null,
        deadline: task.deadline,
        ageDays: daysBetweenLocalDates(toLocalDateString(task.updatedAt), today),
      })).sort((a, b) =>
        a.type === "task" && b.type === "task" ? Number(a.hasDeadline) - Number(b.hasDeadline) : 0,
      ),
    ),
  );

  findings.push(
    fromLegacy(
      "overdue_deadlines",
      0,
      taskItems((legacy.get("overdue_deadlines") as GtdHealthFinding).taskIds, (task) => ({
        deadline: task.deadline,
      })),
    ),
  );

  const horizon = addDays(today, DEADLINE_LOOKAHEAD_DAYS - 1);
  const upcoming = active.filter(
    (task) => task.deadline !== null && task.deadline >= today && task.deadline <= horizon,
  );
  let densest = { from: today, to: today, tasks: [] as Task[] };
  for (let offset = 0; offset <= DEADLINE_LOOKAHEAD_DAYS - DEADLINE_CLUSTER_SPAN_DAYS; offset++) {
    const from = addDays(today, offset);
    const to = addDays(from, DEADLINE_CLUSTER_SPAN_DAYS - 1);
    const inside = upcoming.filter(
      (task) => (task.deadline as string) >= from && (task.deadline as string) <= to,
    );
    if (inside.length > densest.tasks.length) densest = { from, to, tasks: inside };
  }
  const clustered = densest.tasks.length >= DEADLINE_CLUSTER_MIN;
  findings.push({
    kind: "deadline_cluster",
    severity: clustered ? "watch" : "info",
    value: densest.tasks.length,
    threshold: DEADLINE_CLUSTER_MIN,
    sampleSize: upcoming.length,
    meaningful: upcoming.length > 0,
    label: clustered
      ? t("report.deadlineCluster", {
          ns: "insights",
          count: densest.tasks.length,
          from: densest.from,
          to: densest.to,
        })
      : t("report.deadlineClusterNone", { ns: "insights" }),
    items: clustered
      ? [...densest.tasks]
          .sort((a, b) => (a.deadline as string).localeCompare(b.deadline as string))
          .map((task) => taskItem(task, { deadline: task.deadline }))
      : [],
  });

  const overloaded: GtdHealthItem[] = [];
  let scheduledAhead = 0;
  for (let offset = 0; offset < SCHEDULED_LOOKAHEAD_DAYS; offset++) {
    const date = addDays(today, offset);
    const dated = active.filter((task) => isTaskScheduledForDate(task, date));
    scheduledAhead += dated.length;
    if (dated.length >= SCHEDULED_DAY_MAX) {
      overloaded.push({
        type: "day",
        date,
        count: dated.length,
        taskIds: dated.map((task) => task.id),
      });
    }
  }
  findings.push({
    kind: "scheduled_overload",
    severity: overloaded.length > 0 ? "watch" : "info",
    value: overloaded.length,
    threshold: SCHEDULED_DAY_MAX,
    sampleSize: scheduledAhead,
    meaningful: scheduledAhead > 0,
    label: t("report.scheduledOverload", {
      ns: "insights",
      count: overloaded.length,
      max: SCHEDULED_DAY_MAX,
    }),
    items: overloaded,
  });

  findings.push(
    fromLegacy(
      "scheduled_vs_completed_ratio",
      null,
      taskItems(
        inBucket("scheduled").map((task) => task.id),
        (task) => ({
          scheduledDate: task.scheduledFor ? toLocalDateString(task.scheduledFor) : null,
        }),
      ),
    ),
  );

  if (input.sessions) {
    const from = addDays(today, -(windowDays - 1));
    const inWindow = input.sessions.filter(
      (session) => session.date >= from && session.date <= today,
    );
    findings.push(
      ...computeFocusQualityFindings(inWindow, now).map((finding) => ({ ...finding, items: [] })),
    );
  }

  findings.sort((a, b) => severityRank[a.severity] - severityRank[b.severity] || b.value - a.value);

  return {
    generatedAt: now,
    window: { from: addDays(today, -(windowDays - 1)), to: today, days: windowDays },
    counts: {
      inbox: inbox.length,
      nextAction: nextActions.length,
      scheduled: inBucket("scheduled").length,
      waitingFor: inBucket("waiting_for").length,
      somedayMaybe: inBucket("someday_maybe").length,
      reference: inBucket("reference").length,
      planned: inBucket("planned").length,
      activeProjects: activeProjects.length,
    },
    findings,
    top: findings.find((finding) => finding.meaningful && finding.value > 0) ?? null,
  };
};
