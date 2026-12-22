import type { Project, Task } from "./types";

/** An active project untouched this long is flagged. */
export const STALE_PROJECT_DAYS = 30;

const DAY_MS = 86_400_000;

/** Latest change to each project or to any of its tasks, completed ones included. */
export const lastActivityByProject = (
  projects: readonly Project[],
  tasks: readonly Task[],
): Map<string, number> => {
  const latest = new Map(projects.map((item) => [item.id, Date.parse(item.updatedAt) || 0]));
  for (const task of tasks) {
    if (!task.projectId) continue;
    const at = Date.parse(task.completedAt ?? task.updatedAt) || 0;
    if (at > (latest.get(task.projectId) ?? Number.POSITIVE_INFINITY)) {
      latest.set(task.projectId, at);
    }
  }
  return latest;
};

/** Whole days without movement when an active project is stale, otherwise null. */
export const staleDays = (project: Project, lastActivity: number, nowMs: number): number | null => {
  if (project.status !== "active") return null;
  const days = Math.floor((nowMs - lastActivity) / DAY_MS);
  return days >= STALE_PROJECT_DAYS ? days : null;
};
