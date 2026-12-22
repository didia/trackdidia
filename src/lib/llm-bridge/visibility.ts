/**
 * What the user keeps out of every client's view (`llmBridgeExcludedContextIds`). The one place
 * that decides it, for reads and write responses alike. A convenience boundary: it depends on
 * contexts being set.
 */
import type { Project, Task, TaskContext } from "../../domain/types";
import { effectiveTaskContextIds } from "../gtd/engine";
import type { AppRepository } from "../storage/repository";

export interface BridgeVisibility {
  isHiddenProject(project: Project): boolean;
  isHiddenTask(task: Task): boolean;
  visibleProjects: Project[];
  visibleContexts: TaskContext[];
  /** What a read says about the filter: names of the excluded contexts and a count, never titles. */
  filterInfo(tasks: Task[]): { excludedContexts: string[]; hiddenTaskCount: number };
}

export const buildVisibility = (
  excludedContextIds: readonly string[],
  projects: Project[],
  contexts: TaskContext[],
): BridgeVisibility => {
  const excluded = new Set(excludedContextIds);
  const intersects = (ids: readonly string[]) => ids.some((id) => excluded.has(id));
  const isHiddenProject = (project: Project) => intersects(project.contextIds);
  const hiddenProjectIds = new Set(projects.filter(isHiddenProject).map((project) => project.id));
  const isHiddenTask = (task: Task) =>
    excluded.size > 0 &&
    ((task.projectId !== null && hiddenProjectIds.has(task.projectId)) ||
      intersects(effectiveTaskContextIds(task, projects)));

  return {
    isHiddenProject,
    isHiddenTask,
    visibleProjects: projects.filter((project) => !isHiddenProject(project)),
    visibleContexts: contexts.filter((context) => !excluded.has(context.id)),
    filterInfo: (tasks) => ({
      excludedContexts: contexts
        .filter((context) => excluded.has(context.id))
        .map((context) => context.name),
      hiddenTaskCount: tasks.filter((task) => task.status === "active" && isHiddenTask(task))
        .length,
    }),
  };
};

export const loadVisibility = async (
  repository: AppRepository,
): Promise<{ visibility: BridgeVisibility; projects: Project[]; contexts: TaskContext[] }> => {
  const [settings, projects, contexts] = await Promise.all([
    repository.getSettings(),
    repository.listProjects(),
    repository.listContexts(),
  ]);
  return {
    visibility: buildVisibility(settings.llmBridgeExcludedContextIds, projects, contexts),
    projects,
    contexts,
  };
};
