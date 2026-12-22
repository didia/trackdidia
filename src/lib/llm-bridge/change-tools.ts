/**
 * Changing existing tasks, and the runs that group those changes. Every change goes through the
 * journal: rights, the autonomy level, stale detection and undo are decided there.
 */
import { MAX_CHANGES_PER_CALL, MAX_RUN_SUMMARY_LENGTH } from "../../domain/assistant/limits";
import { undoOrder } from "../assistant/journal";
import type {
  AssistantAction,
  AssistantRequest,
  AssistantRunKind,
  AssistantTaskFields,
} from "../../domain/assistant/types";
import type { Task, TaskBucket } from "../../domain/types";
import {
  buildIsoFromLocalDateAndTime,
  getTodayDate,
  getWeekStartSunday,
  isValidLocalDate,
  toLocalDateString,
} from "../date";
import type { AppRepository } from "../storage/repository";
import {
  type Args,
  type BridgeAccess,
  type BridgeTool,
  optionalString,
  textResult,
} from "./common";
import { findActiveProject, isValidLocalTime, type Lookups, resolveContextIds } from "./lookups";
import { clientIdOf, refusalText, runWriter } from "./runs";
import { type BridgeVisibility, loadVisibility } from "./visibility";

/** Runs one client may start in a day: each has its own limits, so their number is one too. */
export const MAX_RUNS_PER_DAY = 10;

const MAX_FOLLOW_UP_LENGTH = 2_000;
/** The app speaks French: the heading is read by the user, in the task's notes. */
const FOLLOW_UP_HEADING = "Relance à envoyer (brouillon) :";

const RUN_KINDS: readonly AssistantRunKind[] = ["evening", "morning", "weekly", "monthly", "adhoc"];
const CHANGE_TYPES = [
  "clarify",
  "move",
  "schedule",
  "edit",
  "draft_follow_up",
  "complete",
  "cancel",
] as const;
type ChangeType = (typeof CHANGE_TYPES)[number];

const LIST_BUCKETS: readonly TaskBucket[] = [
  "next_action",
  "scheduled",
  "waiting_for",
  "someday_maybe",
  "reference",
  "planned",
];

const FIELDS: Record<ChangeType, readonly string[]> = {
  clarify: [
    "bucket",
    "title",
    "notes",
    "project",
    "contexts",
    "scheduledDate",
    "scheduledTime",
    "deadline",
    "waitingOn",
    "followUpOn",
  ],
  move: ["bucket", "scheduledDate", "scheduledTime", "waitingOn", "followUpOn"],
  schedule: ["scheduledDate", "scheduledTime"],
  edit: ["title", "notes", "project", "contexts", "deadline", "waitingOn", "followUpOn"],
  draft_follow_up: ["message", "followUpOn"],
  complete: [],
  cancel: [],
};

const string = { type: "string" };
const runIdSchema = {
  type: "object",
  properties: { runId: string },
  required: ["runId"],
  additionalProperties: false,
};

