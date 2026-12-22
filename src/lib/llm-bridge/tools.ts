import { requestActions } from "../../domain/assistant/requests";
import type { AssistantSection } from "../../domain/assistant/rights";
import type { AssistantActionType, AssistantRequest } from "../../domain/assistant/types";
import type { CreateTaskInput, Project, ProjectStatus, Task, TaskBucket } from "../../domain/types";
import { buildIsoFromLocalDateAndTime, getTodayDate, isValidLocalDate } from "../date";
import { effectiveTaskContextIds } from "../gtd/engine";
import { daysBetweenLocalDates, nextActionAgeDays } from "../gtd/next-action-age";
import { createEntityId, toLocalDateString } from "../gtd/shared";
import { isWebUrl } from "../open-external";
import type { AppRepository } from "../storage/repository";
import { callCoachTool, COACH_TOOLS } from "./coach-tools";
import {
  type Args,
  type BridgeAccess,
  BridgeRpcError,
  type BridgeTool,
  INVALID_PARAMS,
  METHOD_NOT_FOUND,
  optionalString,
  textResult,
  UNAUTHORIZED,
} from "./common";
import { callDetailTool, DETAIL_TOOLS } from "./detail-tools";
import { CHANGE_TOOLS, callChangeTool } from "./change-tools";
import { callDayTool, DAY_TOOLS } from "./day-tools";
import { callFinanceChangeTool, FINANCE_CHANGE_TOOLS } from "./finance-change-tools";
import { callFinanceTool, FINANCE_TOOLS } from "./finance-tools";
import { callSnapshotTool, SNAPSHOT_TOOLS } from "./snapshot-tools";
import { findActiveProject, isValidLocalTime, type Lookups, resolveContextIds } from "./lookups";
import { boundedKey, refusalText, runWriter } from "./runs";
import { loadVisibility } from "./visibility";

export { type BridgeAccess, BridgeRpcError, type BridgeTool };

export const MAX_TASKS_PER_CALL = 50;
const MAX_TITLE_LENGTH = 300;
const MAX_NOTES_LENGTH = 10_000;
const MAX_SOURCE_URL_LENGTH = 2_000;
const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;
const NOTES_PREVIEW_LENGTH = 500;
const LLM_SOURCE_PREFIX = "llm:";

const bucketValues: TaskBucket[] = [
  "inbox",
  "next_action",
  "scheduled",
  "waiting_for",
  "someday_maybe",
  "reference",
  "planned",
];
const projectStatusValues: ProjectStatus[] = ["active", "on_hold", "completed", "cancelled"];

export const toolsFor = (
  access: BridgeAccess,
  tools: readonly BridgeTool[] = LLM_BRIDGE_TOOLS,
): BridgeTool[] =>
  tools.filter((tool) => {
    const { requires } = tool;
    if ("scope" in requires) {
      return (
        access.scopes.includes(requires.scope) &&
        (!requires.section || access.sections.includes(requires.section)) &&
        !(requires.chatting && access.requiresRun)
      );
    }
    if ("section" in requires) return access.sections.includes(requires.section);
    return requires.anySection.some((section) => access.sections.includes(section));
  });

