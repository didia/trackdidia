import { describe, expect, it } from "vitest";
import { assistantMeasures, closedEvening, type EveningTiming, openedEvening } from "./measures";
import type { AssistantAction, AssistantRun } from "./types";

const today = "2026-03-28";
const now = "2026-03-28T22:00:00.000Z";

const action = (overrides: Partial<AssistantAction>): AssistantAction =>
  ({
    actionType: "move_task",
    status: "accepted",
    createdAt: "2026-03-20T12:00:00.000Z",
    decidedAt: "2026-03-20T13:00:00.000Z",
    expiresAt: null,
    ...overrides,
  }) as AssistantAction;

const run = (status: AssistantRun["status"], overrides: Partial<AssistantRun> = {}): AssistantRun =>
  ({
    kind: "evening",
    clientId: "routine",
    scopeKey: "2026-03-20",
    status,
    ...overrides,
  }) as AssistantRun;

const routineIds = new Set(["routine"]);

const timing = (date: string, minutes: number): EveningTiming => ({
  date,
  openedAt: `${date}T20:00:00.000Z`,
  seenAt: `${date}T20:00:00.000Z`,
  closedAt: `${date}T20:0${minutes}:00.000Z`,
});

describe("assistantMeasures", () => {
  it("measures nothing as null, not as zero", () => {
    const nothing = { closedDates: [], timings: [], actions: [], runs: [], overdueCoach: 0 };
    expect(assistantMeasures({ today, now, routineIds, ...nothing })).toEqual({
      closedPerWeek: 0,
      medianCloseMinutes: null,
      overdue: 0,
      acceptedShare: null,
      undoneShare: null,
      eveningSuccessShare: null,
    });
  });

  it("reads the last four weeks", () => {
    const measures = assistantMeasures({
      today,
      now,
      routineIds,
      overdueCoach: 2,
      closedDates: ["2026-02-01", "2026-03-01", "2026-03-10", "2026-03-20", "2026-03-28"],
      timings: [timing("2026-03-20", 2), timing("2026-03-21", 4), timing("2026-02-01", 9)],
      actions: [
        action({}),
        action({}),
        action({ status: "dismissed" }),
        // Accepted, then undone: decided, and not a yes.
        action({ status: "undone", expiresAt: "2026-03-30T00:00:00.000Z" }),
        action({ status: "proposed", decidedAt: null, expiresAt: "2026-03-27T00:00:00.000Z" }),
        action({ status: "dismissed", actionType: "ask_question" }),
      ],
      runs: [
        run("failed"),
        run("completed"),
        run("failed", { scopeKey: "2026-03-21" }),
        run("running", { scopeKey: "2026-03-22" }),
        run("failed", { kind: "weekly" }),
        run("failed", { clientId: "chat", scopeKey: "2026-03-23" }),
      ],
    });

    expect(measures).toEqual({
      closedPerWeek: 1,
      medianCloseMinutes: 3,
      overdue: 3,
      acceptedShare: 0.5,
      undoneShare: 1 / 3,
      eveningSuccessShare: 0.5,
    });
  });

  it("counts the week from the first closed day, not from four weeks ago", () => {
    const closedDates = [14, 15, 16, 17, 18, 21, 22, 23, 24, 25].map((day) => `2026-03-${day}`);
    const measures = assistantMeasures({
      today,
      now,
      routineIds,
      overdueCoach: 0,
      closedDates,
      timings: [],
      actions: [],
      runs: [],
    });
    expect(measures.closedPerWeek).toBe(5);
  });
});

describe("evening timings", () => {
  it("starts again after half an hour away, and keeps the time of a closed day", () => {
    const at = (clock: string) => `${today}T${clock}:00.000Z`;
    let timings = openedEvening([], today, at("14:00"));
    timings = openedEvening(timings, today, at("20:30"));
    timings = openedEvening(timings, today, at("20:45"));
    expect(timings[0]).toMatchObject({ openedAt: at("20:30"), seenAt: at("20:45") });

    const closed = closedEvening(timings, today, at("20:47"));
    expect(openedEvening(closed, today, at("23:00"))).toEqual(closed);
    expect(closedEvening(closed, today, at("23:00"))[0].closedAt).toBe(at("20:47"));
  });
});
