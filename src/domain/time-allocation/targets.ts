import type { AllocationTarget } from "./types";

export const IGNORE_GROUP = "ignore";

/** Slots are grouped by project; a task without a project is its own group. Null = ignore. */
export const groupKey = (target: AllocationTarget | null): string => {
  if (!target) return IGNORE_GROUP;
  if (target.projectId) return target.projectId;
  return target.taskId ? `task:${target.taskId}` : "none";
};
