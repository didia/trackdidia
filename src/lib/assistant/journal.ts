/**
 * The one way in for every assistant write. Both repositories run these functions inside one
 * transaction each, so a change and its journal row are saved or lost together.
 */
import type { AssistantAutonomyOverrides } from "../../domain/assistant/types";
import type { AppSettings } from "../../domain/types";
import { overridesWithGrants } from "../../domain/assistant/earned";
import { toLocalDateString } from "../date";
import {
  ACTION_RETENTION_DAYS,
  MAX_APPLIED_PER_DAY,
  MAX_MERCHANT_TRANSACTIONS_APPLIED,
  MAX_CATEGORIZATIONS_PROPOSED_PER_DAY,
  MAX_CATEGORIZATIONS_APPLIED_PER_DAY,
  MAX_PROPOSED_PER_DAY,
  MAX_REASON_LENGTH,
  MAX_RUN_SUMMARY_LENGTH,
  PROPOSAL_DAYS,
  RUN_IDLE_MINUTES,
  UNDO_RETENTION_DAYS,
} from "../../domain/assistant/limits";
import {
  dayRequestEntity,
  dayRequestTarget,
  isDayRequest,
} from "../../domain/assistant/day-requests";
import {
  financeRequestEntity,
  financeRequestTarget,
  isFinanceRequest,
} from "../../domain/assistant/finance-requests";
import { decideAutonomy } from "../../domain/assistant/policy";
import { sameChangeRefused, TASK_REFUSAL_DAYS } from "../../domain/assistant/refusals";
import {
  applyTaskChanges,
  MAX_IDEMPOTENCY_KEY_LENGTH,
  applyFollowUp,
  hasFollowUpDraft,
  MAX_NOTES_LENGTH,
  requestActions,
  requestError,
  requestTaskId,
} from "../../domain/assistant/requests";
import type {
  AssistantAction,
  AssistantAnswer,
  AssistantChange,
  AssistantClient,
  AssistantDecisionInput,
  AssistantEntity,
  AssistantEntityTable,
  AssistantOutcome,
  AssistantRequest,
  AssistantRun,
  AssistantRunKind,
  AssistantRunStatus,
  AssistantSubmitInput,
  AssistantUndoConflict,
  AssistantUndoResult,
} from "../../domain/assistant/types";
import type { CreateTaskInput, Project, Task } from "../../domain/types";
import { createEntityId, nowIso } from "../gtd/shared";
import type { TaskChange, TaskWriteResult } from "../gtd/engine";
import {
  type DayHost,
  dayDataError,
  executeDay,
  readDayFields,
  replacesDayPlan,
  replacesPickedPriorities,
  writeAnswer,
  writeDayFields,
} from "./day-actions";
import {
  executeFinance,
  type FinanceHost,
  financeActions,
  financeDataError,
  financeLimitReached,
  isArchivedCategory,
  quoteFinanceRequest,
  isFinanceTable,
  merchantGroup,
  readFinanceFields,
  refusedRecently,
  writeFinanceFields,
} from "./finance-actions";

/** What the journal needs from a repository, all inside the current transaction. */
export interface AssistantHost extends DayHost, FinanceHost {
  getTask(id: string): Promise<Task | null>;
  getProject(id: string): Promise<Project | null>;
  contextIds(): Promise<string[]>;
  /**
   * Whether something else now points at a row: tracked time, subtasks, rules, today's
   * priorities, or the tasks and recurrences of a project.
   */
  isInUse(table: AssistantEntityTable, id: string): Promise<boolean>;
  /** The writers the interface uses, so lifecycle events and Planned promotion stay right. */
  createTask(input: CreateTaskInput): Promise<TaskWriteResult>;
  closeTask(task: Task, status: "completed" | "cancelled"): Promise<TaskWriteResult>;
  createProject(input: { title: string; notes: string; contextIds: string[] }): Promise<Project>;
  /** A scheduled task due by today moves to Next Actions, as the daily reconciliation would. */
  promoteIfDue(task: Task): Promise<TaskWriteResult>;
  /** Writes a row back as it was: no lifecycle event, no derived field. */
  restoreTask(task: Task): Promise<void>;
  restoreProject(project: Project): Promise<void>;
  deleteTask(id: string): Promise<void>;
  deleteProject(id: string): Promise<void>;
  voidEvents(eventIds: string[]): Promise<void>;
  reconcileProjects(projectIds: Array<string | null>): Promise<void>;
}

const DAY_MS = 86_400_000;
const after = (instant: string, ms: number): string =>
  new Date(Date.parse(instant) + ms).toISOString();

const invalid = (reason: string): AssistantOutcome => ({ status: "invalid", reason });