const taskInputSchema = {
  type: "object",
  properties: {
    title: {
      type: "string",
      description: "Short, actionable task title (starts with a verb). Required.",
    },
    notes: { type: "string", description: "Optional details, links or context." },
    bucket: {
      type: "string",
      enum: bucketValues,
      description:
        "Where the task lands. Defaults to 'inbox' (unclarified capture, reviewed later by the " +
        "user). Use 'scheduled' only with scheduledDate, and 'planned' only with a project.",
    },
    project: {
      type: "string",
      description:
        "Existing active project: its id or its exact title (see list_projects). " +
        "If no active project matches, the task is still created, without a project, and the result carries a warning.",
    },
    contexts: {
      type: "array",
      items: { type: "string" },
      description: "Existing context names or ids (see list_contexts).",
    },
    deadline: { type: "string", description: "Optional due date, YYYY-MM-DD." },
    scheduledDate: {
      type: "string",
      description: "Local date YYYY-MM-DD. Required when bucket is 'scheduled'.",
    },
    scheduledTime: { type: "string", description: "Local time HH:mm. Defaults to 09:00." },
    sourceUrl: {
      type: "string",
      description:
        "Optional http(s) link back to where the task came from, for example the web link of " +
        "the email it was extracted from. Shown as a Source button on the task.",
    },
    clientId: {
      type: "string",
      description:
        "Optional idempotency key. Re-sending the same clientId returns the existing task " +
        "instead of creating a duplicate. Use it when a call might be retried. For tasks " +
        "extracted from an email, use the message or thread id so re-triaging a mailbox " +
        "never creates the same task twice.",
    },
  },
  required: ["title"],
  additionalProperties: false,
};

export const LLM_BRIDGE_TOOLS: BridgeTool[] = [
  {
    name: "list_projects",
    requires: { section: "names" },
    description:
      "List the user's TrackDidia projects (multi-step outcomes). Call this before add_tasks " +
      "when tasks should be attached to a project.",
    inputSchema: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: [...projectStatusValues, "all"],
          description: "Defaults to 'active'.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_contexts",
    requires: { section: "names" },
    description: "List the user's GTD contexts (flat tags such as Personal or Computer).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_tasks",
    requires: { section: "tasks" },
    description:
      "List active (not completed or cancelled) tasks, newest first unless 'order' says " +
      "otherwise. Use it to avoid adding duplicates. To walk a long list, pass nextOffset back " +
      "as offset; offsets are positions, so a task clarified mid-walk shifts later pages by one. " +
      "Read-only.",
    inputSchema: {
      type: "object",
      properties: {
        bucket: { type: "string", enum: bucketValues },
        projectId: { type: "string" },
        search: { type: "string", description: "Case-insensitive text search." },
        context: {
          type: "string",
          description: "Context name or id, including contexts inherited from the project.",
        },
        order: {
          type: "string",
          enum: ["newest", "oldest"],
          description: "By creation date, applied before offset and limit. Defaults to newest.",
        },
        offset: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: 1, maximum: MAX_LIST_LIMIT },
      },
      additionalProperties: false,
    },
  },
  {
    name: "add_tasks",
    requires: { scope: "capture" },
    description:
      "Add one or more tasks to TrackDidia. By default they go to the Inbox so the user can " +
      `clarify them later. At most ${MAX_TASKS_PER_CALL} tasks per call; each task succeeds or ` +
      "fails independently and the result reports every outcome.",
    inputSchema: {
      type: "object",
      properties: {
        tasks: {
          type: "array",
          minItems: 1,
          maxItems: MAX_TASKS_PER_CALL,
          items: taskInputSchema,
        },
        runId: { type: "string", description: "The run from start_run, if you opened one." },
      },
      required: ["tasks"],
      additionalProperties: false,
    },
  },
  {
    name: "create_project",
    requires: { scope: "organize" },
    description:
      "Create an active project, or return the existing active project with the same title. " +
      "Add its tasks afterwards with add_tasks.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        notes: { type: "string" },
        contexts: { type: "array", items: { type: "string" } },
        runId: { type: "string", description: "The run from start_run, if you opened one." },
      },
      required: ["title"],
      additionalProperties: false,
    },
  },
  ...COACH_TOOLS,
  ...SNAPSHOT_TOOLS,
  ...DETAIL_TOOLS,
  ...FINANCE_TOOLS,
  ...CHANGE_TOOLS,
  ...DAY_TOOLS,
  ...FINANCE_CHANGE_TOOLS,
];

const asRecord = (value: unknown, label: string): Args => {
  if (value === undefined || value === null) {
    return {};
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new BridgeRpcError(INVALID_PARAMS, `${label} must be an object`);
  }
  return value as Args;
};

