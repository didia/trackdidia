import {
  MAX_APPLIED_PER_RUN,
  MAX_EXISTING_TASKS_APPLIED,
  MAX_OPEN_QUESTIONS_PER_RUN,
  MAX_PROPOSED_PER_RUN,
} from "./limits";
import {
  ASSISTANT_ACTION_TYPES,
  ASSISTANT_PRESETS,
  type AssistantActionType,
  type AssistantAutonomyOverrides,
  type AssistantPreset,
  AUTONOMY_LEVELS,
  type AutonomyLevel,
} from "./types";

interface ActionRule {
  interactive: AutonomyLevel;
  loop: AutonomyLevel;
  capture: AutonomyLevel;
  /** The token that existed before clients: exactly what it could do then. */
  legacy: AutonomyLevel;
  /** A limit in code. */
  highest: AutonomyLevel;
  /** Absent from the `work` profile. */
  personalOnly: boolean;
}

const rule = (
  interactive: AutonomyLevel,
  loop: AutonomyLevel,
  highest: AutonomyLevel,
  personalOnly: boolean,
  others: Partial<Pick<ActionRule, "capture" | "legacy">> = {},
): ActionRule => ({
  interactive,
  loop,
  highest,
  personalOnly,
  capture: others.capture ?? "none",
  legacy: others.legacy ?? "none",
});

export const ACTION_RULES: Readonly<Record<AssistantActionType, ActionRule>> = {
  add_to_inbox: rule("apply", "apply", "apply", false, { capture: "apply", legacy: "apply" }),
  create_project: rule("report", "propose", "report", false, { legacy: "report" }),
  correct_inbox_item: rule("report", "report", "apply", false),
  // `legacy` could already add a task straight into a list.
  clarify_inbox_item: rule("report", "propose", "report", false, { legacy: "report" }),
  complete_task: rule("report", "propose", "report", false),
  move_task: rule("report", "propose", "report", false),
  set_priorities: rule("report", "report", "report", true),
  complete_recurring_task: rule("propose", "propose", "propose", false),
  remove_task: rule("propose", "propose", "propose", false),
  change_deadline: rule("propose", "propose", "propose", false),
  record_metric: rule("report", "question", "report", true),
  draft_note: rule("propose", "propose", "propose", true),
  propose_review_item: rule("propose", "propose", "propose", true),
  ask_question: rule("question", "question", "question", true),
  judge_day: rule("question", "question", "question", true),
  change_commitment: rule("none", "none", "none", false),
  categorize_transaction: rule("report", "propose", "report", true),
  recategorize_user_transaction: rule("propose", "propose", "propose", true),
  assign_budget: rule("report", "propose", "report", true),
  change_finance_structure: rule("propose", "propose", "propose", true),
  manage_finance_accounts: rule("none", "none", "none", true),
  administer: rule("none", "none", "none", false),
};

export const isAssistantActionType = (value: unknown): value is AssistantActionType =>
  typeof value === "string" && (ASSISTANT_ACTION_TYPES as readonly string[]).includes(value);

export const isAssistantPreset = (value: unknown): value is AssistantPreset =>
  typeof value === "string" && (ASSISTANT_PRESETS as readonly string[]).includes(value);

const rank = (level: AutonomyLevel): number => AUTONOMY_LEVELS.indexOf(level);

const lowest = (levels: AutonomyLevel[]): AutonomyLevel =>
  levels.reduce((low, level) => (rank(level) < rank(low) ? level : low), "apply");

/**
 * The level of one action for one kind of client. An override never exceeds the highest level and
 * never turns on something the preset does not do at all.
 */
export const autonomyLevel = (
  action: AssistantActionType,
  preset: AssistantPreset,
  overrides: AssistantAutonomyOverrides = {},
): AutonomyLevel => {
  const actionRule = ACTION_RULES[action];
  const base = actionRule[preset];
  if (base === "none") return "none";
  return lowest([overrides[preset]?.[action] ?? base, actionRule.highest]);
};

export interface AutonomyInput {
  /** Everything the change amounts to; the most restrictive level wins. */
  actions: readonly string[];
  preset: string;
  profile: "personal" | "work";
  paused: boolean;
  overrides?: AssistantAutonomyOverrides;
  /** Existing tasks touched by the whole request this change belongs to. */
  existingTasksTouched?: number;
  /** What the current run did already. */
  run: { applied: number; proposed: number; openQuestions: number };
  refusedRecently?: boolean;
  /** A finance limit is reached (too many transactions, or less than zero left to assign). */
  financeLimitReached?: boolean;
}

export type AutonomyDecision =
  | { kind: "apply"; report: boolean }
  | { kind: "propose" }
  | { kind: "question" }
  | { kind: "suppressed"; reason: "paused" | "recently_dismissed" | "run_limit" }
  | { kind: "denied"; reason: string };

/** What happens to one change. Pure: no repository, no clock, no claim made by the model. */
export const decideAutonomy = (input: AutonomyInput): AutonomyDecision => {
  if (input.paused) return { kind: "suppressed", reason: "paused" };
  const { preset, actions } = input;
  if (!isAssistantPreset(preset)) return { kind: "denied", reason: "unknown client preset" };
  if (actions.length === 0 || !actions.every(isAssistantActionType)) {
    return { kind: "denied", reason: "unknown action" };
  }
  if (input.profile === "work" && actions.some((action) => ACTION_RULES[action].personalOnly)) {
    return { kind: "denied", reason: "not available on this device profile" };
  }

  let level = lowest(actions.map((action) => autonomyLevel(action, preset, input.overrides)));
  if (level === "none") return { kind: "denied", reason: "this client may not do that" };
  if (input.refusedRecently) return { kind: "suppressed", reason: "recently_dismissed" };

  const tooWide =
    (input.existingTasksTouched ?? 0) > MAX_EXISTING_TASKS_APPLIED || input.financeLimitReached;
  if (tooWide && rank(level) > rank("propose")) level = "propose";

  const full = (count: number, max: number) => count >= max;
  if (level === "question") {
    return full(input.run.openQuestions, MAX_OPEN_QUESTIONS_PER_RUN)
      ? { kind: "suppressed", reason: "run_limit" }
      : { kind: "question" };
  }
  if (level === "propose") {
    return full(input.run.proposed, MAX_PROPOSED_PER_RUN)
      ? { kind: "suppressed", reason: "run_limit" }
      : { kind: "propose" };
  }
  return full(input.run.applied, MAX_APPLIED_PER_RUN)
    ? { kind: "suppressed", reason: "run_limit" }
    : { kind: "apply", report: level === "report" };
};

/** Keeps only known presets, actions and levels from a stored value. */
export const normalizeAutonomyOverrides = (value: unknown): AssistantAutonomyOverrides => {
  if (!value || typeof value !== "object") return {};
  const result: AssistantAutonomyOverrides = {};
  for (const preset of ASSISTANT_PRESETS) {
    const stored = (value as Record<string, unknown>)[preset];
    if (!stored || typeof stored !== "object") continue;
    const entries = Object.entries(stored).filter(
      ([action, level]) =>
        isAssistantActionType(action) && (AUTONOMY_LEVELS as readonly unknown[]).includes(level),
    );
    if (entries.length > 0) result[preset] = Object.fromEntries(entries);
  }
  return result;
};