const SCHEDULED_PERIODS: Partial<Record<AssistantRunKind, string>> = {
  evening: "evening",
  morning: "morning",
  weekly: "week",
  monthly: "month",
};

export const startRun = async (
  host: AssistantHost,
  input: { clientId: string; kind: AssistantRunKind; scopeKey: string },
): Promise<AssistantRun> => {
  const client = await host.store.getClient(input.clientId);
  if (!client || client.revokedAt) throw new Error("Unknown or revoked assistant client");
  // A scheduled run happens once for its evening, week or month.
  const period = SCHEDULED_PERIODS[input.kind];
  if (client.preset === "loop" && period) {
    // Checked here too: removing the job can fail, or settings can come back from a backup.
    const settings = await host.settings();
    if (!settings.assistantLoopsEnabled || settings.syncProfile !== "personal") {
      throw new Error("Scheduled runs are turned off.");
    }
    const loops = new Set(
      (await host.store.listClients()).filter((item) => item.preset === "loop").map((c) => c.id),
    );
    const samePeriod = (run: AssistantRun) =>
      run.kind === input.kind && run.scopeKey === input.scopeKey && loops.has(run.clientId);
    const done = await host.store.listRuns({ status: "completed" });
    if (done.some(samePeriod)) throw new Error(`This ${period} already has a completed run.`);
    const now = nowIso();
    for (const open of (await host.store.listRuns({ status: "running" })).filter(samePeriod)) {
      // A run that stopped answering does not block a retry.
      if (!(await isIdle(host, open, now))) {
        throw new Error(`This ${period} already has a run in progress.`);
      }
    }
  }
  const run: AssistantRun = {
    id: createEntityId("assistant-run"),
    clientId: client.id,
    kind: input.kind,
    scopeKey: input.scopeKey,
    status: "running",
    summary: "",
    startedAt: nowIso(),
    endedAt: null,
  };
  await host.store.saveRun(run);
  return run;
};

export const finishRun = async (
  host: AssistantHost,
  id: string,
  status: AssistantRunStatus,
  summary: string,
): Promise<AssistantRun> => {
  const run = await host.store.getRun(id);
  if (!run) throw new Error(`Assistant run not found: ${id}`);
  if (run.status !== "running") return run;
  const finished: AssistantRun = {
    ...run,
    status,
    summary: summary.slice(0, MAX_RUN_SUMMARY_LENGTH),
    endedAt: nowIso(),
  };
  await host.store.saveRun(finished);
  return finished;
};

const lastActivity = async (host: AssistantHost, run: AssistantRun): Promise<string> => {
  const [latest] = await host.store.listActions({ runId: run.id, limit: 1 });
  return latest && latest.createdAt > run.startedAt ? latest.createdAt : run.startedAt;
};

const isIdle = async (host: AssistantHost, run: AssistantRun, now: string): Promise<boolean> =>
  after(await lastActivity(host, run), RUN_IDLE_MINUTES * 60_000) < now;

const groupOf = (host: AssistantHost, request: AssistantRequest): Promise<string | null> =>
  isFinanceRequest(request) ? merchantGroup(host, request) : Promise.resolve(null);

/**
 * How many changes a list of actions amounts to: up to 50 transactions of one merchant given one
 * category count once, and the lot the decided change still fits in does not count.
 */
const countChanges = async (
  host: AssistantHost,
  actions: readonly AssistantAction[],
  joining: string | null,
): Promise<number> => {
  const groups = new Map<string, number>();
  let count = 0;
  for (const action of actions) {
    const group = await groupOf(host, action.request);
    if (group === null) count += 1;
    else groups.set(group, (groups.get(group) ?? 0) + 1);
  }
  for (const size of groups.values()) {
    count += Math.ceil(size / MAX_MERCHANT_TRANSACTIONS_APPLIED);
  }
  const joined = joining === null ? 0 : (groups.get(joining) ?? 0);
  return joined % MAX_MERCHANT_TRANSACTIONS_APPLIED === 0 ? count : count - 1;
};

/** Undone actions still count: undoing does not give a run more room. */
const runCounters = async (
  host: AssistantHost,
  actions: readonly AssistantAction[],
  joining: string | null,
) => {
  const changes = actions.filter((action) => action.actionType !== "ask_question");
  const isApplied = (action: AssistantAction) =>
    action.status === "applied" || (action.status === "undone" && !action.decidedAt);
  const openQuestions = actions.filter(
    (action) => action.actionType === "ask_question" && action.status === "proposed",
  ).length;
  return {
    applied: await countChanges(host, changes.filter(isApplied), joining),
    proposed: await countChanges(
      host,
      changes.filter((action) => !isApplied(action)),
      joining,
    ),
    openQuestions,
  };
};

const CATEGORIZATION_ACTIONS: readonly string[] = [
  "categorize_transaction",
  "recategorize_user_transaction",
];