const requiredTitle = (args: Args): string => {
  const title = optionalString(args, "title", MAX_TITLE_LENGTH)?.trim();
  if (!title) {
    throw new Error("title is required");
  }
  return title;
};

const taskSummary = (task: Task, notesLimit = NOTES_PREVIEW_LENGTH) => ({
  id: task.id,
  title: task.title,
  bucket: task.bucket,
  status: task.status,
  projectId: task.projectId,
  contextIds: task.contextIds,
  deadline: task.deadline,
  scheduledFor: task.scheduledFor,
  sourceUrl: task.sourceUrl,
  ...(task.estimateMinutes ? { estimateMinutes: task.estimateMinutes } : {}),
  ...(task.waitingOn ? { waitingOn: task.waitingOn } : {}),
  ...(task.followUpOn ? { followUpOn: task.followUpOn } : {}),
  updatedAt: task.updatedAt,
  notes: task.notes.length > notesLimit ? `${task.notes.slice(0, notesLimit)}…` : task.notes,
});

/** Names what was left out, so the model says "not shared" instead of inventing. */
const withheld = (result: ReturnType<typeof textResult>, sections: AssistantSection[]) => ({
  ...result,
  content: [...result.content, { type: "text", text: JSON.stringify({ withheld: sections }) }],
});

const listProjects = async (repository: AppRepository, args: Args, access: BridgeAccess) => {
  const status = optionalString(args, "status", 20) ?? "active";
  if (status !== "all" && !projectStatusValues.includes(status as ProjectStatus)) {
    throw new Error(`status must be one of ${[...projectStatusValues, "all"].join(", ")}`);
  }
  // The `names` section is the names of active projects: the past ones need the tasks section.
  if (status !== "active" && !access.sections.includes("tasks")) {
    throw new Error("This client may only list active projects.");
  }
  const { visibility, contexts } = await loadVisibility(repository);
  const projects = visibility.visibleProjects.filter(
    (project) => status === "all" || project.status === status,
  );
  const contextNames = new Map(contexts.map((context) => [context.id, context.name]));
  const showNotes = access.sections.includes("tasks");
  const result = textResult(
    projects.map((project) => ({
      id: project.id,
      title: project.title,
      status: project.status,
      ...(showNotes
        ? {
            notes:
              project.notes.length > NOTES_PREVIEW_LENGTH
                ? `${project.notes.slice(0, NOTES_PREVIEW_LENGTH)}…`
                : project.notes,
          }
        : {}),
      contexts: project.contextIds.map((id) => contextNames.get(id) ?? id),
    })),
  );
  return showNotes ? result : withheld(result, ["tasks"]);
};

const listContexts = async (repository: AppRepository) =>
  textResult(
    (await loadVisibility(repository)).visibility.visibleContexts.map((context) => ({
      id: context.id,
      name: context.name,
    })),
  );

const ageDays = (task: Task, events: Parameters<typeof nextActionAgeDays>[1], today: string) => {
  if (task.bucket === "next_action") return nextActionAgeDays(task, events, today);
  const since = task.bucket === "inbox" ? task.createdAt : task.updatedAt;
  return daysBetweenLocalDates(toLocalDateString(since), today);
};

