import { lastActivityByProject, staleDays } from "./project-activity";
import type { Project, Task } from "./types";

const project = { id: "p", status: "active", updatedAt: "2026-01-01T00:00:00.000Z" } as Project;
const now = Date.parse("2026-03-15T00:00:00.000Z");

describe("project activity", () => {
  it("counts a completed task as movement", () => {
    const task = {
      projectId: "p",
      updatedAt: "2026-02-01T00:00:00.000Z",
      completedAt: "2026-03-10T00:00:00.000Z",
    } as Task;

    expect(lastActivityByProject([project], [task]).get("p")).toBe(Date.parse(task.completedAt!));
  });

  it("flags only active projects left for a month", () => {
    const last = Date.parse(project.updatedAt);

    expect(staleDays(project, last, now)).toBe(73);
    expect(staleDays({ ...project, status: "on_hold" }, last, now)).toBeNull();
    expect(staleDays(project, now - 86_400_000, now)).toBeNull();
  });
});