const startOfDay = (now: string): string => {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  return midnight.toISOString();
};

/** Whether the day's room is used up, whatever the run. A capture in the Inbox never is. */
const dayIsFull = async (
  host: AssistantHost,
  clientId: string,
  actionType: string,
  kind: "apply" | "propose",
  now: string,
  joining: string | null,
): Promise<boolean> => {
  if (actionType === "add_to_inbox") return false;
  const actions = (
    await host.store.listActions({ clientId, createdAfter: startOfDay(now) })
  ).filter((action) => action.actionType !== "add_to_inbox");
  const waited = (action: AssistantAction) => action.expiresAt !== null;
  const same = actions.filter((action) => waited(action) === (kind === "propose"));
  if (
    CATEGORIZATION_ACTIONS.includes(actionType) &&
    same.filter((action) => action.request.type === "categorize_transaction").length >=
      (kind === "propose"
        ? MAX_CATEGORIZATIONS_PROPOSED_PER_DAY
        : MAX_CATEGORIZATIONS_APPLIED_PER_DAY)
  ) {
    return true;
  }
  return (
    (await countChanges(host, same, joining)) >=
    (kind === "propose" ? MAX_PROPOSED_PER_DAY : MAX_APPLIED_PER_DAY)
  );
};

const taskEntity = (task: Task): AssistantEntity => ({
  table: "gtd_tasks",
  id: task.id,
  updatedAt: task.updatedAt,
  value: task,
});

const isTaskTable = (table: AssistantEntityTable): boolean =>
  table === "gtd_tasks" || table === "gtd_projects";

const loadEntity = async (
  host: AssistantHost,
  table: AssistantEntityTable,
  id: string,
): Promise<AssistantEntity | null> => {
  // Your day and reviews are never handed back: only where the change went.
  if (!isTaskTable(table)) return { table, id, updatedAt: "", value: null };
  const value = table === "gtd_tasks" ? await host.getTask(id) : await host.getProject(id);
  return value ? { table, id, updatedAt: value.updatedAt, value } : null;
};

const storedOutcome = async (
  host: AssistantHost,
  action: AssistantAction,
): Promise<AssistantOutcome> => {
  switch (action.status) {
    case "proposed":
      return { status: "proposed", actionId: action.id, expiresAt: action.expiresAt ?? "" };
    case "applied":
    case "accepted":
    case "answered": {
      const entity = await loadEntity(host, action.entityType, action.entityId);
      return entity
        ? { status: "applied", actionId: action.id, entity, updatedAt: entity.updatedAt }
        : { status: "undone", actionId: action.id };
    }
    default:
      return { status: action.status, actionId: action.id };
  }
};

const stable = (value: unknown): string =>
  JSON.stringify(value, (_key, inner) =>
    inner && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => a.localeCompare(b)))
      : inner,
  );

/** What a change is about: a task, a value of your day or a row of the budget. */
const requestTarget = (request: AssistantRequest): string | null => {
  if (isDayRequest(request)) return dayRequestTarget(request);
  return isFinanceRequest(request) ? financeRequestTarget(request) : requestTaskId(request);
};

/** A key names one change. An addition is named by its key alone: that is how a retry is found. */
/** The request as the client sent it: the amount a card quotes is the app's. */
const unquoted = (request: AssistantRequest): AssistantRequest => {
  if (request.type !== "cover_overspending") return request;
  const { quotedMinor: _, ...sent } = request;
  return sent;
};

/** A request without the task version it rests on, which changes without you editing anything. */
const unversioned = (request: AssistantRequest): AssistantRequest => {
  const { expectedUpdatedAt: _, ...change } = unquoted(request) as AssistantRequest & {
    expectedUpdatedAt?: string;
  };
  return change as AssistantRequest;
};

const isOtherChange = (stored: AssistantAction, request: AssistantRequest): boolean => {
  if (stored.request.type !== request?.type) return true;
  if (isDayRequest(request) && isDayRequest(stored.request)) {
    return dayRequestTarget(request) !== dayRequestTarget(stored.request);
  }
  if (requestTarget(request) === null) return false;
  if (requestTarget(stored.request) !== requestTarget(request)) return true;
  // What you edited before accepting replaced the original: nothing left to compare.
  const accepted = stored.status === "accepted" || (stored.status === "undone" && stored.decidedAt);
  return !accepted && stable(unquoted(stored.request)) !== stable(request);
};