const listTasks = async (repository: AppRepository, args: Args, access: BridgeAccess) => {
  const bucket = optionalString(args, "bucket", 20);
  if (bucket !== undefined && !bucketValues.includes(bucket as TaskBucket)) {
    throw new Error(`bucket must be one of ${bucketValues.join(", ")}`);
  }
  const limitValue = args.limit;
  if (
    limitValue !== undefined &&
    (typeof limitValue !== "number" || !Number.isInteger(limitValue) || limitValue < 1)
  ) {
    throw new Error("limit must be a positive integer");
  }
  const limit = Math.min((limitValue as number | undefined) ?? DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT);
  const offsetValue = args.offset ?? 0;
  if (typeof offsetValue !== "number" || !Number.isInteger(offsetValue) || offsetValue < 0) {
    throw new Error("offset must be a non-negative integer");
  }
  const order = optionalString(args, "order", 10) ?? "newest";
  if (order !== "newest" && order !== "oldest") {
    throw new Error("order must be newest or oldest");
  }
  const contextRef = optionalString(args, "context", 300);
  const names = access.sections.includes("names");
  if (contextRef !== undefined && !names) {
    throw new Error("This client may not filter by context.");
  }

  const [tasks, everyTask, events, { visibility, projects }] = await Promise.all([
    repository.listTasks({
      includeCompleted: false,
      bucket: bucket as TaskBucket | undefined,
      projectId: optionalString(args, "projectId", 200),
      search: optionalString(args, "search", MAX_TITLE_LENGTH),
    }),
    repository.listTasks({ includeCompleted: false }),
    repository.listTaskEvents(),
    loadVisibility(repository),
  ]);
  // Resolved against the visible contexts only: a hidden one reads as unknown.
  const contextId =
    contextRef === undefined
      ? null
      : resolveContextIds([contextRef], visibility.visibleContexts)[0];
  const direction = order === "oldest" ? 1 : -1;
  const active = tasks
    .filter((task) => task.status === "active" && !visibility.isHiddenTask(task))
    .filter(
      (task) => contextId === null || effectiveTaskContextIds(task, projects).includes(contextId),
    )
    .sort(
      (a, b) => direction * (a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)),
    );
  const page = active.slice(offsetValue, offsetValue + limit);
  const today = getTodayDate();
  const contextNames = new Map(visibility.visibleContexts.map((c) => [c.id, c.name]));
  const projectTitles = new Map(visibility.visibleProjects.map((p) => [p.id, p.title]));
  const nextOffset = offsetValue + page.length;

  return textResult({
    total: active.length,
    returned: page.length,
    offset: offsetValue,
    nextOffset: page.length > 0 && nextOffset < active.length ? nextOffset : null,
    filter: visibility.filterInfo(everyTask, names),
    // A context id is made from its name: without the names section, neither is sent.
    tasks: page.map((task) => {
      const { contextIds, ...summary } = taskSummary(task);
      return {
        ...summary,
        ageDays: ageDays(task, events, today),
        ...(names
          ? {
              contextIds,
              project: task.projectId ? (projectTitles.get(task.projectId) ?? null) : null,
              contexts: effectiveTaskContextIds(task, projects).map(
                (id) => contextNames.get(id) ?? id,
              ),
            }
          : {}),
      };
    }),
  });
};

interface AddTaskOutcome {
  index: number;
  status: "created" | "proposed" | "duplicate" | "error";
  /** Set when the task waits for the user. */
  actionId?: string;
  /** The existing task is in a context the user hides: nothing of it is described. */
  hidden?: true;
  taskId?: string;
  title?: string;
  bucket?: TaskBucket;
  warnings?: string[];
  error?: string;
}

