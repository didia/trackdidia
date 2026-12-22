import type {
  CreateTaskInput,
  DailyTaskStats,
  Project,
  ProjectFilters,
  ProjectStatus,
  Task,
  TaskContext,
  TaskEvent,
  TaskEventType,
  TaskFilters,
} from "../../domain/types";
import {
  cloneContext,
  cloneProject,
  cloneTask,
  createEntityId,
  getDayRange,
  isSameLocalDate,
  isSunday,
  isTaskActionableForDate,
  nowIso,
  toLocalDateString,
} from "./shared";

/** What a task write changed, for the assistant journal and undo. */
export interface TaskChange {
  before: Task;
  after: Task;
}

export interface ReconcileProjectsResult {
  eventIds: string[];
  changes: TaskChange[];
}

export interface TaskWriteResult {
  task: Task;
  eventIds: string[];
  /** Other tasks this write changed (a Planned task promoted, a queue compacted). */
  sideEffects: TaskChange[];
}

const eventFor = (
  taskId: string,
  type: TaskEventType,
  eventDate: string,
  metadata: Record<string, string> = {},
  dedupeKey: string | null = null,
): TaskEvent => {
  const timestamp = nowIso();
  return {
    id: createEntityId("task-event"),
    taskId,
    type,
    eventDate,
    eventAt: timestamp,
    createdAt: timestamp,
    dedupeKey,
    metadata,
  };
};

/**
 * A keyed event is the same event on every device even under another id. Its key without the task
 * id (which sync may re-point, on the marker as on the event) identifies it for a marker.
 */
const keyShape = (event: TaskEvent): string | null =>
  event.dedupeKey ? event.dedupeKey.split(event.taskId).join("{task}") : null;

/**
 * The ledger as it counts: an `event_voided` marker removes the event it names (by id, or for a
 * keyed event by key), and markers themselves are not events. Order independent, so a marker that
 * arrives before its target (sync) behaves the same. Daily counts, age, Today and project activity
 * read this. Carryover's "already written" check reads the raw ledger.
 */
export const effectiveTaskEvents = (events: readonly TaskEvent[]): TaskEvent[] => {
  const voided = new Set<string>();
  const voidedKeys = new Set<string>();
  for (const event of events) {
    if (event.type !== "event_voided") continue;
    if (event.metadata.voids) voided.add(event.metadata.voids);
    if (event.metadata.voidsKey) voidedKeys.add(`${event.taskId}|${event.metadata.voidsKey}`);
  }
  return events.filter((event) => {
    if (event.type === "event_voided" || voided.has(event.id)) return false;
    const shape = keyShape(event);
    return shape === null || !voidedKeys.has(`${event.taskId}|${shape}`);
  });
};

/**
 * The dedupe key to insert a keyed event under, given what its task already has: `null` when it is
 * already counted. A voided event keeps its key, so doing the same thing again takes the next one.
 */
export const freeDedupeKey = (
  event: TaskEvent,
  taskEvents: readonly TaskEvent[],
): string | null => {
  if (!event.dedupeKey || event.type === "event_voided") return event.dedupeKey;
  const counted = new Set(effectiveTaskEvents(taskEvents).map((candidate) => candidate.id));
  let key = event.dedupeKey;
  for (let attempt = 2; ; attempt += 1) {
    const holder = taskEvents.find((candidate) => candidate.dedupeKey === key);
    if (!holder) return key;
    if (counted.has(holder.id)) return null;
    key = `${event.dedupeKey}#${attempt}`;
  }
};

export const voidEventDedupeKey = (eventId: string): string => `void:${eventId}`;

/** Markers that void `events` (grow-only; voiding twice keeps one marker per event). */
export const buildVoidEvents = (events: readonly TaskEvent[]): TaskEvent[] =>
  events
    .filter((event) => event.type !== "event_voided")
    .map((event) => {
      const shape = keyShape(event);
      return eventFor(
        event.taskId,
        "event_voided",
        event.eventDate,
        { voids: event.id, ...(shape ? { voidsKey: shape } : {}) },
        voidEventDedupeKey(event.id),
      );
    });