/** Checks a request against the data: what it names exists and can still be changed. */
const dataError = async (
  host: AssistantHost,
  request: AssistantRequest,
  current: Task | null,
): Promise<string | null> => {
  if (isDayRequest(request)) return dayDataError(host, request);
  if (isFinanceRequest(request)) return financeDataError(host, request);
  const contextIds =
    request.type === "add_task"
      ? request.task.contextIds
      : request.type === "create_project"
        ? request.project.contextIds
        : request.type === "update_task"
          ? request.changes.contextIds
          : undefined;
  if (contextIds?.length) {
    const known = new Set(await host.contextIds());
    if (contextIds.some((id) => !known.has(id))) return "unknown context";
  }
  if (requestTaskId(request) !== null) {
    if (!current) return "task not found";
    if (current.status !== "active") return "task is not active";
  }
  if (request.type === "draft_follow_up" && current) {
    const today = toLocalDateString(nowIso());
    if (current.bucket !== "waiting_for") return "only a Waiting For task takes a follow-up draft";
    if (hasFollowUpDraft(current, today)) return "the task already holds a draft to send";
    return applyFollowUp(current, request, today).notes.length > MAX_NOTES_LENGTH
      ? "the notes are too long to hold a draft"
      : null;
  }
  const fields =
    request.type === "add_task"
      ? request.task
      : request.type === "update_task"
        ? request.changes
        : null;
  if (!fields) return null;
  const projectId = fields.projectId === undefined ? current?.projectId : fields.projectId;
  if (fields.projectId && !(await host.getProject(fields.projectId))) return "project not found";
  const bucket = fields.bucket ?? current?.bucket;
  if (bucket === "planned" && !projectId) return "a planned task needs a project";
  const scheduledFor =
    fields.scheduledFor === undefined ? current?.scheduledFor : fields.scheduledFor;
  if (fields.bucket === "scheduled" && !scheduledFor) return "a scheduled task needs a date";
  return null;
};

const IGNORED_FIELDS = new Set(["id", "createdAt", "updatedAt"]);
/** Saved and checked together: one of them rewritten alone can leave a state no screen allows. */
const LIFECYCLE_FIELDS = [
  "status",
  "bucket",
  "completedAt",
  "scheduledFor",
  "projectId",
  "plannedOrder",
];
/** A queue position is renumbered by the app itself: restored, never compared. */
const DERIVED_FIELDS = new Set(["plannedOrder"]);
const same = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left ?? null) === JSON.stringify(right ?? null);

const created = (table: AssistantEntityTable, row: Task | Project): AssistantChange => ({
  table,
  id: row.id,
  before: null,
  after: Object.fromEntries(
    Object.entries(row).filter(([key]) => !IGNORED_FIELDS.has(key)),
  ) as Record<string, unknown>,
});

const diffTask = ({ before, after: next }: TaskChange): AssistantChange | null => {
  const keys = Object.keys({ ...before, ...next }).filter(
    (key) => !IGNORED_FIELDS.has(key) && !same(before[key as keyof Task], next[key as keyof Task]),
  );
  if (keys.length === 0) return null;
  if (keys.some((key) => LIFECYCLE_FIELDS.includes(key))) {
    keys.push(...LIFECYCLE_FIELDS.filter((key) => !keys.includes(key)));
  }
  const pick = (task: Task) =>
    Object.fromEntries(keys.map((key) => [key, task[key as keyof Task] ?? null]));
  return { table: "gtd_tasks", id: next.id, before: pick(before), after: pick(next) };
};

const diffs = (changes: TaskChange[]): AssistantChange[] =>
  changes.map(diffTask).filter((change): change is AssistantChange => change !== null);

interface Executed {
  entity: AssistantEntity;
  /** Null: this one cannot be undone (a recurring task also moves its series). */
  changes: AssistantChange[] | null;
  eventIds: string[];
}

/** What a save leaves due today moves to Next Actions at once, as part of the same change. */
const settle = async (host: AssistantHost, result: TaskWriteResult): Promise<TaskWriteResult> => {
  const promoted = await host.promoteIfDue(result.task);
  return {
    task: promoted.task,
    eventIds: [...result.eventIds, ...promoted.eventIds],
    sideEffects: [...result.sideEffects, ...promoted.sideEffects],
  };
};