const buildTaskInput = (
  raw: unknown,
  lookups: Lookups,
): { input: CreateTaskInput; warnings: string[] } => {
  const warnings: string[] = [];
  const args = asRecord(raw, "task");
  const title = requiredTitle(args);
  const bucketValue = optionalString(args, "bucket", 20) ?? "inbox";
  if (!bucketValues.includes(bucketValue as TaskBucket)) {
    throw new Error(`bucket must be one of ${bucketValues.join(", ")}`);
  }
  let bucket = bucketValue as TaskBucket;

  const projectRef = optionalString(args, "project", 300);
  if (bucket === "planned" && !projectRef) {
    throw new Error("bucket 'planned' requires a project");
  }
  const project = projectRef ? findActiveProject(projectRef, lookups.projects) : null;
  if (projectRef && !project) {
    warnings.push(
      `No active project matches "${projectRef}"; the task was created without a project.`,
    );
    if (bucket === "planned") {
      // Planned is a project-only queue, so keep the date if there is one, else just capture it.
      bucket = optionalString(args, "scheduledDate", 10) ? "scheduled" : "inbox";
      warnings.push(`bucket 'planned' needs a project; used '${bucket}' instead.`);
    }
  }

  const deadline = optionalString(args, "deadline", 10) ?? null;
  if (deadline !== null && !isValidLocalDate(deadline)) {
    throw new Error("deadline must be a valid YYYY-MM-DD date");
  }

  const sourceUrl = optionalString(args, "sourceUrl", MAX_SOURCE_URL_LENGTH)?.trim() || null;
  if (sourceUrl !== null && !isWebUrl(sourceUrl)) {
    throw new Error("sourceUrl must be an http(s) URL");
  }

  const scheduledDate = optionalString(args, "scheduledDate", 10);
  const scheduledTime = optionalString(args, "scheduledTime", 5);
  if (scheduledDate !== undefined && !isValidLocalDate(scheduledDate)) {
    throw new Error("scheduledDate must be a valid YYYY-MM-DD date");
  }
  if (scheduledTime !== undefined && !isValidLocalTime(scheduledTime)) {
    throw new Error("scheduledTime must be HH:mm");
  }
  if (bucket === "scheduled" && !scheduledDate) {
    throw new Error("bucket 'scheduled' requires scheduledDate");
  }
  if (scheduledDate && bucket !== "scheduled" && bucket !== "planned") {
    throw new Error("scheduledDate is only valid with bucket 'scheduled' or 'planned'");
  }

  return {
    warnings,
    input: {
      title,
      notes: optionalString(args, "notes", MAX_NOTES_LENGTH)?.trim() ?? "",
      bucket,
      projectId: project?.id ?? null,
      contextIds: resolveContextIds(args.contexts, lookups.contexts),
      deadline,
      scheduledFor: scheduledDate
        ? buildIsoFromLocalDateAndTime(scheduledDate, scheduledTime ?? "09:00")
        : null,
      source: "manual",
      sourceUrl,
    },
  };
};

/** Refuses at once what this client may never do, so the reason is said plainly. */
const refuseDenied = (access: BridgeAccess, action: AssistantActionType): void => {
  const decision = access.decide(action);
  if (decision.kind === "suppressed" && decision.reason === "paused") {
    throw new Error("The user paused the assistant: nothing may be written for now.");
  }
  if (decision.kind !== "denied" && decision.kind !== "question") return;
  throw new Error(
    action === "add_to_inbox"
      ? "This client may not add tasks."
      : action === "add_to_list"
        ? "This client may only add tasks to the Inbox, without a date."
        : "This client may not create projects.",
  );
};

