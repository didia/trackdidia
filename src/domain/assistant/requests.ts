/** Pure rules of one assistant request: is it well formed, and what does it amount to. */
import { isValidLocalDate } from "../../lib/date";
import { applyScheduleChange } from "../../lib/gtd/schedule";
import { isWebUrl } from "../../lib/open-external";
import type { Task, TaskBucket } from "../types";
import { dayRequestAction, dayRequestError, isDayRequest } from "./day-requests";
import { financeRequestAction, financeRequestError, isFinanceRequest } from "./finance-requests";
import type { AssistantActionType, AssistantRequest, AssistantTaskFields } from "./types";

export const MAX_TITLE_LENGTH = 300;
export const MAX_NOTES_LENGTH = 10_000;
export const MAX_FOLLOW_UP_LENGTH = 2_000;
export const MAX_IDEMPOTENCY_KEY_LENGTH = 200;
const MAX_SOURCE_ID_LENGTH = 500;
const MAX_SOURCE_URL_LENGTH = 2_000;

const BUCKETS: readonly TaskBucket[] = [
  "inbox",
  "next_action",
  "scheduled",
  "waiting_for",
  "someday_maybe",
  "reference",
  "planned",
];

const DATED_BUCKETS: readonly TaskBucket[] = ["scheduled", "planned"];

const CHANGE_KEYS = [
  "title",
  "notes",
  "bucket",
  "contextIds",
  "projectId",
  "scheduledFor",
  "deadline",
  "waitingOn",
  "followUpOn",
] as const;

/** A request is runtime input: any other key is refused, never passed on to a writer. */
const ADD_TASK_KEYS: readonly string[] = [
  // A new task is not waited on yet: what an addition does not write, it does not take.
  ...CHANGE_KEYS.filter((key) => key !== "waitingOn" && key !== "followUpOn"),
  "sourceExternalId",
  "sourceUrl",
];
const PROJECT_KEYS: readonly string[] = ["title", "notes", "contextIds"];

const hasOnly = (fields: object, allowed: readonly string[]): boolean =>
  Object.keys(fields).every((key) => allowed.includes(key));

const isInstant = (value: unknown): boolean =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}T/.test(value) &&
  isValidLocalDate(value.slice(0, 10)) &&
  !Number.isNaN(Date.parse(value));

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
  if (deadline !== undefined && deadline !== null && !isValidLocalDate(String(deadline))) {
    return "invalid deadline";
  }
  if (scheduledFor !== undefined && scheduledFor !== null && !isInstant(scheduledFor)) {
    return "invalid scheduled date";
  }
  const { waitingOn, followUpOn } = values;
  if (waitingOn != null && !isText(waitingOn, MAX_TITLE_LENGTH)) return "invalid waiting person";
  if (followUpOn != null && !isValidLocalDate(String(followUpOn))) return "invalid follow-up date";
  const { sourceExternalId, sourceUrl } = values;
  if (sourceExternalId != null && !isText(sourceExternalId, MAX_SOURCE_ID_LENGTH)) {
    return "invalid source id";
  }
  if (
    sourceUrl != null &&
    (!isText(sourceUrl, MAX_SOURCE_URL_LENGTH) || !isWebUrl(sourceUrl as string))
  ) {
    return "invalid source link";
  }
  return null;
};

/** `null` when the request is well formed; what exists is checked against the data later. */
export const requestError = (request: AssistantRequest): string | null => {
  switch (request?.type) {
    case "add_task":
      if (!isTitle(request.task?.title)) return "invalid title";
      if (!hasOnly(request.task, ADD_TASK_KEYS)) return "unknown field";
      return fieldError(request.task);
    case "create_project":
      if (!isTitle(request.project?.title)) return "invalid title";
      if (!hasOnly(request.project, PROJECT_KEYS)) return "unknown field";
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
      if (changes.scheduledFor && changes.bucket && !DATED_BUCKETS.includes(changes.bucket)) {
        return "a date goes with the scheduled or planned list";
      }
      return request.taskId && request.expectedUpdatedAt
        ? fieldError(changes)
        : "incomplete change";
    }
    case "draft_follow_up": {
      const { message, followUpOn } = request;
      if (!isText(message, MAX_FOLLOW_UP_LENGTH) || !message.trim()) return "invalid message";
      if (followUpOn != null && !isValidLocalDate(String(followUpOn))) {
        return "invalid follow-up date";
      }
      return request.taskId && request.expectedUpdatedAt ? null : "incomplete change";
    }
    case "complete_task":
    case "cancel_task":
      return request.taskId && request.expectedUpdatedAt ? null : "incomplete change";
    default:
      if (isFinanceRequest(request)) return financeRequestError(request);
      return isDayRequest(request) ? dayRequestError(request) : "unknown change";
  }
};

