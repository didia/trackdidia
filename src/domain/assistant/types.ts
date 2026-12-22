/** The assistant: what outside clients may do. See docs/assistant.md. */
import type { FinanceRecurringCadence } from "../finance";
import type {
  MemoryKind,
  MetricKey,
  MonthlyReviewSectionKey,
  PrincipleKey,
  Project,
  Task,
  TaskBucket,
  WeeklyRitualSectionKey,
} from "../types";
import type { AssistantScope, AssistantSection } from "./rights";

export const ASSISTANT_PRESETS = ["interactive", "loop", "capture", "legacy"] as const;
export type AssistantPreset = (typeof ASSISTANT_PRESETS)[number];

export const ASSISTANT_ACTION_TYPES = [
  "add_to_inbox",
  /** A new task placed straight into a list, not the Inbox. */
  "add_to_list",
  "create_project",
  "correct_inbox_item",
  "clarify_inbox_item",
  "complete_task",
  "move_task",
  "set_priorities",
  "set_day_plan",
  "complete_recurring_task",
  "remove_task",
  "change_deadline",
  "record_metric",
  "draft_note",
  /** A message to someone waited on, kept in the task's notes for you to send. */
  "draft_follow_up",
  "propose_review_item",
  "ask_question",
  /** A principle, the night reflection, closing a day or a review. */
  "judge_day",
  /** Stopping a recurrence or changing what an annual goal says. */
  "change_commitment",
  "categorize_transaction",
  "recategorize_user_transaction",
  "assign_budget",
  "change_finance_structure",
  /** Accounts, balances, imports, statements, deletions, closing a budget month. */
  "manage_finance_accounts",
  /** Settings, sync, backups, clients. */
  "administer",
] as const;
export type AssistantActionType = (typeof ASSISTANT_ACTION_TYPES)[number];

/** From the most restrictive to the least. */
export const AUTONOMY_LEVELS = ["none", "question", "propose", "report", "apply"] as const;
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number];

/** Only the levels the user changed (lowered, or earned). */
export type AssistantAutonomyOverrides = Partial<
  Record<AssistantPreset, Partial<Record<AssistantActionType, AutonomyLevel>>>
>;

export type AssistantRunKind = "evening" | "morning" | "weekly" | "monthly" | "adhoc";
export type AssistantRunStatus = "running" | "completed" | "failed" | "abandoned";
export type AssistantActionStatus =
  | "proposed"
  | "applied"
  | "accepted"
  | "dismissed"
  | "expired"
  | "undone"
  | "answered";
export type AssistantDecisionReason = "not_now" | "wrong" | "not_useful" | "already_done";