export const CHANGE_TOOLS: BridgeTool[] = [
  {
    name: "start_run",
    requires: { scope: "tasks" },
    description:
      "Open a run before changing tasks: it groups the changes so the user can review and undo " +
      `them. At most ${MAX_RUNS_PER_DAY} a day. Call finish_run when done.`,
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: RUN_KINDS },
        scopeKey: {
          type: "string",
          description:
            "The day (YYYY-MM-DD), for weekly any day of the week, for monthly YYYY-MM. " +
            "Defaults to now.",
        },
      },
      required: ["kind"],
      additionalProperties: false,
    },
  },
  {
    name: "finish_run",
    requires: { scope: "tasks" },
    description: "Close a run with a short summary of what was done, shown to the user.",
    inputSchema: {
      type: "object",
      properties: {
        runId: string,
        status: { type: "string", enum: ["completed", "failed"] },
        summary: { type: "string", maxLength: MAX_RUN_SUMMARY_LENGTH },
      },
      required: ["runId"],
      additionalProperties: false,
    },
  },
  {
    name: "change_tasks",
    requires: { scope: "tasks" },
    description:
      `Change up to ${MAX_CHANGES_PER_CALL} existing tasks. Each change succeeds or fails alone ` +
      "and its status says whether it was applied or only proposed to the user: never claim a " +
      "proposed one was done. Pass the task's updatedAt as expectedUpdatedAt; on 'stale', read " +
      "it again. Ask the user before changing anything.",
    inputSchema: {
      type: "object",
      properties: {
        runId: string,
        changes: {
          type: "array",
          minItems: 1,
          maxItems: MAX_CHANGES_PER_CALL,
          items: {
            type: "object",
            properties: {
              idempotencyKey: {
                type: "string",
                description:
                  "Yours, unique across runs: send it again only to retry this same change.",
              },
              taskId: string,
              expectedUpdatedAt: string,
              reason: { type: "string", description: "One line, shown to the user." },
              change: {
                type: "object",
                description:
                  "type 'complete' or 'cancel' take nothing else. 'clarify' and 'move' need " +
                  "bucket; 'schedule' needs scheduledDate; 'draft_follow_up' needs message and a " +
                  "Waiting For task. null clears project, deadline, waitingOn or followUpOn.",
                properties: {
                  type: { type: "string", enum: CHANGE_TYPES },
                  bucket: { type: "string", enum: LIST_BUCKETS },
                  title: string,
                  notes: string,
                  project: { type: ["string", "null"] },
                  contexts: { type: "array", items: string },
                  scheduledDate: string,
                  scheduledTime: string,
                  deadline: { type: ["string", "null"] },
                  waitingOn: { type: ["string", "null"] },
                  followUpOn: { type: ["string", "null"] },
                  message: {
                    type: "string",
                    description:
                      "For 'draft_follow_up': a message to the person waited on. It is added " +
                      "to the task's notes for the user to send; nothing is ever sent.",
                  },
                },
                required: ["type"],
                additionalProperties: false,
              },
            },
            required: ["idempotencyKey", "taskId", "expectedUpdatedAt", "reason", "change"],
            additionalProperties: false,
          },
        },
      },
      required: ["runId", "changes"],
      additionalProperties: false,
    },
  },
  {
    name: "list_run_actions",
    requires: { scope: "tasks" },
    description: "What one of your runs did or proposed, and what can still be undone.",
    inputSchema: runIdSchema,
  },
  {
    name: "undo_run_actions",
    requires: { scope: "tasks" },
    description:
      "Undo changes one of your runs applied, all of them or those listed. A change the user " +
      "modified since is refused, never half undone. Only when the user asks.",
    inputSchema: {
      type: "object",
      properties: { runId: string, actionIds: { type: "array", items: string } },
      required: ["runId"],
      additionalProperties: false,
    },
  },
];

const requiredString = (args: Args, key: string, max = 200): string => {
  const value = optionalString(args, key, max)?.trim();
  if (!value) throw new Error(`${key} is required`);
  return value;
};

const requireUnpaused = async (repository: AppRepository) => {
  if ((await repository.getSettings()).assistantPaused) {
    throw new Error("The user paused the assistant: nothing may be written for now.");
  }
};

const scopeKeyFor = (kind: AssistantRunKind, given: string | undefined): string => {
  const today = getTodayDate();
  if (kind === "monthly") {
    const month = given ?? today.slice(0, 7);
    if (!isValidLocalDate(`${month}-01`)) throw new Error("scopeKey must be YYYY-MM");
    return month;
  }
  const date = given ?? today;
  if (!isValidLocalDate(date)) throw new Error("scopeKey must be YYYY-MM-DD");
  return kind === "weekly" ? getWeekStartSunday(date) : date;
};

const ownRun = async (repository: AppRepository, access: BridgeAccess, runId: string) => {
  const runs = await repository.listAssistantRuns({ clientId: clientIdOf(access) });
  const run = runs.find((candidate) => candidate.id === runId);
  if (!run) throw new Error("Unknown run.");
  return run;
};

