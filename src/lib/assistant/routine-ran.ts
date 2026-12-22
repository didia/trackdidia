import { completedRoutineRun } from "../../domain/assistant/evening-run";
import type { AssistantRunKind } from "../../domain/assistant/types";
import type { AppRepository } from "../storage/repository";

/**
 * Whether a routine already prepared this evening, week or month. The in-app coach then writes
 * nothing of its own for that moment: you hear one voice. You can still ask it.
 */
export const routineRan = async (
  repository: AppRepository,
  kind: AssistantRunKind,
  scopeKey: string,
): Promise<boolean> => {
  const [runs, clients] = await Promise.all([
    repository.listAssistantRuns({ status: "completed" }),
    repository.listAssistantClients(),
  ]);
  return completedRoutineRun(runs, clients, kind, scopeKey) !== null;
};
