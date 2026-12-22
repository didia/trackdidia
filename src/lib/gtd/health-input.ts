import { HEALTH_WINDOW_DAYS } from "../../domain/insights/constants";
import { addDays, toLocalDateString } from "../date";
import type { AppRepository } from "../storage/repository";
import type { GtdHealthInput } from "./health-report";

/** What the health report reads. It never reconciles: a read does not write. */
export const loadGtdHealthInput = async (
  repository: AppRepository,
  now: string,
  windowDays: number = HEALTH_WINDOW_DAYS,
): Promise<GtdHealthInput> => {
  const today = toLocalDateString(now);
  const [tasks, projects, contexts, events, sessions] = await Promise.all([
    repository.listTasks({ includeCompleted: true }),
    repository.listProjects(),
    repository.listContexts(),
    repository.listTaskEvents(),
    repository.listPomodoroSessionsBetween(addDays(today, -(windowDays - 1)), today),
  ]);
  return { tasks, projects, contexts, events, sessions, now, windowDays };
};