const execute = async (
  host: AssistantHost,
  request: AssistantRequest,
  current: Task | null,
  accepted: boolean,
): Promise<Executed> => {
  if (isFinanceRequest(request)) return executeFinance(host, request, accepted);
  if (isDayRequest(request)) {
    // A question is answered, never applied.
    if (request.type === "ask_question") throw new Error("A question has nothing to apply");
    return executeDay(host, request);
  }

  if (request.type === "create_project") {
    const project = await host.createProject({
      title: request.project.title,
      notes: request.project.notes ?? "",
      contextIds: request.project.contextIds ?? [],
    });
    return {
      entity: {
        table: "gtd_projects",
        id: project.id,
        updatedAt: project.updatedAt,
        value: project,
      },
      changes: [created("gtd_projects", project)],
      eventIds: [],
    };
  }

  if (request.type === "add_task") {
    const { task: input } = request;
    const written = await host.createTask({
      title: input.title,
      notes: input.notes,
      bucket: input.bucket,
      contextIds: input.contextIds,
      projectId: input.projectId,
      scheduledFor: input.scheduledFor ? new Date(input.scheduledFor).toISOString() : null,
      deadline: input.deadline,
      source: "manual",
      sourceExternalId: input.sourceExternalId,
      sourceUrl: input.sourceUrl,
    });
    const result = await settle(host, written);
    return {
      entity: taskEntity(result.task),
      changes: [created("gtd_tasks", result.task), ...diffs(result.sideEffects)],
      eventIds: result.eventIds,
    };
  }

  const task = current as Task;
  let result: TaskWriteResult;
  if (request.type === "update_task") {
    result = await settle(host, await host.saveTask(applyTaskChanges(task, request.changes)));
  } else if (request.type === "draft_follow_up") {
    const drafted = applyFollowUp(task, request, toLocalDateString(nowIso()));
    result = await settle(host, await host.saveTask(drafted));
  } else {
    result = await host.closeTask(
      task,
      request.type === "complete_task" ? "completed" : "cancelled",
    );
  }

  const closes = request.type === "complete_task" || request.type === "cancel_task";
  const recurringClose = closes && Boolean(task.recurringTemplateId);
  return {
    entity: taskEntity(result.task),
    changes: recurringClose
      ? null
      : diffs([{ before: task, after: result.task }, ...result.sideEffects]),
    eventIds: recurringClose ? [] : result.eventIds,
  };
};

/** Your own overrides, plus what routines earned and have not lost since. */
const standingOverrides = async (
  host: AssistantHost,
  settings: AppSettings,
  now: string,
): Promise<AssistantAutonomyOverrides> => {
  if (Object.keys(settings.assistantAutonomyGrants).length === 0) {
    return settings.assistantAutonomy;
  }
  const clients = await host.store.listClients();
  return overridesWithGrants({
    overrides: settings.assistantAutonomy,
    grants: settings.assistantAutonomyGrants,
    actions: await host.store.listActions({ status: ["undone"] }),
    routineIds: new Set(clients.filter((c) => c.preset === "loop").map((c) => c.id)),
    now,
  });
};

/** The same change on the same task, refused lately, is not asked again. */
const taskChangeRefused = async (
  host: AssistantHost,
  request: AssistantRequest,
  task: Task | null,
  now: string,
): Promise<boolean> => {
  if (!requestTaskId(request)) return false;
  // A refusal can be decided up to `PROPOSAL_DAYS` after the proposal was made.
  const dismissed = await host.store.listActions({
    status: ["dismissed"],
    createdAfter: after(now, -(TASK_REFUSAL_DAYS + PROPOSAL_DAYS) * DAY_MS),
  });
  return sameChangeRefused(request, task, dismissed, toLocalDateString(now));
};

/** A client that may not read tasks gets ids and dates back, never a row. */
const forClient = (client: AssistantClient, outcome: AssistantOutcome): AssistantOutcome => {
  if (client.readSections.includes("tasks")) return outcome;
  switch (outcome.status) {
    case "applied":
      return { ...outcome, entity: { ...outcome.entity, value: null } };
    case "stale":
      return { ...outcome, current: { ...outcome.current, value: null } };
    case "duplicate":
      return { ...outcome, original: forClient(client, outcome.original) };
    default:
      return outcome;
  }
};

/** What holds one value: only the latest waiting proposal for it makes sense. */
const ONE_VALUE: readonly AssistantRequest["type"][] = [
  "set_priorities",
  "set_day_plan",
  "draft_note",
  "draft_follow_up",
  "evaluate_goal",
  "categorize_transaction",
  "assign_budget",
  "cover_overspending",
  "add_finance_rule",
  "split_transaction",
  "link_transfer",
  "add_recurring_bill",
];

/** Accepting two of them would keep the last without a word, so the older one is withdrawn. */
const supersede = async (
  host: AssistantHost,
  clientId: string,
  request: AssistantRequest,
  now: string,
): Promise<void> => {
  if (!ONE_VALUE.includes(request.type)) return;
  const target = requestTarget(request);
  for (const action of await host.store.listActions({ clientId, status: ["proposed"] })) {
    if (action.request.type === request.type && requestTarget(action.request) === target) {
      await host.store.saveAction({ ...action, status: "expired", decidedAt: now });
    }
  }
};

export const submitAction = async (
  host: AssistantHost,
  input: AssistantSubmitInput,
): Promise<AssistantOutcome> => {
  if (!input.idempotencyKey || input.idempotencyKey.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    return invalid("invalid idempotency key");
  }
  const client = await host.store.getClient(input.clientId);
  if (!client || client.revokedAt) return { status: "denied", reason: "unknown or revoked client" };
  return forClient(client, await submitFor(host, client, input));
};