const startRun = async (repository: AppRepository, args: Args, access: BridgeAccess) => {
  await requireUnpaused(repository);
  const kind = requiredString(args, "kind", 20) as AssistantRunKind;
  if (!RUN_KINDS.includes(kind)) throw new Error(`kind must be one of ${RUN_KINDS.join(", ")}`);
  const scopeKey = scopeKeyFor(kind, optionalString(args, "scopeKey", 10));
  const clientId = clientIdOf(access);
  const today = getTodayDate();
  // Automatic runs (kind adhoc with no summary) do not count against the runs you open.
  const startedToday = (await repository.listAssistantRuns({ clientId })).filter(
    (run) => run.kind !== "adhoc" && toLocalDateString(run.startedAt) === today,
  ).length;
  if (kind !== "adhoc" && startedToday >= MAX_RUNS_PER_DAY) {
    throw new Error("No more runs today.");
  }
  const run = await repository.startAssistantRun({ clientId, kind, scopeKey });
  return { mutated: true, result: textResult({ runId: run.id, kind, scopeKey }) };
};

const finishRun = async (repository: AppRepository, args: Args, access: BridgeAccess) => {
  const run = await ownRun(repository, access, requiredString(args, "runId"));
  const status = optionalString(args, "status", 20) ?? "completed";
  if (status !== "completed" && status !== "failed") {
    throw new Error("status must be completed or failed");
  }
  const summary = optionalString(args, "summary", MAX_RUN_SUMMARY_LENGTH)?.trim() ?? "";
  const finished = await repository.finishAssistantRun(run.id, status, summary);
  return { mutated: true, result: textResult({ runId: run.id, status: finished.status }) };
};

const localInstant = (change: Args): string | undefined => {
  const date = optionalString(change, "scheduledDate", 10);
  const time = optionalString(change, "scheduledTime", 5);
  if (date === undefined) {
    if (time !== undefined) throw new Error("scheduledTime needs scheduledDate");
    return undefined;
  }
  if (!isValidLocalDate(date)) throw new Error("scheduledDate must be a valid YYYY-MM-DD date");
  if (time !== undefined && !isValidLocalTime(time)) throw new Error("scheduledTime must be HH:mm");
  return buildIsoFromLocalDateAndTime(date, time ?? "09:00") ?? undefined;
};

/** The journal request one `change` amounts to. */
const buildRequest = (
  taskId: string,
  expectedUpdatedAt: string,
  raw: unknown,
  lookups: Lookups,
  current: Task | null,
): AssistantRequest => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("change must be an object");
  }
  const change = raw as Args;
  const type = change.type as ChangeType;
  if (!CHANGE_TYPES.includes(type)) {
    throw new Error(`change.type must be one of ${CHANGE_TYPES.join(", ")}`);
  }
  const extra = Object.keys(change).find((key) => key !== "type" && !FIELDS[type].includes(key));
  if (extra) throw new Error(`'${type}' does not take ${extra}`);
  if (type === "complete") return { type: "complete_task", taskId, expectedUpdatedAt };
  if (type === "cancel") return { type: "cancel_task", taskId, expectedUpdatedAt };

  const changes: Partial<AssistantTaskFields> = {};
  if (change.followUpOn === null) changes.followUpOn = null;
  else if (change.followUpOn !== undefined) {
    changes.followUpOn = optionalString(change, "followUpOn", 10) ?? null;
  }
  if (type === "draft_follow_up") {
    const message = optionalString(change, "message", MAX_FOLLOW_UP_LENGTH)?.trim();
    if (!message) throw new Error("'draft_follow_up' needs message");
    if (current && current.bucket !== "waiting_for") {
      throw new Error("only a Waiting For task takes a follow-up draft");
    }
    // Added under the notes as they are: the model only sees their beginning.
    changes.notes = [current?.notes, `${FOLLOW_UP_HEADING}\n${message}`]
      .filter(Boolean)
      .join("\n\n");
    return { type: "update_task", taskId, expectedUpdatedAt, changes };
  }
  if (change.waitingOn === null) changes.waitingOn = null;
  else if (change.waitingOn !== undefined) {
    changes.waitingOn = optionalString(change, "waitingOn", 300)?.trim() ?? null;
  }
  const bucket = optionalString(change, "bucket", 20) as TaskBucket | undefined;
  if (bucket !== undefined) {
    if (!LIST_BUCKETS.includes(bucket)) {
      throw new Error(`bucket must be one of ${LIST_BUCKETS.join(", ")}`);
    }
    changes.bucket = bucket;
  } else if (type === "clarify" || type === "move") {
    throw new Error(`'${type}' needs bucket`);
  }
  const title = optionalString(change, "title", 300);
  if (title !== undefined) changes.title = title.trim();
  const notes = optionalString(change, "notes", 10_000);
  if (notes !== undefined) changes.notes = notes.trim();
  if (change.project === null) changes.projectId = null;
  else if (change.project !== undefined) {
    const reference = optionalString(change, "project", 300) ?? "";
    const project = findActiveProject(reference, lookups.projects);
    if (!project) throw new Error(`No active project matches "${reference}".`);
    changes.projectId = project.id;
  }
  if (change.contexts !== undefined) {
    changes.contextIds = resolveContextIds(change.contexts, lookups.contexts);
  }
  if (change.deadline === null) changes.deadline = null;
  else if (change.deadline !== undefined) {
    changes.deadline = optionalString(change, "deadline", 10) ?? null;
  }
  const scheduledFor = localInstant(change);
  if (scheduledFor !== undefined) changes.scheduledFor = scheduledFor;
  else if (type === "schedule") throw new Error("'schedule' needs scheduledDate");
  return { type: "update_task", taskId, expectedUpdatedAt, changes };
};

