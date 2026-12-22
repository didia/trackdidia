import { describe, expect, it } from "vitest";
import type { PomodoroSessionDetails, Project, Task } from "../../domain/types";
import { summarizePomodoroRange } from "./range";

const session = (
  id: string,
  date: string,
  status: "completed" | "cancelled" | "running",
  parts: [string | null, string | null, number, number | null][],
): PomodoroSessionDetails =>
  ({
    id,
    kind: "focus",
    status,
    date,
    segments: parts.map(([taskId, title, from, to], index) => ({
      id: `${id}-${index}`,
      sessionId: id,
      taskId,
      title,
      startedAt: new Date(Date.UTC(2026, 2, 10, 9, from)).toISOString(),
      endedAt: to === null ? null : new Date(Date.UTC(2026, 2, 10, 9, to)).toISOString(),
    })),
  }) as unknown as PomodoroSessionDetails;

const tasks = [
  { id: "t1", title: "Écrire", projectId: "p1" },
  { id: "secret", title: "Privé", projectId: "p1" },
] as Task[];
const projects = [{ id: "p1", title: "Plan" }] as Project[];
const now = new Date(Date.UTC(2026, 2, 10, 10, 0)).toISOString();

describe("summarizePomodoroRange", () => {
  it("counts cancelled minutes but not as completed, and masks hidden tasks", () => {
    const summary = summarizePomodoroRange(
      [
        session("a", "2026-03-10", "completed", [["t1", null, 0, 25]]),
        session("b", "2026-03-09", "cancelled", [
          ["secret", null, 0, 10],
          [null, "Email", 10, 15],
        ]),
        session("c", "2026-03-10", "running", [["t1", null, 30, null]]),
        session("d", "2026-03-01", "completed", [["t1", null, 0, 25]]),
      ],
      tasks,
      projects,
      { from: "2026-03-09", to: "2026-03-10", now, isHiddenTask: (id) => id === "secret" },
    );

    expect(summary.totals).toEqual({
      completedFocus: 1,
      cancelledFocus: 1,
      focusMinutes: 40,
      switchesPerFocus: 0,
      offListMinutes: 5,
    });
    expect(summary.days.map((day) => [day.date, day.focusMinutes, day.switches])).toEqual([
      ["2026-03-10", 25, 0],
      ["2026-03-09", 15, 1],
    ]);
    expect(summary.byTask.map((row) => [row.title, row.minutes])).toEqual([
      ["Écrire", 25],
      ["(masqué)", 10],
      ["Email", 5],
    ]);
    expect(JSON.stringify(summary)).not.toContain("Privé");
    expect(summary.byProject.map((row) => [row.title, row.minutes])).toEqual([
      ["Plan", 25],
      ["(masqué)", 10],
    ]);
  });
});