const addTasks = async (repository: AppRepository, args: Args, access: BridgeAccess) => {
  const rawTasks = args.tasks;
  if (!Array.isArray(rawTasks) || rawTasks.length === 0) {
    throw new BridgeRpcError(INVALID_PARAMS, "tasks must be a non-empty array");
  }
  if (rawTasks.length > MAX_TASKS_PER_CALL) {
    throw new BridgeRpcError(
      INVALID_PARAMS,
      `At most ${MAX_TASKS_PER_CALL} tasks per call (received ${rawTasks.length})`,
    );
  }

  refuseDenied(access, "add_to_inbox");
  const writer = await runWriter(repository, access, optionalString(args, "runId", 200));
  const readsTasks = access.sections.includes("tasks");

  const [{ visibility }, existingTasks] = await Promise.all([
    loadVisibility(repository),
    repository.listTasks({ includeCompleted: true }),
  ]);
  // A hidden project does not resolve and a hidden context reads as unknown.
  const lookups: Lookups = {
    projects: visibility.visibleProjects,
    contexts: visibility.visibleContexts,
  };
  const existingByExternalId = new Map(
    existingTasks
      .filter((task) => task.sourceExternalId?.startsWith(LLM_SOURCE_PREFIX))
      .map((task) => [task.sourceExternalId as string, task]),
  );

  const outcomes: AddTaskOutcome[] = [];
  let created = 0;
  let proposed = 0;
  for (const [index, raw] of rawTasks.entries()) {
    try {
      const clientId = optionalString(asRecord(raw, "task"), "clientId", 200)?.trim();
      const externalId = `${LLM_SOURCE_PREFIX}${clientId || createEntityId("task")}`;
      const duplicate = clientId ? existingByExternalId.get(externalId) : undefined;
      if (duplicate && visibility.isHiddenTask(duplicate)) {
        outcomes.push({ index, status: "duplicate", hidden: true });
        continue;
      }
      if (duplicate) {
        outcomes.push({
          index,
          status: "duplicate",
          taskId: duplicate.id,
          // A client that may not read tasks learns only that this one exists.
          ...(readsTasks ? { title: duplicate.title, bucket: duplicate.bucket } : {}),
        });
        continue;
      }
      const { input, warnings } = buildTaskInput(raw, lookups);
      for (const action of requestActions({ type: "add_task", task: input }, null)) {
        refuseDenied(access, action);
      }
      const { source: _source, ...fields } = input;
      const outcome = await writer.submit({
        idempotencyKey: boundedKey(`add:${externalId}`),
        reason: "",
        request: { type: "add_task", task: { ...fields, sourceExternalId: externalId } },
      });
      if (outcome.status === "applied") {
        const task = outcome.entity.value as Task | null;
        if (task) existingByExternalId.set(externalId, task);
        created += 1;
        outcomes.push({
          index,
          status: "created",
          taskId: outcome.entity.id,
          title: task?.title ?? input.title,
          bucket: task?.bucket ?? input.bucket,
          ...(warnings.length > 0 ? { warnings } : {}),
        });
      } else if (outcome.status === "proposed") {
        proposed += 1;
        outcomes.push({
          index,
          status: "proposed",
          actionId: outcome.actionId,
          title: input.title,
          ...(warnings.length > 0 ? { warnings } : {}),
        });
      } else if (outcome.status === "duplicate") {
        // Its task is gone or not there yet: the user undid it, refused it or has not decided.
        outcomes.push({ index, status: "duplicate", actionId: outcome.actionId });
      } else {
        outcomes.push({ index, status: "error", error: refusalText(outcome) ?? outcome.status });
      }
    } catch (error) {
      outcomes.push({
        index,
        status: "error",
        error: error instanceof Error ? error.message : "Unexpected error",
      });
    }
  }
  await writer.close();

  let reconcileWarning: string | undefined;
  if (created > 0) {
    // Same follow-up as a user mutation: a task dated today may already be due for promotion.
    // The tasks above are already committed, so a failure here must not turn the call into an
    // error: the client would retry (duplicating tasks that lack a clientId) and open screens
    // would miss the notification for work that did persist.
    try {
      await repository.reconcileDay(getTodayDate());
    } catch {
      reconcileWarning =
        "Tasks were saved, but the daily reconciliation failed; it will run again on the next app refresh.";
    }
  }
  const failed = outcomes.filter((outcome) => outcome.status === "error").length;
  return {
    created,
    proposed,
    result: textResult(
      {
        created,
        ...(proposed > 0 ? { proposed } : {}),
        duplicates: outcomes.filter((o) => o.status === "duplicate").length,
        failed,
        ...(reconcileWarning ? { warning: reconcileWarning } : {}),
        outcomes,
      },
      failed > 0 && created === 0 && proposed === 0,
    ),
  };
};