const changedTask = (task: Task) => ({
  id: task.id,
  title: task.title,
  bucket: task.bucket,
  status: task.status,
  deadline: task.deadline,
  scheduledFor: task.scheduledFor,
  updatedAt: task.updatedAt,
});

const changeTasks = async (repository: AppRepository, args: Args, access: BridgeAccess) => {
  const changes = args.changes;
  if (!Array.isArray(changes) || changes.length === 0 || changes.length > MAX_CHANGES_PER_CALL) {
    throw new Error(`changes must hold 1 to ${MAX_CHANGES_PER_CALL} items`);
  }
  const run = await ownRun(repository, access, requiredString(args, "runId"));
  const [{ visibility }, tasks] = await Promise.all([
    loadVisibility(repository),
    repository.listTasks({ includeCompleted: true }),
  ]);
  const hidden = new Set(
    tasks.filter((task) => visibility.isHiddenTask(task)).map((task) => task.id),
  );
  const lookups: Lookups = {
    projects: visibility.visibleProjects,
    contexts: visibility.visibleContexts,
  };
  const items = changes.map((item) =>
    typeof item === "object" && item !== null ? (item as Args) : ({} as Args),
  );
  const touched = new Set(items.map((item) => item.taskId)).size;
  const writer = await runWriter(repository, access, run.id);

  const outcomes: Record<string, unknown>[] = [];
  let mutated = false;
  for (const [index, item] of items.entries()) {
    const taskId = typeof item.taskId === "string" ? item.taskId : "";
    try {
      const key = requiredString(item, "idempotencyKey", 190);
      const expectedUpdatedAt = requiredString(item, "expectedUpdatedAt", 40);
      if (!taskId) throw new Error("task not found");
      // A hidden task goes the same way as one that does not exist.
      const target = hidden.has(taskId) ? "gtd-task:none" : taskId;
      const outcome = await writer.submit({
        idempotencyKey: `change:${key}`,
        reason: requiredString(item, "reason", 2_000),
        request: buildRequest(
          target,
          expectedUpdatedAt,
          item.change,
          lookups,
          tasks.find((task) => task.id === target) ?? null,
        ),
        existingTasksInCall: touched,
      });
      const result: Record<string, unknown> = { index, taskId, status: outcome.status };
      if (outcome.status === "applied") {
        mutated = true;
        result.actionId = outcome.actionId;
        result.updatedAt = outcome.updatedAt;
        if (outcome.entity.value) result.task = changedTask(outcome.entity.value as Task);
      } else if (outcome.status === "proposed") {
        mutated = true;
        result.actionId = outcome.actionId;
        result.expiresAt = outcome.expiresAt;
      } else if (outcome.status === "stale") {
        if (outcome.current.value) result.current = changedTask(outcome.current.value as Task);
      } else if (outcome.status === "duplicate") {
        result.actionId = outcome.actionId;
        result.original = outcome.original.status;
      }
      const reason = refusalText(outcome);
      if (reason) result.reason = reason;
      outcomes.push(result);
    } catch (error) {
      outcomes.push({
        index,
        taskId,
        status: "invalid",
        reason: error instanceof Error ? error.message : "Unexpected error",
      });
    }
  }
  if (outcomes.some((outcome) => outcome.status === "applied")) {
    // Same follow-up as a user change: a task dated today may already be due for promotion.
    await repository.reconcileDay(getTodayDate()).catch(() => undefined);
  }
  return { mutated, result: textResult({ outcomes }) };
};