export interface AssistantClient {
  id: string;
  name: string;
  preset: AssistantPreset;
  /** SHA-256 of the client's token; the token itself is never stored. */
  tokenHash: string;
  scopes: AssistantScope[];
  readSections: AssistantSection[];
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

/** What can change after a client exists. Revoking is final. */
export type AssistantClientPatch = Partial<
  Pick<AssistantClient, "name" | "readSections" | "tokenHash" | "lastUsedAt">
> & { revokedAt?: string };

export interface AssistantRun {
  id: string;
  clientId: string;
  kind: AssistantRunKind;
  /** A local date, the Sunday of a week or a month. */
  scopeKey: string;
  status: AssistantRunStatus;
  summary: string;
  startedAt: string;
  endedAt: string | null;
}

export interface AssistantTaskFields {
  title: string;
  notes: string;
  bucket: TaskBucket;
  contextIds: string[];
  projectId: string | null;
  scheduledFor: string | null;
  deadline: string | null;
  /** Waiting For: who it is waiting on, and when to follow up. */
  waitingOn: string | null;
  followUpOn: string | null;
}

/** Where a proposed note goes. The night reflection is never one of them. */
export type AssistantNoteTarget =
  | { review: "daily"; date: string; field: "morningIntention" | "tomorrowFocus" }
  | { review: "weekly"; weekStart: string; section: WeeklyRitualSectionKey }
  | { review: "monthly"; monthKey: string; section: MonthlyReviewSectionKey };

export type AssistantQuestionSubject =
  | { kind: "metric"; key: MetricKey }
  | { kind: "principle"; key: PrincipleKey }
  | { kind: "task"; taskId: string };

export type AssistantAnswer = string | number | boolean;

/** Changes to the day, the reviews and what you are asked. */
export type AssistantDayRequest =
  | { type: "set_priorities"; date: string; taskIds: string[] }
  | { type: "set_day_plan"; date: string; taskIds: string[]; note: string }
  | { type: "record_metric"; date: string; metric: MetricKey; value: number }
  | { type: "draft_note"; target: AssistantNoteTarget; text: string }
  | { type: "add_weekly_objective"; weekStart: string; title: string }
  | {
      type: "evaluate_goal";
      goalId: string;
      monthKey: string;
      /** Only what is given is written; the rest of the month's evaluation stays. */
      score?: number;
      notes?: string;
      blockers?: string;
    }
  | { type: "add_memory"; kind: MemoryKind; statement: string }
  | {
      type: "ask_question";
      date: string;
      about: AssistantQuestionSubject;
      question: string;
      /** Yours, once given: the model never sets it. */
      answer?: AssistantAnswer;
    };

export type AssistantTaskRequest =
  | {
      type: "add_task";
      task: Partial<AssistantTaskFields> & {
        title: string;
        sourceExternalId?: string | null;
        sourceUrl?: string | null;
      };
    }
  | {
      type: "create_project";
      project: { title: string; notes?: string; contextIds?: string[] };
    }
  | {
      type: "draft_follow_up";
      taskId: string;
      expectedUpdatedAt: string;
      /** Only the message: it is added under the notes as they are when it is applied. */
      message: string;
      followUpOn?: string | null;
    }
  | {
      type: "update_task";
      taskId: string;
      expectedUpdatedAt: string;
      changes: Partial<AssistantTaskFields>;
    }
  | { type: "complete_task"; taskId: string; expectedUpdatedAt: string }
  | { type: "cancel_task"; taskId: string; expectedUpdatedAt: string };

/** Changes to the household budget. Amounts are minor units, as the finance tools give them. */
export type AssistantFinanceRequest =
  | { type: "categorize_transaction"; transactionId: string; categoryId: string }
  /** The full new amount, never a difference: a retry cannot add it twice. */
  | { type: "assign_budget"; monthKey: string; categoryId: string; assignedMinor: number }
  | {
      type: "cover_overspending";
      monthKey: string;
      /** The envelope that gives. */
      fromCategoryId: string;
      /** The overspent envelope. */
      toCategoryId: string;
      /** Set by the app on a waiting proposal: the amount its card shows. */
      quotedMinor?: number;
    }
  | { type: "add_finance_rule"; merchant: string; categoryId: string }
  | {
      type: "split_transaction";
      transactionId: string;
      splits: Array<{ amountMinor: number; categoryId: string }>;
    }
  | { type: "link_transfer"; transactionId: string; otherTransactionId: string }
  | { type: "add_recurring_bill"; transactionId: string; cadence: FinanceRecurringCadence };

/** A validated change an assistant asks for. Stored as is while it waits for a decision. */
export type AssistantRequest = AssistantTaskRequest | AssistantDayRequest | AssistantFinanceRequest;

export type AssistantEntityTable =
  | "gtd_tasks"
  | "gtd_projects"
  | "app_settings"
  | "daily_entries"
  | "weekly_reviews"
  | "monthly_reviews"
  | "weekly_objectives"
  | "annual_goals"
  | "ai_memories"
  | "finance_transactions"
  | "finance_transaction_splits"
  | "finance_merchant_memory"
  | "finance_budget_entries"
  | "finance_rules"
  | "finance_recurring_series";

export interface AssistantEntity {
  table: AssistantEntityTable;
  id: string;
  updatedAt: string;
  /** Null for a client that may not read tasks. */
  value: Task | Project | null;
}

/** The changed fields of one row; `before` is null for a row the action created. */
export interface AssistantChange {
  table: AssistantEntityTable;
  id: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown>;
}

export interface AssistantAction {
  id: string;
  runId: string;
  clientId: string;
  idempotencyKey: string;
  actionType: AssistantActionType;
  entityType: AssistantEntityTable;
  /** Empty while a creation waits for a decision. */
  entityId: string;
  status: AssistantActionStatus;
  /** You changed it before accepting: not an acceptance of what was proposed. */
  edited: boolean;
  /** The model's one-line reason, shown as plain text. */
  reason: string;
  request: AssistantRequest;
  /** Null when there is nothing to undo, or no longer. */
  changes: AssistantChange[] | null;
  eventIds: string[];
  decisionReason: AssistantDecisionReason | null;
  createdAt: string;
  decidedAt: string | null;
  undoneAt: string | null;
  expiresAt: string | null;
}

export type AssistantOutcome =
  | { status: "applied"; actionId: string; entity: AssistantEntity; updatedAt: string }
  | { status: "proposed"; actionId: string; expiresAt: string }
  | { status: "duplicate"; actionId: string; original: AssistantOutcome }
  | { status: "stale"; current: AssistantEntity }
  | { status: "suppressed"; reason: "recently_dismissed" | "run_limit" | "day_limit" | "paused" }
  | { status: "denied"; reason: string }
  | { status: "invalid"; reason: string }
  /** The stored result of an action that was decided or undone since. */
  | { status: "dismissed" | "expired" | "undone"; actionId: string };

export interface AssistantSubmitInput {
  runId: string;
  clientId: string;
  idempotencyKey: string;
  reason: string;
  request: AssistantRequest;
  /** Distinct existing tasks touched by the whole call this change belongs to. */
  existingTasksInCall?: number;
}

export interface AssistantDecisionInput {
  decisionReason?: AssistantDecisionReason;
  /** What the card showed when accepted; defaults to what the request was based on. */
  expectedUpdatedAt?: string;
  /** "Modifier": the same kind of change on the same task, edited by the user. */
  request?: AssistantRequest;
}

export interface AssistantUndoConflict {
  table: AssistantEntityTable;
  id: string;
  /** The field changed since; `"missing"` when the row is gone. */
  field: string;
  current: unknown;
}

export type AssistantUndoResult =
  | { actionId: string; status: "undone" }
  /** "modifié depuis": nothing was written back. */
  | { actionId: string; status: "conflict"; conflicts: AssistantUndoConflict[] }
  | { actionId: string; status: "unavailable" };

export interface AssistantRunFilters {
  clientId?: string;
  status?: AssistantRunStatus;
  limit?: number;
}

export interface AssistantActionFilters {
  runId?: string;
  clientId?: string;
  status?: AssistantActionStatus[];
  /** Made at or after this instant. */
  createdAfter?: string;
  limit?: number;
}