const submitFor = async (
  host: AssistantHost,
  client: AssistantClient,
  input: AssistantSubmitInput,
): Promise<AssistantOutcome> => {
  const { clientId, idempotencyKey, request } = input;
  const repeated = await host.store.findActionByKey(clientId, idempotencyKey);
  if (repeated) {
    if (isOtherChange(repeated, request)) {
      return invalid("this idempotencyKey was used for another change; pick a new one");
    }
    return {
      status: "duplicate",
      actionId: repeated.id,
      original: await storedOutcome(host, repeated),
    };
  }

  const run = await host.store.getRun(input.runId);
  if (!run || run.clientId !== clientId) return invalid("unknown run");
  const now = nowIso();
  if (run.status === "running" && (await isIdle(host, run, now))) {
    await host.store.saveRun({ ...run, status: "abandoned", endedAt: now });
    return invalid("this run is abandoned; start another");
  }
  if (run.status !== "running") return invalid(`this run is ${run.status}`);

  const malformed = requestError(request);
  if (malformed) return invalid(malformed);
  const taskId = requestTaskId(request);
  const current = taskId ? await host.getTask(taskId) : null;

  // Rights come before any answer that says something about the data.
  const settings = await host.settings();
  const actions = isFinanceRequest(request)
    ? await financeActions(host, request)
    : requestActions(request, current);
  const group = await groupOf(host, request);
  const earlier = await host.store.listActions({ runId: run.id });
  const decision = decideAutonomy({
    actions,
    preset: client.preset,
    profile: settings.syncProfile,
    paused: settings.assistantPaused,
    overrides: await standingOverrides(host, settings, now),
    existingTasksTouched: Math.max(input.existingTasksInCall ?? 0, taskId ? 1 : 0),
    run: await runCounters(host, earlier, group),
    replacesYourChoice:
      replacesPickedPriorities(request, settings) ||
      replacesDayPlan(request, settings, client.preset),
    ...(isFinanceRequest(request)
      ? {
          // The merchant limit holds over the day, so that more runs give no more room.
          financeLimitReached: await financeLimitReached(host, request, [
            ...new Map(
              [
                ...earlier,
                ...(await host.store.listActions({ clientId, createdAfter: startOfDay(now) })),
              ].map((action) => [action.id, action]),
            ).values(),
          ]),
          refusedRecently:
            (await refusedRecently(host, request)) ||
            (await taskChangeRefused(host, request, current, now)),
        }
      : { refusedRecently: await taskChangeRefused(host, request, current, now) }),
  });
  if (decision.kind === "suppressed") return { status: "suppressed", reason: decision.reason };
  if (decision.kind === "denied") return { status: "denied", reason: decision.reason };
  const question = request.type === "ask_question";
  if (decision.kind === "question" && !question) {
    return { status: "denied", reason: "only a question is allowed" };
  }
  // A question waits for you like a proposal does.
  const waits = question || decision.kind === "propose";

  if (await dayIsFull(host, clientId, actions[0], waits ? "propose" : "apply", now, group)) {
    return { status: "suppressed", reason: "day_limit" };
  }

  const unusable = await dataError(host, request, current);
  if (unusable) return invalid(unusable);
  if (
    current &&
    "expectedUpdatedAt" in request &&
    current.updatedAt !== request.expectedUpdatedAt
  ) {
    return { status: "stale", current: taskEntity(current) };
  }

  const entity = isDayRequest(request)
    ? dayRequestEntity(request)
    : isFinanceRequest(request)
      ? financeRequestEntity(request)
      : {
          table:
            request.type === "create_project" ? ("gtd_projects" as const) : ("gtd_tasks" as const),
          id: taskId ?? "",
        };
  const action: AssistantAction = {
    id: createEntityId("assistant-action"),
    runId: run.id,
    clientId,
    idempotencyKey,
    actionType: actions[0],
    entityType: entity.table,
    entityId: entity.id,
    status: "proposed",
    reason: input.reason.trim().slice(0, MAX_REASON_LENGTH),
    request,
    changes: null,
    eventIds: [],
    decisionReason: null,
    edited: false,
    createdAt: now,
    decidedAt: null,
    undoneAt: null,
    expiresAt: null,
  };

  if (waits) {
    await supersede(host, clientId, request, now);
    const expiresAt = after(now, PROPOSAL_DAYS * DAY_MS);
    const shown = isFinanceRequest(request) ? await quoteFinanceRequest(host, request) : request;
    await host.store.saveAction({ ...action, request: shown, expiresAt });
    return { status: "proposed", actionId: action.id, expiresAt };
  }

  const executed = await execute(host, request, current, false);
  await host.store.saveAction({
    ...action,
    status: "applied",
    entityId: executed.entity.id,
    changes: executed.changes,
    eventIds: executed.eventIds,
  });
  return {
    status: "applied",
    actionId: action.id,
    entity: executed.entity,
    updatedAt: executed.entity.updatedAt,
  };
};