const visibleActions = async (
  repository: AppRepository,
  access: BridgeAccess,
  runId: string,
): Promise<{ actions: AssistantAction[]; tasks: Map<string, Task>; view: BridgeVisibility }> => {
  const [actions, tasks, { visibility }] = await Promise.all([
    repository.listAssistantActions({ runId, clientId: clientIdOf(access) }),
    repository.listTasks({ includeCompleted: true }),
    loadVisibility(repository),
  ]);
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const hiddenProjects = new Set(
    (await repository.listProjects())
      .filter((project) => visibility.isHiddenProject(project))
      .map((project) => project.id),
  );
  return {
    actions: actions.filter((action) => {
      const task = byId.get(action.entityId);
      if (task && visibility.isHiddenTask(task)) return false;
      return !hiddenProjects.has(action.entityId);
    }),
    tasks: byId,
    view: visibility,
  };
};

const undoable = (action: AssistantAction) => action.status === "applied" && !!action.changes;

const listRunActions = async (repository: AppRepository, args: Args, access: BridgeAccess) => {
  const run = await ownRun(repository, access, requiredString(args, "runId"));
  const { actions, tasks } = await visibleActions(repository, access, run.id);
  const readsTasks = access.sections.includes("tasks");
  return {
    mutated: false,
    result: textResult({
      runId: run.id,
      status: run.status,
      actions: actions.map((action) => ({
        id: action.id,
        actionType: action.actionType,
        status: action.status,
        taskId: action.entityType === "gtd_tasks" ? action.entityId || null : null,
        ...(readsTasks ? { title: tasks.get(action.entityId)?.title ?? null } : {}),
        reason: action.reason,
        createdAt: action.createdAt,
        undoable: undoable(action),
      })),
    }),
  };
};

const undoRunActions = async (repository: AppRepository, args: Args, access: BridgeAccess) => {
  await requireUnpaused(repository);
  const run = await ownRun(repository, access, requiredString(args, "runId"));
  const wanted = args.actionIds;
  if (
    wanted !== undefined &&
    !(Array.isArray(wanted) && wanted.every((id) => typeof id === "string"))
  ) {
    throw new Error("actionIds must be an array of strings");
  }
  const { actions } = await visibleActions(repository, access, run.id);
  // What you accepted yourself is your decision: the client may not take it back.
  const mine = undoOrder(actions.filter(undoable));
  const chosen = wanted ? mine.filter((action) => (wanted as string[]).includes(action.id)) : mine;
  const results = await repository.undoAssistantActions(chosen.map((action) => action.id));
  const unavailable = ((wanted as string[] | undefined) ?? [])
    .filter((id) => !chosen.some((action) => action.id === id))
    .map((actionId) => ({ actionId, status: "unavailable" as const }));
  return {
    mutated: results.some((result) => result.status === "undone"),
    result: textResult({
      results: [...results, ...unavailable].map((result) => ({
        actionId: result.actionId,
        status: result.status,
        ...("conflicts" in result && result.conflicts
          ? { changedFields: result.conflicts.map((conflict) => conflict.field) }
          : {}),
      })),
    }),
  };
};

export const callChangeTool = (
  repository: AppRepository,
  name: string,
  args: Args,
  access: BridgeAccess,
): Promise<{ mutated: boolean; result: unknown }> | null => {
  if (!CHANGE_TOOLS.some((tool) => tool.name === name)) return null;
  // Listing a tool is not the check: a client may call one it was never shown.
  if (!access.scopes.includes("tasks")) {
    return Promise.reject(new Error("This client may not change tasks."));
  }
  switch (name) {
    case "start_run":
      return startRun(repository, args, access);
    case "finish_run":
      return finishRun(repository, args, access);
    case "change_tasks":
      return changeTasks(repository, args, access);
    case "list_run_actions":
      return listRunActions(repository, args, access);
    default:
      return undoRunActions(repository, args, access);
  }
};
