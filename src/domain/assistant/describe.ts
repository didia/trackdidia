/** What a journalled or waiting change does, field by field, for a card to show. Pure. */
import type { Task } from "../types";
import { isFinanceRequest } from "./finance-requests";
import { applyTaskChanges } from "./requests";
import type { AssistantAction } from "./types";

export const SHOWN_FIELDS = [
  "title",
  "status",
  "bucket",
  "projectId",
  "contextIds",
  "scheduledFor",
  "deadline",
  "waitingOn",
  "followUpOn",
  "notes",
] as const;
export type ShownField = (typeof SHOWN_FIELDS)[number];

export interface ChangeLine {
  field: ShownField;
  /** Undefined for something that did not exist yet. */
  before?: unknown;
  after: unknown;
}

export interface ActionDescription {
  subject: string;
  lines: ChangeLine[];
}

const isEmpty = (value: unknown): boolean =>
  value === null ||
  value === undefined ||
  value === "" ||
  (Array.isArray(value) && value.length === 0);

const differs = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left ?? null) !== JSON.stringify(right ?? null);

/** The lines of a new row: what it was given, its title being the card's subject. */
const createdLines = (values: Record<string, unknown>): ChangeLine[] =>
  SHOWN_FIELDS.filter(
    (field) => field !== "title" && field !== "status" && !isEmpty(values[field]),
  ).map((field) => ({ field, after: values[field] }));

const changedLines = (
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): ChangeLine[] =>
  SHOWN_FIELDS.filter((field) => field in after && differs(before[field], after[field])).map(
    (field) => ({ field, before: before[field], after: after[field] }),
  );

/** `current` is the task the action is about, when it still exists. */
export const describeAction = (
  action: AssistantAction,
  current: Task | null,
): ActionDescription => {
  const { request } = action;
  if (isFinanceRequest(request)) return { subject: "", lines: [] };
  const subject =
    request.type === "add_task"
      ? request.task.title
      : request.type === "create_project"
        ? request.project.title
        : (current?.title ?? "");

  // Once applied, the journal says exactly what happened.
  const own = action.changes?.find((change) => change.id === action.entityId);
  if (own) {
    return {
      subject,
      lines: own.before ? changedLines(own.before, own.after) : createdLines(own.after),
    };
  }

  switch (request.type) {
    case "add_task":
      return { subject, lines: createdLines({ bucket: "inbox", ...request.task }) };
    case "create_project":
      return { subject, lines: createdLines({ ...request.project }) };
    case "update_task": {
      if (!current) return { subject, lines: [] };
      const next = applyTaskChanges(current, request.changes);
      return { subject, lines: changedLines({ ...current }, { ...next }) };
    }
    case "draft_follow_up":
      return {
        subject,
        lines: createdLines({ notes: request.message, followUpOn: request.followUpOn }),
      };
    case "complete_task":
    case "cancel_task":
      return {
        subject,
        lines: [
          {
            field: "status",
            before: "active",
            after: request.type === "complete_task" ? "completed" : "cancelled",
          },
        ],
      };
    // Your day and reviews are shown by their own card, not field by field.
    default:
      return { subject, lines: [] };
  }
};