export const cloneTasks = (tasks: Task[]): Task[] => tasks.map((task) => cloneTask(task));
export const cloneProjects = (projects: Project[]): Project[] =>
  projects.map((project) => cloneProject(project));
export const cloneContexts = (contexts: TaskContext[]): TaskContext[] =>
  contexts.map((context) => cloneContext(context));

export const filterTasks = (tasks: Task[], filters: TaskFilters = {}): Task[] => {
  const bucketFilter = Array.isArray(filters.bucket)
    ? filters.bucket
    : filters.bucket
      ? [filters.bucket]
      : null;
  const includeCompleted = filters.includeCompleted ?? false;
  const search = filters.search?.trim().toLowerCase();

  return tasks
    .filter((task) => {
      if (!includeCompleted && task.status !== "active") {
        return false;
      }

      if (filters.status && task.status !== filters.status) {
        return false;
      }

      if (bucketFilter && !bucketFilter.includes(task.bucket)) {
        return false;
      }

      if (
        filters.scheduledForDate &&
        !isSameLocalDate(task.scheduledFor, filters.scheduledForDate)
      ) {
        return false;
      }

      if (filters.contextId && !task.contextIds.includes(filters.contextId)) {
        return false;
      }

      if (filters.projectId && task.projectId !== filters.projectId) {
        return false;
      }

      if (search) {
        const haystack = `${task.title}\n${task.notes}`.toLowerCase();
        if (!haystack.includes(search)) {
          return false;
        }
      }

      return true;
    })
    .sort((left, right) => {
      const leftSchedule = left.scheduledFor ?? "";
      const rightSchedule = right.scheduledFor ?? "";

      if (left.bucket === "scheduled" || right.bucket === "scheduled") {
        return leftSchedule.localeCompare(rightSchedule) || left.title.localeCompare(right.title);
      }

      return right.updatedAt.localeCompare(left.updatedAt) || left.title.localeCompare(right.title);
    })
    .map((task) => cloneTask(task));
};

export const filterProjects = (projects: Project[], filters: ProjectFilters = {}): Project[] =>
  projects
    .filter((project) => !filters.status || project.status === filters.status)
    .sort((left, right) => left.title.localeCompare(right.title))
    .map((project) => cloneProject(project));

export const projectsForAssignment = (
  projects: Project[],
  currentProjectId?: string | null,
): Project[] => {
  const active = filterProjects(projects, { status: "active" });
  if (!currentProjectId || active.some((project) => project.id === currentProjectId)) {
    return active;
  }
  const current = projects.find((project) => project.id === currentProjectId);
  return current ? [...active, cloneProject(current)] : active;
};

const inactiveProjectLabels: Record<Exclude<ProjectStatus, "active">, string> = {
  on_hold: "En pause",
  completed: "Termine",
  cancelled: "Retire",
};

export const projectAssignmentLabel = (project: Project): string =>
  project.status === "active"
    ? project.title
    : `${project.title} (${inactiveProjectLabels[project.status]})`;

export const formatAssociationCopy = (
  projectTitle: string | null | undefined,
  contextNames: string[],
  noContextLabel: string,
): string => {
  const parts = [...(projectTitle ? [projectTitle] : []), ...contextNames];
  return parts.length > 0 ? parts.join(" • ") : noContextLabel;
};

export const effectiveTaskContextIds = (
  task: Pick<Task, "contextIds" | "projectId">,
  projects: readonly Pick<Project, "id" | "contextIds">[],
): string[] => {
  if (task.contextIds.length > 0) {
    return [...task.contextIds];
  }

  if (!task.projectId) {
    return [];
  }

  return [...(projects.find((project) => project.id === task.projectId)?.contextIds ?? [])];
};

const isDailyAddedEvent = (event: TaskEvent): boolean => {
  if (event.type === "task_moved_to_next_action") {
    return true;
  }

  if (event.type === "weekly_carryover") {
    return event.metadata.bucket === "next_action";
  }

  if (event.type === "task_completed") {
    return event.metadata.bucket === "scheduled";
  }

  return false;
};