const createProject = async (repository: AppRepository, args: Args, access: BridgeAccess) => {
  refuseDenied(access, "create_project");
  const title = requiredTitle(args);
  const { visibility, projects } = await loadVisibility(repository);
  const sameTitle = projects.filter(
    (project) =>
      project.status === "active" && project.title.trim().toLowerCase() === title.toLowerCase(),
  );
  const existing = sameTitle.find((project) => !visibility.isHiddenProject(project));
  if (!existing && sameTitle.length > 0) {
    // Not created twice, and nothing stored about the hidden one is said.
    return { created: false, result: textResult({ created: false, hidden: true }) };
  }
  if (existing) {
    return {
      created: false,
      result: textResult({ created: false, id: existing.id, title: existing.title }),
    };
  }
  const writer = await runWriter(repository, access, optionalString(args, "runId", 200));
  const request: AssistantRequest = {
    type: "create_project",
    project: {
      title,
      notes: optionalString(args, "notes", MAX_NOTES_LENGTH)?.trim() ?? "",
      contextIds: resolveContextIds(args.contexts, visibility.visibleContexts),
    },
  };
  const submit = (key: string) =>
    writer.submit({ idempotencyKey: boundedKey(key), reason: "", request });
  // By day and title: a retry finds it, and another day may ask again.
  let key = `project:${getTodayDate()}:${title.toLowerCase()}`;
  let outcome = await submit(key);
  // Made, then undone, closed or renamed: asked again in a conversation, it is made again.
  for (let again = 0; again < 3 && !access.requiresRun; again += 1) {
    if (outcome.status !== "duplicate") break;
    const { status } = outcome.original;
    if (status !== "applied" && status !== "undone") break;
    key = `${key}:${outcome.actionId}`;
    outcome = await submit(key);
  }
  await writer.close();
  if (outcome.status === "applied") {
    return {
      created: true,
      result: textResult({ created: true, id: outcome.entity.id, title }),
    };
  }
  if (outcome.status === "proposed") {
    return {
      created: true,
      result: textResult({ created: false, proposed: true, actionId: outcome.actionId }),
    };
  }
  if (outcome.status === "duplicate") {
    const { status } = outcome.original;
    return {
      created: false,
      result: textResult({
        created: false,
        actionId: outcome.actionId,
        ...(status === "proposed"
          ? { proposed: true }
          : {
              reason:
                status === "dismissed" || status === "expired"
                  ? "The user did not accept this project today: do not propose it again."
                  : "This project was already handled today.",
            }),
      }),
    };
  }
  throw new Error(refusalText(outcome) ?? outcome.status);
};

export interface BridgeCallOutcome {
  result: unknown;
  /** True when the call wrote data, so mounted GTD views must reload. */
  mutated: boolean;
}

export const callBridgeTool = async (
  repository: AppRepository,
  name: string,
  rawArgs: unknown,
  access: BridgeAccess,
): Promise<BridgeCallOutcome> => {
  const args = asRecord(rawArgs, "arguments");
  try {
    switch (name) {
      case "list_projects":
        return { result: await listProjects(repository, args, access), mutated: false };
      case "list_contexts":
        return { result: await listContexts(repository), mutated: false };
      case "list_tasks":
        return { result: await listTasks(repository, args, access), mutated: false };
      case "add_tasks": {
        const { created, proposed, result } = await addTasks(repository, args, access);
        return { result, mutated: created + proposed > 0 };
      }
      case "create_project": {
        const { created, result } = await createProject(repository, args, access);
        return { result, mutated: created };
      }
      default: {
        const change =
          callChangeTool(repository, name, args, access) ??
          callDayTool(repository, name, args, access) ??
          callFinanceChangeTool(repository, name, args, access);
        if (change !== null) return await change;
        const read =
          callCoachTool(repository, name, args, access) ??
          callSnapshotTool(repository, name, args, access) ??
          callDetailTool(repository, name, args, access) ??
          callFinanceTool(repository, name, args, access);
        if (read === null) {
          throw new BridgeRpcError(INVALID_PARAMS, `Unknown tool: ${name}`);
        }
        return { result: await read, mutated: false };
      }
    }
  } catch (error) {
    if (error instanceof BridgeRpcError) {
      throw error;
    }
    // Tool-level failures are reported to the model as a normal result so it can self-correct.
    return {
      result: textResult(
        { error: error instanceof Error ? error.message : "Unexpected error" },
        true,
      ),
      mutated: false,
    };
  }
};

export { INVALID_PARAMS, METHOD_NOT_FOUND, UNAUTHORIZED };
