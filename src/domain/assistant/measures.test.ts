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

const run = (status: AssistantRun["status"], kind: AssistantRun["kind"] = "evening") =>
  ({ kind, status, startedAt: "2026-03-20T12:00:00.000Z" }) as AssistantRun;

const timing = (date: string, minutes: number): EveningTiming => ({
  date,
  openedAt: `${date}T20:00:00.000Z`,
  closedAt: `${date}T20:0${minutes}:00.000Z`,
});

describe("assistantMeasures", () => {
  it("measures nothing as null, not as zero", () => {
    expect(
      assistantMeasures({ today, now, closedDates: [], timings: [], actions: [], runs: [] }),
    ).toEqual({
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
      closedDates: ["2026-02-01", "2026-03-01", "2026-03-10", "2026-03-20", "2026-03-28"],
      timings: [timing("2026-03-20", 2), timing("2026-03-21", 4), timing("2026-02-01", 9)],
      actions: [
        action({}),
        action({}),
        action({ status: "dismissed" }),
        action({ status: "undone" }),
        action({ status: "proposed", decidedAt: null, expiresAt: "2026-03-27T00:00:00.000Z" }),
        action({ status: "dismissed", actionType: "ask_question" }),
      ],
      runs: [run("completed"), run("failed"), run("running"), run("failed", "weekly")],
    });

    expect(measures).toEqual({
      closedPerWeek: 1,
      medianCloseMinutes: 3,
      overdue: 1,
      acceptedShare: 2 / 3,
      undoneShare: 1 / 3,
      eveningSuccessShare: 0.5,
    });
  });
});

describe("evening timings", () => {
  it("keeps the first opening and the first closing of a day", () => {
    const opened = openedEvening([], today, "a");
    expect(openedEvening(opened, today, "b")).toEqual(opened);
    const closed = closedEvening(opened, today, "c");
    expect(closedEvening(closed, today, "d")[0]).toEqual({
      date: today,
      openedAt: "a",
      closedAt: "c",
    });
  });
});