export const requestTaskId = (request: AssistantRequest): string | null =>
  "taskId" in request ? request.taskId : null;

const differs = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left ?? null) !== JSON.stringify(right ?? null);

/** The task an edit leads to: what is classified and what is written cannot disagree. */
export const applyTaskChanges = (task: Task, changes: Partial<AssistantTaskFields>): Task => {
  const { scheduledFor, ...rest } = changes;
  const scheduled =
    scheduledFor === undefined
      ? task
      : applyScheduleChange(
          task,
          scheduledFor === null ? null : new Date(scheduledFor).toISOString(),
        );
  const defined = Object.fromEntries(
    Object.entries(rest).filter(([, value]) => value !== undefined),
  );
  const next = { ...scheduled, ...defined };
  // Moved to a list without dates, a task loses its date, as on every screen.
  return changes.bucket && !DATED_BUCKETS.includes(changes.bucket)
    ? { ...next, scheduledFor: null }
    : next;
};

/** The app speaks French: the heading is read by you, in the task's notes. */
const followUpHeading = (date: string): string => `Relance à envoyer (brouillon du ${date}) :`;

const FOLLOW_UP_DATES = /^Relance à envoyer \(brouillon du (\d{4}-\d{2}-\d{2})\) :$/gm;

/** Whether the notes already hold a draft for the follow-up that is due (or, with none, today's). */
export const hasFollowUpDraft = (
  task: Pick<Task, "notes" | "followUpOn">,
  today: string,
): boolean =>
  [...task.notes.matchAll(FOLLOW_UP_DATES)].some((match) => match[1] >= (task.followUpOn ?? today));

/** The task with the draft under its notes, which are kept as they are. */
export const applyFollowUp = (
  task: Task,
  request: { message: string; followUpOn?: string | null },
  today: string,
): Task => ({
  ...task,
  notes: [task.notes, `${followUpHeading(today)}\n${request.message.trim()}`]
    .filter(Boolean)
    .join("\n\n"),
  ...(request.followUpOn === undefined ? {} : { followUpOn: request.followUpOn }),
});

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
      // A dated capture is already sorted: it is not a plain Inbox addition.
      return (request.task.bucket ?? "inbox") === "inbox" && !request.task.scheduledFor
        ? ["add_to_inbox"]
        : ["add_to_list"];
    case "create_project":
      return ["create_project"];
    case "complete_task":
      return [current?.recurringTemplateId ? "complete_recurring_task" : "complete_task"];
    case "cancel_task":
      return ["remove_task"];
    case "draft_follow_up":
      return ["draft_follow_up"];
    case "update_task": {
      const next = current ? applyTaskChanges(current, request.changes) : null;
      const changed = (key: "deadline" | "bucket" | "scheduledFor") =>
        differs(next?.[key], current?.[key]);
      const actions: AssistantActionType[] = [];
      if (changed("deadline")) actions.push("change_deadline");
      const inInbox = current?.bucket === "inbox";
      if (changed("bucket") || changed("scheduledFor")) {
        actions.push(inInbox ? "clarify_inbox_item" : "move_task");
      }
      if (actions.length === 0) actions.push(inInbox ? "correct_inbox_item" : "move_task");
      return actions;
    }
    default:
      // The journal reads the transaction first: it decides between the two category rights.
      if (isFinanceRequest(request)) return [financeRequestAction(request, null)];
      return [dayRequestAction(request)];
  }
};
