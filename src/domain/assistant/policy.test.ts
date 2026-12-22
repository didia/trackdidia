import {
  MAX_APPLIED_PER_RUN,
  MAX_EXISTING_TASKS_APPLIED,
  MAX_OPEN_QUESTIONS_PER_RUN,
  MAX_PROPOSED_PER_RUN,
} from "./limits";
import {
  ACTION_RULES,
  type AutonomyInput,
  autonomyLevel,
  decideAutonomy,
  EARNABLE_BY_LOOP,
  normalizeAutonomyOverrides,
} from "./policy";
import {
  ASSISTANT_ACTION_TYPES,
  ASSISTANT_PRESETS,
  type AssistantActionType,
  type AssistantPreset,
  AUTONOMY_LEVELS,
} from "./types";

const fresh = { applied: 0, proposed: 0, openQuestions: 0 };
const decide = (action: string, preset: string, extra: Partial<AutonomyInput> = {}): string => {
  const decision = decideAutonomy({
    actions: [action],
    preset,
    profile: "personal",
    paused: false,
    run: fresh,
    ...extra,
  });
  if (decision.kind === "apply") return decision.report ? "report" : "apply";
  return decision.kind === "suppressed" ? `suppressed:${decision.reason}` : decision.kind;
};

/** The table of the specification: interactive, loop, capture, legacy. */
const TABLE: Record<AssistantActionType, [string, string, string, string]> = {
  add_to_inbox: ["apply", "apply", "apply", "apply"],
  add_to_list: ["report", "propose", "denied", "report"],
  create_project: ["report", "propose", "denied", "report"],
  correct_inbox_item: ["report", "report", "denied", "denied"],
  clarify_inbox_item: ["report", "propose", "denied", "denied"],
  complete_task: ["report", "propose", "denied", "denied"],
  move_task: ["report", "propose", "denied", "denied"],
  set_priorities: ["report", "report", "denied", "denied"],
  set_day_plan: ["report", "report", "denied", "denied"],
  complete_recurring_task: ["propose", "propose", "denied", "denied"],
  remove_task: ["propose", "propose", "denied", "denied"],
  change_deadline: ["propose", "propose", "denied", "denied"],
  record_metric: ["report", "question", "denied", "denied"],
  draft_note: ["propose", "propose", "denied", "denied"],
  draft_follow_up: ["propose", "propose", "denied", "denied"],
  propose_review_item: ["propose", "propose", "denied", "denied"],
  ask_question: ["question", "question", "denied", "denied"],
  judge_day: ["question", "question", "denied", "denied"],
  change_commitment: ["denied", "denied", "denied", "denied"],
  categorize_transaction: ["report", "propose", "denied", "denied"],
  recategorize_user_transaction: ["propose", "propose", "denied", "denied"],
  assign_budget: ["report", "propose", "denied", "denied"],
  change_finance_structure: ["propose", "propose", "denied", "denied"],
  manage_finance_accounts: ["denied", "denied", "denied", "denied"],
  administer: ["denied", "denied", "denied", "denied"],
};

const ON_WORK: AssistantActionType[] = ["add_to_inbox", "add_to_list", "create_project"];

