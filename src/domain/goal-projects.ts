import type { AnnualGoal, PomodoroTaskSummary, Project, Task } from "./types";
import { toLocalDateString } from "../lib/date";

export interface IdleGoal {
  goalId: string;
  goalTitle: string;
  projectId: string;
  projectTitle: string;
}

/**
 * Active goals whose linked project saw no completed task and no focus time between the two
 * dates. A goal without a linked project is not judged.
 */
export const findIdleGoals = ({
  goals,
  links,
  projects,
  completedTasks,
  focus,
  startDate,
  endDate,
}: {
  goals: AnnualGoal[];
  links: Record<string, string>;
  projects: Project[];
  completedTasks: Task[];
  focus: PomodoroTaskSummary[];
  startDate: string;
  endDate: string;
}): IdleGoal[] => {
  const worked = new Set<string>();
  for (const task of completedTasks) {
    const day = task.completedAt ? toLocalDateString(task.completedAt) : "";
    if (task.projectId && day >= startDate && day <= endDate) {
      worked.add(task.projectId);
    }
  }
  for (const summary of focus) {
    if (summary.projectId && summary.totalSeconds > 0) {
      worked.add(summary.projectId);
    }
  }

  return goals.flatMap((goal) => {
    const project = projects.find((item) => item.id === links[goal.id]);
    return goal.status === "active" && project && !worked.has(project.id)
      ? [
          {
            goalId: goal.id,
            goalTitle: goal.title,
            projectId: project.id,
            projectTitle: project.title,
          },
        ]
      : [];
  });
};
