/** Pure rules of one assistant request: is it well formed, and what does it amount to. */
import type { Task, TaskBucket } from "../types";
import type { AssistantActionType, AssistantRequest } from "./types";

export const MAX_TITLE_LENGTH = 300;
export const MAX_NOTES_LENGTH = 10_000;
export const MAX_IDEMPOTENCY_KEY_LENGTH = 200;

const BUCKETS: readonly TaskBucket[] = [
  "inbox",
  "next_action",
  "scheduled",
  "waiting_for",
  "someday_maybe",
  "reference",
  "planned",
];

const CHANGE_KEYS = [
  "title",
  "notes",
  "bucket",
  "contextIds",
  "projectId",
  "scheduledFor",
  "deadline",
] as const;

const isText = (value: unknown, max: number): boolean =>
  typeof value === "string" && value.length <= max;

const isTitle = (value: unknown): boolean =>
  isText(value, MAX_TITLE_LENGTH) && (value as string).trim().length > 0;

const isIdList = (value: unknown): boolean =>
  Array.isArray(value) && value.every((id) => typeof id === "string" && id.length > 0);

const fieldError = (fields: object): string | null => {
  const values = fields as Record<string, unknown>;
  if (values.title !== undefined && !isTitle(values.title)) return "invalid title";
  if (values.notes !== undefined && !isText(values.notes, MAX_NOTES_LENGTH)) return "invalid notes";
  if (values.bucket !== undefined && !BUCKETS.includes(values.bucket as TaskBucket)) {
    return "unknown list";
  }
  if (values.contextIds !== undefined && !isIdList(values.contextIds)) return "invalid contexts";
  const { projectId, deadline, scheduledFor } = values;
  if (projectId !== undefined && projectId !== null && typeof projectId !== "string") {
    return "invalid project";
  }
  if (deadline !== undefined && deadline !== null && !/^\d{4}-\d{2}-\d{2}/.test(String(deadline))) {
    return "invalid deadline";
  }
  if (
    scheduledFor !== undefined &&
    scheduledFor !== null &&
    Number.isNaN(new Date(String(scheduledFor)).getTime())
  ) {
    return "invalid scheduled date";
  }
  return null;
};

/** `null` when the request is well formed; what exists is checked against the data later. */
export const requestError = (request: AssistantRequest): string | null => {
  switch (request?.type) {
    case "add_task":
      if (!isTitle(request.task?.title)) return "invalid title";
      return fieldError(request.task);
    case "create_project":
      if (!isTitle(request.project?.title)) return "invalid title";
      return fieldError(request.project);
    case "update_task": {
      const changes = request.changes ?? {};
      const keys = Object.keys(changes).filter(
        (key) => (changes as Record<string, unknown>)[key] !== undefined,
      );
      if (keys.length === 0) return "nothing to change";
      if (keys.some((key) => !(CHANGE_KEYS as readonly string[]).includes(key))) {
        return "unknown field";
      }
      return request.taskId && request.expectedUpdatedAt
        ? fieldError(changes)
        : "incomplete change";
    }
    case "complete_task":
    case "cancel_task":
      return request.taskId && request.expectedUpdatedAt ? null : "incomplete change";
    default:
      return "unknown change";
  }
};

export const requestTaskId = (request: AssistantRequest): string | null =>
  "taskId" in request ? request.taskId : null;

const differs = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left) !== JSON.stringify(right);

/**
 * Everything a request amounts to for the autonomy table, the most telling first. `current` is the
 * task it changes, when it changes one.
 */
export const requestActions = (
  request: AssistantRequest,
  current: Task | null,
): AssistantActionType[] => {
  switch (request.type) {
    case "add_task":
      return (request.task.bucket ?? (request.task.scheduledFor ? "scheduled" : "inbox")) ===
        "inbox"
        ? ["add_to_inbox"]
        : ["add_to_list"];
    case "create_project":
      return ["create_project"];
    case "complete_task":
      return [current?.recurringTemplateId ? "complete_recurring_task" : "complete_task"];
    case "cancel_task":
      return ["remove_task"];
    case "update_task": {
      const { changes } = request;
      const actions: AssistantActionType[] = [];
      const changed = (key: keyof typeof changes) =>
        changes[key] !== undefined && differs(changes[key], current?.[key]);
      if (changed("deadline")) actions.push("change_deadline");
      const inInbox = current?.bucket === "inbox";
      if (changed("bucket") || changed("scheduledFor")) {
        actions.push(inInbox ? "clarify_inbox_item" : "move_task");
      }
      if (actions.length === 0) actions.push(inInbox ? "correct_inbox_item" : "move_task");
      return actions;
    }
  }
};
