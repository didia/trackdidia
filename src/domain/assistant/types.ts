/** The assistant: what outside clients may do. See docs/assistant.md. */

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
  "complete_recurring_task",
  "remove_task",
  "change_deadline",
  "record_metric",
  "draft_note",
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
