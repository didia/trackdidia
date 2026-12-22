/**
 * Every bridge write goes through the journal, which needs a run. A client may open its own; one
 * that talks with you gets an automatic `adhoc` run, so its calls stay as they were.
 */
import { MAX_IDEMPOTENCY_KEY_LENGTH } from "../../domain/assistant/requests";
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

/** A journal key within its length: a long one is told apart by a digest, never just cut. */
export const boundedKey = (key: string): string => {
  if (key.length <= MAX_IDEMPOTENCY_KEY_LENGTH) return key;
  // FNV-1a, 64 bits.
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < key.length; index += 1) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(key.charCodeAt(index))) * 0x100000001b3n);
  }
  const digest = hash.toString(16).padStart(16, "0");
  return `${key.slice(0, MAX_IDEMPOTENCY_KEY_LENGTH - digest.length - 1)}#${digest}`;
};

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
  // What was written is committed: failing to close its run must not report it as an error.
  // An unclosed run is abandoned after a while anyway.
  const finish = (id: string) =>
    repository.finishAssistantRun(id, "completed", "").then(
      () => undefined,
      () => undefined,
    );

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
        await finish(runId);
        runId = (await openRun()).id;
        return send(runId);
      }
      return outcome;
    },
    async close() {
      if (givenRunId === undefined && runId !== null) {
        await finish(runId);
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
          : outcome.reason === "day_limit"
            ? "Today's limit of changes is reached: stop until tomorrow."
            : "The user recently refused this.";
    case "denied":
    case "invalid":
      return outcome.reason;
    default:
      return null;
  }
};
