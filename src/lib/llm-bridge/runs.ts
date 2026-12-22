/**
 * Every bridge write goes through the journal, which needs a run. A client may open its own; one
 * that talks with you gets an automatic `adhoc` run, so its calls stay as they were.
 */
import type { AssistantOutcome, AssistantRequest } from "../../domain/assistant/types";
import { getTodayDate } from "../date";
import type { AppRepository } from "../storage/repository";
import type { BridgeAccess } from "./common";

export interface RunWriter {
  submit(input: {
    idempotencyKey: string;
    reason: string;
    request: AssistantRequest;
    existingTasksInCall?: number;
  }): Promise<AssistantOutcome>;
  close(): Promise<void>;
}

export const clientIdOf = (access: BridgeAccess): string => {
  if (!access.clientId) throw new Error("Unknown assistant client.");
  return access.clientId;
};

export const runWriter = async (
  repository: AppRepository,
  access: BridgeAccess,
  givenRunId: string | undefined,
): Promise<RunWriter> => {
  const clientId = clientIdOf(access);
  if (givenRunId === undefined && access.requiresRun) {
    throw new Error("This client must call start_run first and pass its runId.");
  }
  const openRun = () =>
    repository.startAssistantRun({ clientId, kind: "adhoc", scopeKey: getTodayDate() });
  let runId = givenRunId ?? null;

  return {
    async submit(input) {
      const automatic = givenRunId === undefined;
      const fresh = automatic && runId === null;
      runId ??= (await openRun()).id;
      const send = (id: string) =>
        repository.submitAssistantAction({ ...input, clientId, runId: id });
      const outcome = await send(runId);
      // An automatic run that is full is followed by another: one call may carry more than a run.
      if (
        automatic &&
        !fresh &&
        outcome.status === "suppressed" &&
        outcome.reason === "run_limit"
      ) {
        await repository.finishAssistantRun(runId, "completed", "");
        runId = (await openRun()).id;
        return send(runId);
      }
      return outcome;
    },
    async close() {
      if (givenRunId === undefined && runId !== null) {
        await repository.finishAssistantRun(runId, "completed", "");
      }
    },
  };
};

/** What to tell the model when nothing was done. */
export const refusalText = (outcome: AssistantOutcome): string | null => {
  switch (outcome.status) {
    case "suppressed":
      return outcome.reason === "paused"
        ? "The user paused the assistant: nothing may be written for now."
        : outcome.reason === "run_limit"
          ? "The limit of changes is reached."
          : "The user recently refused this.";
    case "denied":
    case "invalid":
      return outcome.reason;
    default:
      return null;
  }
};
