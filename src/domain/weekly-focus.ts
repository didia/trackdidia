import type { PomodoroTaskSummary, Project } from "./types";

export interface ProjectFocus {
  /** Null gathers focus on tasks without a project and on free titles. */
  projectId: string | null;
  title: string | null;
  totalSeconds: number;
}

/** Focus time over several days, grouped by project, largest first; "no project" comes last. */
export const buildFocusByProject = (
  days: PomodoroTaskSummary[][],
  projects: Project[],
): ProjectFocus[] => {
  const titles = new Map(projects.map((project) => [project.id, project.title] as const));
  const totals = new Map<string | null, number>();
  for (const summary of days.flat()) {
    const id = summary.projectId && titles.has(summary.projectId) ? summary.projectId : null;
    totals.set(id, (totals.get(id) ?? 0) + summary.totalSeconds);
  }
  return [...totals.entries()]
    .map(([projectId, totalSeconds]) => ({
      projectId,
      title: projectId ? (titles.get(projectId) ?? null) : null,
      totalSeconds,
    }))
    .sort(
      (a, b) =>
        Number(a.projectId === null) - Number(b.projectId === null) ||
        b.totalSeconds - a.totalSeconds,
    );
};
