import {
  completedEveningRun,
  countRunActions,
  isEveningRunOverdue,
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

  it("is overdue an hour after the planned time, on the day itself", () => {
    expect(isEveningRunOverdue(new Date(2026, 2, 10, 21, 29), "20:30", "2026-03-10")).toBe(false);
    expect(isEveningRunOverdue(new Date(2026, 2, 10, 21, 30), "20:30", "2026-03-10")).toBe(true);
    expect(isEveningRunOverdue(new Date(2026, 2, 11, 22, 0), "20:30", "2026-03-10")).toBe(false);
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
