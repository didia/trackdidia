import {
  completedEveningRun,
  countRunActions,
  isRunAlive,
  overdueEvening,
  runToAnnounce,
} from "./evening-run";
import type { AssistantAction, AssistantClient, AssistantRun } from "./types";

const clients = [
  { id: "routine", preset: "loop" },
  { id: "chat", preset: "interactive" },
] as AssistantClient[];

const run = (id: string, overrides: Partial<AssistantRun> = {}): AssistantRun =>
  ({
    id,
    clientId: "routine",
    kind: "evening",
    scopeKey: "2026-03-10",
    status: "completed",
    startedAt: new Date(2026, 2, 10, 20, 30).toISOString(),
    endedAt: new Date(2026, 2, 10, 20, 32).toISOString(),
    ...overrides,
  }) as AssistantRun;

describe("the evening run", () => {
  it("is a completed evening run of a routine", () => {
    const runs = [
      run("chat", { clientId: "chat" }),
      run("failed", { status: "failed" }),
      run("morning", { kind: "morning" }),
      run("good"),
    ];
    expect(completedEveningRun(runs, clients, "2026-03-10")?.id).toBe("good");
    expect(completedEveningRun(runs, clients, "2026-03-11")).toBeNull();
  });

  it("is overdue an hour after the planned time", () => {
    expect(overdueEvening(new Date(2026, 2, 10, 21, 29), "20:30")).toBeNull();
    expect(overdueEvening(new Date(2026, 2, 10, 21, 30), "20:30")).toBe("2026-03-10");
    expect(overdueEvening(new Date(2026, 2, 11, 2, 0), "20:30")).toBe("2026-03-10");
    expect(overdueEvening(new Date(2026, 2, 11, 3, 0), "20:30")).toBeNull();
  });

  it("is still said for a time so late that the hour ends after midnight", () => {
    expect(overdueEvening(new Date(2026, 2, 10, 23, 59), "23:30")).toBeNull();
    expect(overdueEvening(new Date(2026, 2, 11, 0, 29), "23:30")).toBeNull();
    expect(overdueEvening(new Date(2026, 2, 11, 0, 30), "23:30")).toBe("2026-03-10");
  });

  it("takes an open run as working until it stops doing anything", () => {
    const open = run("a", { startedAt: new Date(2026, 2, 10, 20, 30).toISOString() });
    expect(isRunAlive(new Date(2026, 2, 10, 20, 50), open, null)).toBe(true);
    expect(isRunAlive(new Date(2026, 2, 10, 21, 30), open, null)).toBe(false);
    const acted = new Date(2026, 2, 10, 21, 20).toISOString();
    expect(isRunAlive(new Date(2026, 2, 10, 21, 30), open, acted)).toBe(true);
  });

  it("is announced once, shortly after it ends, also past midnight", () => {
    const soon = new Date(2026, 2, 10, 20, 40);
    expect(runToAnnounce([run("a")], clients, soon, null)?.id).toBe("a");
    expect(runToAnnounce([run("a")], clients, soon, "a")).toBeNull();
    expect(runToAnnounce([run("a")], clients, new Date(2026, 2, 10, 23, 0), null)).toBeNull();
    const late = run("b", { endedAt: new Date(2026, 2, 11, 0, 5).toISOString() });
    expect(runToAnnounce([late], clients, new Date(2026, 2, 11, 0, 10), null)?.id).toBe("b");
  });

  it("counts what was applied, what waits and what is asked", () => {
    const action = (status: string, actionType = "update_task") =>
      ({ status, actionType }) as AssistantAction;
    expect(
      countRunActions([
        action("applied"),
        action("proposed"),
        action("proposed", "ask_question"),
        action("expired"),
      ]),
    ).toEqual({ applied: 1, proposed: 1, questions: 1 });
  });
});