describe("decideAutonomy", () => {
  it.each(ASSISTANT_ACTION_TYPES)("follows the table for %s", (action) => {
    expect(ASSISTANT_PRESETS.map((preset) => decide(action, preset))).toEqual(TABLE[action]);
  });

  it.each(ASSISTANT_ACTION_TYPES)("limits %s on the work profile", (action) => {
    for (const [index, preset] of ASSISTANT_PRESETS.entries()) {
      expect(decide(action, preset, { profile: "work" })).toBe(
        ON_WORK.includes(action) ? TABLE[action][index] : "denied",
      );
    }
  });

  it("raises only what a loop can earn", () => {
    const raised: string[] = [];
    for (const action of ASSISTANT_ACTION_TYPES) {
      for (const preset of ASSISTANT_PRESETS) {
        for (const stored of AUTONOMY_LEVELS) {
          const level = autonomyLevel(action, preset, { [preset]: { [action]: stored } });
          if (
            AUTONOMY_LEVELS.indexOf(level) > AUTONOMY_LEVELS.indexOf(ACTION_RULES[action][preset])
          ) {
            raised.push(`${preset}:${action}:${level}`);
          }
        }
      }
    }
    expect([...new Set(raised)].sort()).toEqual(
      EARNABLE_BY_LOOP.map((action) => `loop:${action}:report`).sort(),
    );
  });

  it("never exceeds the highest level, whatever is stored", () => {
    for (const action of ASSISTANT_ACTION_TYPES) {
      for (const preset of ASSISTANT_PRESETS) {
        for (const stored of AUTONOMY_LEVELS) {
          const level = autonomyLevel(action, preset, { [preset]: { [action]: stored } });
          expect(AUTONOMY_LEVELS.indexOf(level)).toBeLessThanOrEqual(
            AUTONOMY_LEVELS.indexOf(ACTION_RULES[action].highest),
          );
          if (ACTION_RULES[action][preset] === "none") expect(level).toBe("none");
        }
      }
    }
  });

  it("lowers a level on request, for that preset only", () => {
    const overrides = { interactive: { complete_task: "propose" } } as const;
    expect(decide("complete_task", "interactive", { overrides })).toBe("propose");
    expect(decide("complete_task", "loop", { overrides })).toBe("propose");
    expect(
      decide("complete_task", "loop", { overrides: { loop: { complete_task: "apply" } } }),
    ).toBe("report");
    expect(decide("add_to_inbox", "interactive", { overrides })).toBe("apply");
  });

  it("takes the most restrictive of several actions", () => {
    expect(
      decide("add_to_inbox", "interactive", { actions: ["add_to_inbox", "change_deadline"] }),
    ).toBe("propose");
    expect(
      decide("add_to_inbox", "capture", { actions: ["add_to_inbox", "clarify_inbox_item"] }),
    ).toBe("denied");
  });

  it("refuses everything when paused, and what it does not know", () => {
    for (const preset of ASSISTANT_PRESETS) {
      expect(decide("add_to_inbox", preset, { paused: true })).toBe("suppressed:paused");
    }
    expect(decide("delete_everything", "interactive")).toBe("denied");
    expect(decide("add_to_inbox", "admin")).toBe("denied");
    expect(decide("add_to_inbox", "loop", { actions: [] })).toBe("denied");
  });

  it("turns a wide request into a proposal", () => {
    const at = { existingTasksTouched: MAX_EXISTING_TASKS_APPLIED };
    const over = { existingTasksTouched: MAX_EXISTING_TASKS_APPLIED + 1 };
    expect(decide("complete_task", "interactive", at)).toBe("report");
    expect(decide("complete_task", "interactive", over)).toBe("propose");
    expect(decide("assign_budget", "interactive", { financeLimitReached: true })).toBe("propose");
    expect(decide("judge_day", "interactive", over)).toBe("question");
  });

  it("stops at the run limits", () => {
    const run = (patch: Partial<typeof fresh>) => ({ run: { ...fresh, ...patch } });
    expect(decide("add_to_inbox", "loop", run({ applied: MAX_APPLIED_PER_RUN - 1 }))).toBe("apply");
    expect(decide("add_to_inbox", "loop", run({ applied: MAX_APPLIED_PER_RUN }))).toBe(
      "suppressed:run_limit",
    );
    expect(decide("move_task", "loop", run({ proposed: MAX_PROPOSED_PER_RUN }))).toBe(
      "suppressed:run_limit",
    );
    expect(decide("ask_question", "loop", run({ openQuestions: MAX_OPEN_QUESTIONS_PER_RUN }))).toBe(
      "suppressed:run_limit",
    );
  });

  it("does not repeat a change refused recently", () => {
    expect(decide("move_task", "loop", { refusedRecently: true })).toBe(
      "suppressed:recently_dismissed",
    );
  });
});

describe("normalizeAutonomyOverrides", () => {
  it("keeps only known presets, actions and levels", () => {
    const stored = {
      loop: { move_task: "report", unknown: "apply", complete_task: "always" },
      admin: { administer: "apply" },
      interactive: null,
    };
    expect(normalizeAutonomyOverrides(stored)).toEqual({ loop: { move_task: "report" } });
    expect(normalizeAutonomyOverrides("nonsense")).toEqual({});
  });

  it("is typed for every preset", () => {
    const preset: AssistantPreset = "legacy";
    expect(ACTION_RULES.add_to_inbox[preset]).toBe("apply");
  });
});