/** Your answer to a proposal. Accepting applies it now, if the task is still what the card showed. */
export const decideAction = async (
  host: AssistantHost,
  id: string,
  decision: "accept" | "dismiss",
  input: AssistantDecisionInput = {},
): Promise<AssistantOutcome> => {
  const action = await host.store.getAction(id);
  if (!action) return invalid("unknown action");
  if (action.status !== "proposed") return storedOutcome(host, action);
  const now = nowIso();
  if (action.expiresAt && action.expiresAt <= now) {
    await host.store.saveAction({ ...action, status: "expired", decidedAt: now });
    return { status: "expired", actionId: id };
  }
  if (decision === "dismiss") {
    await host.store.saveAction({
      ...action,
      status: "dismissed",
      decisionReason: input.decisionReason ?? null,
      decidedAt: now,
    });
    return { status: "dismissed", actionId: id };
  }

  if (action.request.type === "ask_question") return invalid("answer the question instead");
  const request = input.request ?? action.request;
  if (
    request.type !== action.request.type ||
    requestTarget(request) !== requestTarget(action.request)
  ) {
    return invalid("a modified proposal keeps its kind and its task");
  }
  const malformed = requestError(request);
  if (malformed) return invalid(malformed);
  const taskId = requestTaskId(request);
  const current = taskId ? await host.getTask(taskId) : null;
  const unusable = await dataError(host, request, current);
  if (unusable) return invalid(unusable);
  if (current && "expectedUpdatedAt" in request) {
    const expected = input.expectedUpdatedAt ?? request.expectedUpdatedAt;
    if (current.updatedAt !== expected) return { status: "stale", current: taskEntity(current) };
  }

  if (request.type === "cover_overspending") {
    const quote = await quoteFinanceRequest(host, request);
    if (action.request.type === "cover_overspending" && stable(quote) !== stable(action.request)) {
      // Shown again with what would move now; accepting that is a new yes.
      await host.store.saveAction({ ...action, request: quote });
      return invalid("the amount changed");
    }
  }

  const { entity, changes, eventIds } = await execute(host, request, current, true);
  await host.store.saveAction({
    ...action,
    request,
    status: "accepted",
    edited: stable(unversioned(request)) !== stable(unversioned(action.request)),
    entityId: entity.id,
    changes,
    eventIds,
    decidedAt: now,
  });
  return { status: "applied", actionId: id, entity, updatedAt: entity.updatedAt };
};

/** Your answer to a question: saved as your own entry, with no model call. */
export const answerQuestion = async (
  host: AssistantHost,
  id: string,
  answer: AssistantAnswer,
): Promise<AssistantOutcome> => {
  const action = await host.store.getAction(id);
  if (action?.request.type !== "ask_question") return invalid("unknown question");
  if (action.status !== "proposed") return storedOutcome(host, action);
  const now = nowIso();
  if (action.expiresAt && action.expiresAt <= now) {
    await host.store.saveAction({ ...action, status: "expired", decidedAt: now });
    return { status: "expired", actionId: id };
  }
  const wrong = await writeAnswer(host, action.request, answer);
  if (wrong) return invalid(wrong);
  await host.store.saveAction({
    ...action,
    request: { ...action.request, answer },
    status: "answered",
    decidedAt: now,
  });
  const entity = { table: action.entityType, id: action.entityId, updatedAt: now, value: null };
  return { status: "applied", actionId: id, entity, updatedAt: now };
};

