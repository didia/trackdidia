import { describe, expect, it } from "vitest";
import type { PomodoroTaskSummary, Project } from "./types";
import { buildFocusByProject } from "./weekly-focus";

const summary = (projectId: string | null, totalSeconds: number) =>
  ({ projectId, totalSeconds }) as PomodoroTaskSummary;

describe("buildFocusByProject", () => {
  it("adds the days up by project, largest first and no project last", () => {
    const result = buildFocusByProject(
      [
        [summary("p1", 600), summary(null, 5000)],
        [summary("p2", 900), summary("p1", 600), summary("gone", 100)],
      ],
      [
        { id: "p1", title: "Maison" },
        { id: "p2", title: "Travail" },
      ] as Project[],
    );

    expect(result.map((row) => [row.title, row.totalSeconds])).toEqual([
      ["Maison", 1200],
      ["Travail", 900],
      [null, 5100],
    ]);
  });
});
