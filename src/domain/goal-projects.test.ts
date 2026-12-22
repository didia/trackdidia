import { describe, expect, it } from "vitest";
import { findIdleGoals } from "./goal-projects";
import type { AnnualGoal, PomodoroTaskSummary, Project, Task } from "./types";

const goals = ["a", "b", "c", "d"].map((id) => ({ id, title: id, status: "active" }) as AnnualGoal);
const projects = ["p1", "p2", "p3"].map((id) => ({ id, title: id }) as Project);

describe("findIdleGoals", () => {
  it("lists only linked goals whose project saw no work", () => {
    const idle = findIdleGoals({
      goals,
      links: { a: "p1", b: "p2", c: "p3" },
      projects,
      completedTasks: [{ projectId: "p1", completedAt: "2027-01-05T12:00:00" } as Task],
      focus: [{ projectId: "p2", totalSeconds: 60 } as PomodoroTaskSummary],
      startDate: "2027-01-03",
      endDate: "2027-01-09",
    });

    expect(idle.map((goal) => goal.goalId)).toEqual(["c"]);
  });
});
