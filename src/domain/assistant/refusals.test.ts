import { describe, expect, it } from "vitest";
import { assistantReview, refusalCounts, sameChangeRefused } from "./refusals";
import type { AssistantAction, AssistantRequest } from "./types";
import type { Task } from "../types";

const complete = (taskId = "task:a", expectedUpdatedAt = "v1"): AssistantRequest => ({
  type: "complete_task",
  taskId,
  expectedUpdatedAt,
});

const action = (overrides: Partial<AssistantAction> = {}): AssistantAction =>
  ({
    actionType: "complete_task",
    status: "dismissed",
    decisionReason: "wrong",
    request: complete(),
    createdAt: "2026-03-01T10:00:00.000Z",
    decidedAt: "2026-03-01T12:00:00.000Z",
    ...overrides,
  }) as AssistantAction;

describe("sameChangeRefused", () => {
  it("refuses the same change on the same task for fourteen days", () => {
    const request = complete("task:a", "a later version");
    expect(sameChangeRefused(request, null, [action()], "2026-03-14")).toBe(true);
    expect(sameChangeRefused(request, null, [action()], "2026-03-15")).toBe(false);
  });

  it("lets another task or another change through", () => {
    expect(sameChangeRefused(complete("task:b"), null, [action()], "2026-03-02")).toBe(false);
    const cancel: AssistantRequest = {
      type: "cancel_task",
      taskId: "task:a",
      expectedUpdatedAt: "v1",
    };
    expect(sameChangeRefused(cancel, null, [action()], "2026-03-02")).toBe(false);
    const move = (bucket: "next_action" | "someday_maybe"): AssistantRequest => ({
      type: "update_task",
      taskId: "task:a",
      expectedUpdatedAt: "v1",
      changes: { bucket },
    });
    const refusedMove = action({ request: move("someday_maybe") });
    expect(sameChangeRefused(move("next_action"), null, [refusedMove], "2026-03-02")).toBe(false);
    expect(sameChangeRefused(move("someday_maybe"), null, [refusedMove], "2026-03-02")).toBe(true);
  });

  it("keeps a new name and a new follow-up date apart, and every draft of one task together", () => {
    const task = { id: "task:a", waitingOn: null, followUpOn: null } as Task;
    const edit = (changes: { waitingOn?: string; followUpOn?: string }): AssistantRequest => ({
      type: "update_task",
      taskId: "task:a",
      expectedUpdatedAt: "v1",
      changes,
    });
    const refusedName = action({ request: edit({ waitingOn: "A" }) });
    const date = edit({ followUpOn: "2027-02-01" });
    expect(sameChangeRefused(date, task, [refusedName], "2026-03-02")).toBe(false);

    const draft = (message: string): AssistantRequest => ({
      type: "draft_follow_up",
      taskId: "task:a",
      expectedUpdatedAt: "v1",
      message,
    });
    const refused = action({ request: draft("Bonjour") });
    expect(sameChangeRefused(draft("Rebonjour"), task, [refused], "2026-03-02")).toBe(true);
  });

  it("does not take 'not now' or 'already done' as a no", () => {
    for (const decisionReason of ["not_now", "already_done"] as const) {
      expect(sameChangeRefused(complete(), null, [action({ decisionReason })], "2026-03-02")).toBe(
        false,
      );
    }
  });
});

describe("counts", () => {
  it("counts refusals by action and reason, and decisions by outcome", () => {
    const actions = [
      action(),
      action(),
      action({ decisionReason: "not_now" }),
      action({ status: "accepted" }),
      action({ status: "applied" }),
      action({ status: "expired" }),
      action({ status: "undone" }),
      action({ actionType: "ask_question", status: "dismissed" }),
    ];
    expect(refusalCounts(actions.slice(0, 3))).toEqual([
      { actionType: "complete_task", refusedFor: "wrong", count: 2 },
      { actionType: "complete_task", refusedFor: "not_now", count: 1 },
    ]);
    expect(assistantReview(actions)).toEqual({
      applied: 1,
      accepted: 1,
      refused: 3,
      expired: 1,
      undone: 1,
    });
  });
});