const isRecurrenceReopenEvent = (event: TaskEvent): boolean =>
  (event.type === "task_moved_to_next_action" || event.type === "task_scheduled_for_day") &&
  event.metadata.recurring === "true";

/** Current-row fallback when the ledger has no completion (e.g. cancelled tasks). */
const wasClosedBeforeLocalDayFromRow = (task: Task | undefined, startMs: number): boolean => {
  if (!task) {
    return false;
  }

  if (task.completedAt) {
    const completedMs = new Date(task.completedAt).getTime();
    return Number.isFinite(completedMs) && completedMs < startMs;
  }

  if (task.status === "completed" || task.status === "cancelled") {
    const updatedMs = new Date(task.updatedAt).getTime();
    return Number.isFinite(updatedMs) && updatedMs < startMs;
  }

  return false;
};

/**
 * A task closed before this local day was not in the week's starting pile.
 * Prefer lifecycle events so a later recurrence that reuses the same task ID
 * cannot revive a stale Sunday carryover after the earlier occurrence closed.
 */
const wasClosedBeforeLocalDay = (
  taskId: string,
  events: TaskEvent[],
  date: string,
  startMs: number,
  task: Task | undefined,
): boolean => {
  let latestCloseDate: string | null = null;
  let latestReopenDate: string | null = null;

  for (const event of events) {
    if (event.taskId !== taskId || event.eventDate >= date) {
      continue;
    }

    if (event.type === "task_completed") {
      if (!latestCloseDate || event.eventDate > latestCloseDate) {
        latestCloseDate = event.eventDate;
      }
      continue;
    }

    if (isRecurrenceReopenEvent(event)) {
      if (!latestReopenDate || event.eventDate > latestReopenDate) {
        latestReopenDate = event.eventDate;
      }
    }
  }

  if (
    latestCloseDate !== null &&
    (latestReopenDate === null || latestCloseDate > latestReopenDate)
  ) {
    return true;
  }

  return wasClosedBeforeLocalDayFromRow(task, startMs);
};

const countsAsAddedOnDate = (
  event: TaskEvent,
  events: TaskEvent[],
  date: string,
  startMs: number,
  task: Task | undefined,
): boolean =>
  isDailyAddedEvent(event) && !wasClosedBeforeLocalDay(event.taskId, events, date, startMs, task);

export const buildDailyTaskStats = (
  tasks: Task[],
  events: TaskEvent[],
  date: string,
): DailyTaskStats => {
  const { startMs } = getDayRange(date);
  const tasksById = new Map(tasks.map((task) => [task.id, task] as const));
  const taskEventsToday = events.filter((event) => {
    if (event.type !== "task_completed") {
      return event.eventDate === date;
    }

    const completedAt = tasksById.get(event.taskId)?.completedAt;
    return completedAt ? toLocalDateString(completedAt) === date : event.eventDate === date;
  });

  const addedToday = new Set(
    taskEventsToday
      .filter((event) =>
        countsAsAddedOnDate(event, events, date, startMs, tasksById.get(event.taskId)),
      )
      .map((event) => event.taskId),
  );

  const completedToday = new Set(
    taskEventsToday.filter((event) => event.type === "task_completed").map((event) => event.taskId),
  );

  const startCount = tasks.filter((task) => {
    if (!isTaskActionableForDate(task, date)) {
      return false;
    }

    const createdMs = new Date(task.createdAt).getTime();
    if (!Number.isFinite(createdMs) || createdMs >= startMs) {
      return false;
    }

    if (wasClosedBeforeLocalDay(task.id, events, date, startMs, task)) {
      return false;
    }

    if (addedToday.has(task.id)) {
      return false;
    }

    return true;
  }).length;

  const tasksAdded = addedToday.size;
  const tasksCompleted = completedToday.size;

  return {
    date,
    tasksAtStart: startCount,
    tasksAdded,
    tasksCompleted,
    tasksRemaining: Math.max(0, startCount + tasksAdded - tasksCompleted),
  };
};

