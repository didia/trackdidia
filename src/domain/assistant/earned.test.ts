import { describe, expect, it } from "vitest";
import {
  autonomyOffers,
  hasReturned,
  normalizeAutonomyGrants,
  overridesWithGrants,
} from "./earned";
import { autonomyLevel } from "./policy";
import type { AssistantAction } from "./types";

const routines = new Set(["loop"]);
const action = (overrides: Partial<AssistantAction> = {}): AssistantAction =>
  ({
    clientId: "loop",
    actionType: "complete_task",
    status: "accepted",
    edited: false,
    decidedAt: "2026-03-01T12:00:00.000Z",
    undoneAt: null,
    ...overrides,
  }) as AssistantAction;
const many = (count: number, overrides: Partial<AssistantAction> = {}) =>
  Array.from({ length: count }, () => action(overrides));
const offers = (actions: AssistantAction[]) =>
  autonomyOffers({ actions, overrides: {}, routineIds: routines, today: "2026-03-20" });

describe("autonomyOffers", () => {
  it("offers after twenty answers with nine in ten accepted as they were", () => {
    expect(offers([...many(18), ...many(2, { status: "dismissed" })])).toEqual([
      { actionType: "complete_task", decided: 20, accepted: 18 },
    ]);
  });

  it("waits below twenty answers, under the share, or after a recent undo", () => {
    expect(offers(many(19))).toEqual([]);
    expect(offers([...many(17), ...many(3, { status: "dismissed" })])).toEqual([]);
    expect(offers([...many(17), ...many(3, { edited: true })])).toEqual([]);
    const undone = action({ status: "undone", undoneAt: "2026-03-10T12:00:00.000Z" });
    expect(offers([...many(20), undone])).toEqual([]);
  });

  it("counts only routines", () => {
    expect(offers(many(20, { clientId: "chat" }))).toEqual([]);
  });
});

describe("returning to propose", () => {
  const grantedAt = "2026-03-01T00:00:00.000Z";
  const undone = (day: string) =>
    action({ status: "undone", undoneAt: `2026-03-${day}T12:00:00.000Z` });
  const level = (actions: AssistantAction[], now = "2026-03-20T00:00:00.000Z") =>
    autonomyLevel(
      "complete_task",
      "loop",
      overridesWithGrants({
        overrides: {},
        grants: { complete_task: grantedAt },
        actions,
        routineIds: routines,
        now,
      }),
    );

  it("goes back after two undos within a week, and stays there", () => {
    expect(level([undone("02")])).toBe("report");
    expect(level([undone("02"), undone("12")])).toBe("report");
    expect(level([undone("02"), undone("08")])).toBe("propose");
    expect(level([undone("02"), undone("08")], "2026-09-01T00:00:00.000Z")).toBe("propose");
  });

  it("ignores undos made before the grant", () => {
    expect(
      hasReturned(
        "complete_task",
        "2026-03-05T00:00:00.000Z",
        [undone("02"), undone("03")],
        routines,
      ),
    ).toBe(false);
  });

  it("ends a grant after the undo history it rests on", () => {
    expect(level([], "2027-03-02T00:00:00.000Z")).toBe("propose");
  });

  it("keeps a level you lowered yourself", () => {
    const overrides = overridesWithGrants({
      overrides: { loop: { complete_task: "none" } },
      grants: { complete_task: grantedAt },
      actions: [],
      routineIds: routines,
      now: "2026-03-20T00:00:00.000Z",
    });
    expect(overrides.loop?.complete_task).toBe("none");
  });

  it("keeps only grants it understands", () => {
    expect(
      normalizeAutonomyGrants({ complete_task: grantedAt, remove_task: grantedAt, move_task: 3 }),
    ).toEqual({ complete_task: grantedAt });
  });
});
