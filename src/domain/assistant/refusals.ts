/** What a "no" teaches: the same change is not asked again, and decisions are counted. */
import { addDays, toLocalDateString } from "../../lib/date";
import { requestTaskId } from "./requests";
import type {
  AssistantAction,
  AssistantActionType,
  AssistantDecisionReason,
  AssistantRequest,
} from "./types";

/** How long a refused change on a task stays refused. */
export const TASK_REFUSAL_DAYS = 14;

/** "Not now" and "already done" are answers about the moment, not about the change. */
const saysNo = (reason: AssistantDecisionReason | null): boolean =>
  reason !== "not_now" && reason !== "already_done";

const stable = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
};

/** A change without the version it was based on, which moves whenever the task does. */
const changeSignature = (request: AssistantRequest): string => {
  const { expectedUpdatedAt: _version, ...change } = request as AssistantRequest & {
    expectedUpdatedAt?: string;
  };
  return stable(change);
};

/** Whether this exact change on this task was refused in the last `TASK_REFUSAL_DAYS` days. */
export const sameChangeRefused = (
  request: AssistantRequest,
  dismissed: readonly AssistantAction[],
  today: string,
): boolean => {
  if (!requestTaskId(request)) return false;
  const since = addDays(today, -(TASK_REFUSAL_DAYS - 1));
  const signature = changeSignature(request);
  return dismissed.some(
    (action) =>
      action.status === "dismissed" &&
      saysNo(action.decisionReason) &&
      toLocalDateString(action.decidedAt ?? action.createdAt) >= since &&
      changeSignature(action.request) === signature,
  );
};

export interface RefusalCount {
  actionType: AssistantActionType;
  refusedFor: AssistantDecisionReason | null;
  count: number;
}

/** Refusals by action and reason. No free text leaves with them. */
export const refusalCounts = (actions: readonly AssistantAction[]): RefusalCount[] => {
  const counts = new Map<string, RefusalCount>();
  for (const action of actions) {
    if (action.status !== "dismissed") continue;
    const key = `${action.actionType}|${action.decisionReason ?? ""}`;
    const entry = counts.get(key);
    if (entry) entry.count += 1;
    else {
      counts.set(key, {
        actionType: action.actionType,
        refusedFor: action.decisionReason,
        count: 1,
      });
    }
  }
  return [...counts.values()].sort((a, b) => b.count - a.count);
};

export interface AssistantReview {
  accepted: number;
  refused: number;
  expired: number;
  undone: number;
}

/** What became of what the assistant did or asked. Questions are not suggestions. */
export const assistantReview = (actions: readonly AssistantAction[]): AssistantReview => {
  const review: AssistantReview = { accepted: 0, refused: 0, expired: 0, undone: 0 };
  for (const action of actions) {
    if (action.actionType === "ask_question") continue;
    if (action.status === "accepted") review.accepted += 1;
    else if (action.status === "dismissed") review.refused += 1;
    else if (action.status === "expired") review.expired += 1;
    else if (action.status === "undone") review.undone += 1;
  }
  return review;
};