const collectTaskIds = (
  events: TaskEvent[],
  predicate: (event: TaskEvent) => boolean,
): string[] => {
  const seen = new Set<string>();
  const orderedIds: string[] = [];

  [...events]
    .filter(predicate)
    .sort((left, right) => right.eventAt.localeCompare(left.eventAt))
    .forEach((event) => {
      if (seen.has(event.taskId)) {
        return;
      }

      seen.add(event.taskId);
      orderedIds.push(event.taskId);
    });

  return orderedIds;
};

export const buildDailyTaskBreakdown = (
  tasks: Task[],
  events: TaskEvent[],
  date: string,
): { date: string; addedTasks: Task[]; completedTasks: Task[] } => {
  const { startMs } = getDayRange(date);
  const tasksById = new Map(tasks.map((task) => [task.id, task] as const));
  const taskEventsToday = events.filter((event) => {
    if (event.type !== "task_completed") {
      return event.eventDate === date;
    }

    const completedAt = tasksById.get(event.taskId)?.completedAt;
    return completedAt ? toLocalDateString(completedAt) === date : event.eventDate === date;
  });

  const addedTaskIds = collectTaskIds(taskEventsToday, (event) =>
    countsAsAddedOnDate(event, events, date, startMs, tasksById.get(event.taskId)),
  );
  const completedTaskIds = collectTaskIds(
    taskEventsToday,
    (event) => event.type === "task_completed",
  );

  return {
    date,
    addedTasks: addedTaskIds
      .map((taskId) => tasksById.get(taskId))
      .filter((task): task is Task => Boolean(task))
      .map((task) => cloneTask(task)),
    completedTasks: completedTaskIds
      .map((taskId) => tasksById.get(taskId))
      .filter((task): task is Task => Boolean(task))
      .map((task) => cloneTask(task)),
  };
};

export const buildLifecycleEvents = (previous: Task | null, next: Task): TaskEvent[] => {
  const updateEventDate = toLocalDateString(next.updatedAt);
  const creationEventDate = toLocalDateString(next.createdAt);
  const events: TaskEvent[] = [];

  if (!previous) {
    events.push(eventFor(next.id, "task_created", creationEventDate, { bucket: next.bucket }));

    if (next.status === "active" && next.bucket === "next_action") {
      events.push(
        eventFor(next.id, "task_moved_to_next_action", creationEventDate, { bucket: next.bucket }),
      );
    }

    if (next.status === "active" && next.bucket === "waiting_for") {
      events.push(
        eventFor(next.id, "task_moved_to_waiting_for", creationEventDate, { bucket: next.bucket }),
      );
    }

    if (
      next.status === "active" &&
      next.bucket === "scheduled" &&
      isSameLocalDate(next.scheduledFor, creationEventDate)
    ) {
      events.push(
        eventFor(next.id, "task_scheduled_for_day", creationEventDate, {
          scheduledFor: next.scheduledFor ?? "",
        }),
      );
    }

    return events;
  }

  if (previous.status !== "completed" && next.status === "completed") {
    events.push(
      eventFor(next.id, "task_completed", toLocalDateString(next.completedAt ?? next.updatedAt), {
        bucket: next.bucket,
      }),
    );
  }

  if (
    next.isRecurringInstance &&
    previous.recurrenceDueDate !== next.recurrenceDueDate &&
    next.status === "active" &&
    next.recurrenceDueDate
  ) {
    if (next.bucket === "next_action") {
      events.push(
        eventFor(next.id, "task_moved_to_next_action", next.recurrenceDueDate, {
          recurring: "true",
        }),
      );
    }

    if (next.bucket === "scheduled") {
      events.push(
        eventFor(next.id, "task_scheduled_for_day", next.recurrenceDueDate, {
          scheduledFor: next.scheduledFor ?? "",
          recurring: "true",
        }),
      );
    }
  }

  if (
    previous.bucket !== "next_action" &&
    next.bucket === "next_action" &&
    next.status === "active"
  ) {
    events.push(
      eventFor(next.id, "task_moved_to_next_action", updateEventDate, { from: previous.bucket }),
    );
  }

  if (
    previous.bucket !== "waiting_for" &&
    next.bucket === "waiting_for" &&
    next.status === "active"
  ) {
    events.push(
      eventFor(next.id, "task_moved_to_waiting_for", updateEventDate, { from: previous.bucket }),
    );
  }

  if (
    next.status === "active" &&
    next.bucket === "scheduled" &&
    isSameLocalDate(next.scheduledFor, updateEventDate) &&
    (previous.bucket !== "scheduled" || previous.scheduledFor !== next.scheduledFor)
  ) {
    events.push(
      eventFor(next.id, "task_scheduled_for_day", updateEventDate, {
        scheduledFor: next.scheduledFor ?? "",
      }),
    );
  }

  // A recurring instance pulled BACK to an earlier due date (`prepareRecurringGeneration` on a laptop
  // whose local day is behind another's) reopens that day for this device. The ledger is grow-only and
  // syncs, and a pull-back can repeat once per exchange, so its events get a stable key: the first one
  // is kept (single-device behavior is unchanged) and the repeats are dropped by `persistEvents`
  // instead of piling up and resetting the task's age every time.
  const pulledBack =
    next.isRecurringInstance &&
    previous.isRecurringInstance &&
    Boolean(previous.recurrenceDueDate) &&
    Boolean(next.recurrenceDueDate) &&
    (next.recurrenceDueDate as string) < (previous.recurrenceDueDate as string);
  return pulledBack
    ? events.map((event) =>
        event.type === "task_completed"
          ? event
          : { ...event, dedupeKey: `${event.type}:pullback:${next.id}:${next.recurrenceDueDate}` },
      )
    : events;
};