const conflictsOf = async (
  host: AssistantHost,
  changes: AssistantChange[],
): Promise<AssistantUndoConflict[]> => {
  const conflicts: AssistantUndoConflict[] = [];
  for (const change of changes) {
    // The merchant memory follows your later choices: it never holds an undo back.
    if (change.table === "finance_merchant_memory") continue;
    if (
      change.table === "finance_transactions" &&
      (await isArchivedCategory(host, change.before?.categoryId))
    ) {
      conflicts.push({ table: change.table, id: change.id, field: "categoryId", current: null });
    }
    if (!isTaskTable(change.table)) {
      const fields = isFinanceTable(change.table)
        ? await readFinanceFields(host, change.table, change.id)
        : await readDayFields(host, change.table, change.id);
      for (const [field, value] of Object.entries(change.after)) {
        const held = fields?.[field] ?? null;
        if (!same(held, value)) {
          conflicts.push({ table: change.table, id: change.id, field, current: held });
        }
      }
      continue;
    }
    const entity = await loadEntity(host, change.table, change.id);
    if (!entity) {
      conflicts.push({ table: change.table, id: change.id, field: "missing", current: null });
      continue;
    }
    const current = entity.value as unknown as Record<string, unknown>;
    for (const [field, value] of Object.entries(change.after)) {
      if (!DERIVED_FIELDS.has(field) && !same(current[field], value)) {
        conflicts.push({
          table: change.table,
          id: change.id,
          field,
          current: current[field] ?? null,
        });
      }
    }
    if (change.before === null) {
      if (await host.isInUse(change.table, change.id)) {
        conflicts.push({ table: change.table, id: change.id, field: "used", current: null });
      }
    } else if (change.table === "gtd_tasks") {
      const restored = { ...(entity.value as Task), ...change.before } as Task;
      if (restored.status === "active" && restored.bucket === "planned") {
        const project = restored.projectId ? await host.getProject(restored.projectId) : null;
        if (project?.status !== "active") {
          conflicts.push({
            table: change.table,
            id: change.id,
            field: "projectId",
            current: restored.projectId,
          });
        }
      }
    }
  }
  return conflicts;
};

/**
 * The order to undo in: the last change applied first. An accepted proposal was applied when you
 * accepted it, not when it was made. `newestFirst` breaks ties.
 */
export const undoOrder = (newestFirst: AssistantAction[]): AssistantAction[] => {
  const appliedAt = (action: AssistantAction) => action.decidedAt ?? action.createdAt;
  return [...newestFirst].sort((a, b) => appliedAt(b).localeCompare(appliedAt(a)));
};

/** A new write, never a restore: every field must still be what the action left. Never partial. */
export const undoAction = async (
  host: AssistantHost,
  actionId: string,
): Promise<AssistantUndoResult> => {
  const action = await host.store.getAction(actionId);
  if (!action?.changes || (action.status !== "applied" && action.status !== "accepted")) {
    return { actionId, status: "unavailable" };
  }
  const conflicts = await conflictsOf(host, action.changes);
  if (conflicts.length > 0) return { actionId, status: "conflict", conflicts };

  const projectIds: Array<string | null> = [];
  for (const change of [...action.changes].reverse()) {
    if (change.table === "finance_merchant_memory") {
      // Put back only while it still holds what this change taught it.
      const held = await readFinanceFields(host, change.table, change.id);
      const untouched = Object.entries(change.after).every(([field, value]) =>
        same(held?.[field] ?? null, value),
      );
      if (untouched && !(await isArchivedCategory(host, change.before?.categoryId))) {
        await writeFinanceFields(host, change.table, change.id, change.before);
      }
      continue;
    }
    if (isFinanceTable(change.table)) {
      await writeFinanceFields(host, change.table, change.id, change.before);
      continue;
    }
    if (!isTaskTable(change.table)) {
      await writeDayFields(host, change.table, change.id, change.before ?? {});
      continue;
    }
    if (change.table === "gtd_projects") {
      if (change.before === null) await host.deleteProject(change.id);
      else {
        const project = (await host.getProject(change.id)) as Project;
        await host.restoreProject({ ...project, ...change.before, updatedAt: nowIso() });
      }
      continue;
    }
    const task = (await host.getTask(change.id)) as Task;
    projectIds.push(task.projectId);
    if (change.before === null) {
      await host.deleteTask(change.id);
      continue;
    }
    const restored: Task = { ...task, ...change.before, updatedAt: nowIso() };
    projectIds.push(restored.projectId);
    await host.restoreTask(restored);
  }
  await host.voidEvents(action.eventIds);
  await host.reconcileProjects(projectIds);
  await host.store.saveAction({ ...action, status: "undone", undoneAt: nowIso() });
  return { actionId, status: "undone" };
};

/** Expires old proposals, ends idle runs and undo, and forgets old rows. */
export const sweepActions = async (
  host: AssistantHost,
  now: string,
): Promise<{ expired: number; purged: number }> => {
  let expired = 0;
  for (const action of await host.store.listActions({ status: ["proposed"] })) {
    if (action.expiresAt && action.expiresAt <= now) {
      await host.store.saveAction({ ...action, status: "expired", decidedAt: now });
      expired += 1;
    }
  }
  for (const run of await host.store.listRuns({ status: "running" })) {
    if (await isIdle(host, run, now)) {
      await host.store.saveRun({ ...run, status: "abandoned", endedAt: now });
    }
  }
  await host.store.clearChangesBefore(after(now, -UNDO_RETENTION_DAYS * DAY_MS));
  const purged = await host.store.deleteBefore(after(now, -ACTION_RETENTION_DAYS * DAY_MS));
  return { expired, purged };
};