export const buildCarryoverEvents = (
  tasks: Task[],
  existingEvents: TaskEvent[],
  weekStartDate: string,
): TaskEvent[] => {
  if (!isSunday(weekStartDate)) {
    return [];
  }

  const existingKeys = new Set(existingEvents.map((event) => event.dedupeKey).filter(Boolean));
  const { startMs } = getDayRange(weekStartDate);

  return tasks
    .filter((task) => {
      if (task.status !== "active") {
        return false;
      }

      if (task.bucket !== "next_action" && task.bucket !== "scheduled") {
        return false;
      }

      const createdMs = new Date(task.createdAt).getTime();
      if (!Number.isFinite(createdMs) || createdMs >= startMs) {
        return false;
      }

      if (task.completedAt) {
        const completedMs = new Date(task.completedAt).getTime();
        if (Number.isFinite(completedMs) && completedMs < startMs) {
          return false;
        }
      }

      return true;
    })
    .map((task) =>
      eventFor(
        task.id,
        "weekly_carryover",
        weekStartDate,
        { bucket: task.bucket },
        `weekly_carryover:${weekStartDate}:${task.id}`,
      ),
    )
    .filter((event) => !existingKeys.has(event.dedupeKey));
};

export const createTaskFromInput = (input: CreateTaskInput): Task => {
  const timestamp = nowIso();

  return {
    id: input.id ?? createEntityId("task"),
    title: input.title.trim(),
    notes: input.notes?.trim() ?? "",
    status: "active",
    // `input.bucket` is the requested bucket and always wins. Only fall back to inferring
    // "scheduled" from a supplied `scheduledFor` when the caller did not request a bucket
    // at all; a Planned task with a planned date/time must stay Planned.
    bucket: input.bucket ?? (input.scheduledFor ? "scheduled" : "inbox"),
    contextIds: [...(input.contextIds ?? [])],
    projectId: input.projectId ?? null,
    parentTaskId: input.parentTaskId ?? null,
    scheduledFor: input.scheduledFor ?? null,
    deadline: input.deadline ?? null,
    recurringTemplateId: input.recurringTemplateId ?? null,
    recurrenceDueDate: input.recurrenceDueDate ?? null,
    isRecurringInstance: input.isRecurringInstance ?? false,
    completedAt: null,
    recurrenceGroupId: null,
    pendingPastRecurrences: 0,
    plannedOrder: null,
    source: input.source ?? "manual",
    sourceExternalId: input.sourceExternalId ?? null,
    sourceUrl: input.sourceUrl ?? null,
    createdAt: input.createdAt ?? timestamp,
    updatedAt: input.updatedAt ?? timestamp,
  };
};
