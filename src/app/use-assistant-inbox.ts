import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AssistantAction,
  AssistantClient,
  AssistantDecisionReason,
  AssistantRequest,
  AssistantRun,
  AssistantUndoConflict,
} from "../domain/assistant/types";
import type { AiProposal, Project, Task, TaskContext } from "../domain/types";
import { applyCoachProposal } from "../lib/ai/proposals/apply-proposal";
import { addDays, getTodayDate } from "../lib/date";
import { logDebug } from "../lib/debug";
import { useAppContext } from "./app-context";
import { notifyAssistantChange, subscribeAssistantChange } from "./assistant-change";
import { notifyGtdExternalChange, subscribeGtdExternalChange } from "./gtd-external-change";

/** Coach suggestions older than this are expired anyway. */
const COACH_LOOKBACK_DAYS = 8;
const ACTION_LIMIT = 500;
const RUN_LIMIT = 100;

export type AssistantNotice =
  | { kind: "stale" }
  | { kind: "expired" }
  | { kind: "refused"; reason: string }
  | { kind: "conflict"; conflicts: AssistantUndoConflict[] }
  | { kind: "unavailable" }
  | { kind: "error" };

export interface AssistantData {
  actions: AssistantAction[];
  runs: AssistantRun[];
  clients: AssistantClient[];
  tasks: Map<string, Task>;
  projects: Map<string, Project>;
  contexts: Map<string, TaskContext>;
  coach: AiProposal[];
}

const byId = <T extends { id: string }>(rows: T[]) => new Map(rows.map((row) => [row.id, row]));

/**
 * Everything the assistant screens show and do. Decisions go through the repository; a task that
 * changed since a proposal was read stays proposed, shows its current values and asks again.
 */
export const useAssistantInbox = () => {
  const { repository } = useAppContext();
  const [data, setData] = useState<AssistantData | null>(null);
  const [failed, setFailed] = useState(false);
  const [notices, setNotices] = useState<Record<string, AssistantNotice>>({});
  const busy = useRef(new Set<string>());
  const [, setBusyIds] = useState<string[]>([]);

  const reload = useCallback(async () => {
    try {
      const since = `${addDays(getTodayDate(), -COACH_LOOKBACK_DAYS)}T00:00:00.000Z`;
      const [actions, runs, clients, tasks, projects, contexts, proposals] = await Promise.all([
        repository.listAssistantActions({ limit: ACTION_LIMIT }),
        repository.listAssistantRuns({ limit: RUN_LIMIT }),
        repository.listAssistantClients(),
        repository.listTasks({ includeCompleted: true }),
        repository.listProjects(),
        repository.listContexts(),
        repository.listAiProposalsSince(since),
      ]);
      setData({
        actions,
        runs,
        clients,
        tasks: byId(tasks),
        projects: byId(projects),
        contexts: byId(contexts),
        coach: proposals.filter((proposal) => proposal.status === "pending"),
      });
      setFailed(false);
    } catch (error) {
      logDebug("error", "assistant.inbox", "Failed to load the assistant journal", error);
      setFailed(true);
    }
  }, [repository]);

  useEffect(() => {
    void reload();
    const stop = [
      subscribeAssistantChange(() => void reload()),
      subscribeGtdExternalChange(() => void reload()),
    ];
    return () => {
      for (const unsubscribe of stop) unsubscribe();
    };
  }, [reload]);

  const note = useCallback((id: string, notice: AssistantNotice | null) => {
    setNotices((current) => {
      const next = { ...current };
      if (notice) next[id] = notice;
      else delete next[id];
      return next;
    });
  }, []);

  /** One decision at a time per card: a second click is ignored until the first one settles. */
  const run = useCallback(
    async (id: string, work: () => Promise<boolean>) => {
      if (busy.current.has(id)) return;
      busy.current.add(id);
      setBusyIds([...busy.current]);
      try {
        if (await work()) {
          try {
            // A change dated today must be promoted now, as after a change of your own.
            await repository.reconcileDay(getTodayDate());
          } catch (error) {
            logDebug("warn", "assistant.inbox", "Reconciliation failed after a decision", error);
          }
          notifyGtdExternalChange();
        }
        notifyAssistantChange();
      } catch (error) {
        logDebug("error", "assistant.inbox", "Assistant decision failed", error);
        note(id, { kind: "error" });
      } finally {
        busy.current.delete(id);
        setBusyIds([...busy.current]);
      }
    },
    [note, repository],
  );

  const accept = useCallback(
    (action: AssistantAction, request?: AssistantRequest) =>
      run(action.id, async () => {
        // After a "changed since" notice the card shows current values: those are accepted.
        const taskId = "taskId" in action.request ? action.request.taskId : null;
        const shown =
          notices[action.id]?.kind === "stale" && taskId
            ? data?.tasks.get(taskId)?.updatedAt
            : undefined;
        const outcome = await repository.decideAssistantAction(action.id, "accept", {
          ...(request ? { request } : {}),
          ...(shown ? { expectedUpdatedAt: shown } : {}),
        });
        if (outcome.status === "stale") note(action.id, { kind: "stale" });
        else if (outcome.status === "expired") note(action.id, { kind: "expired" });
        else if (outcome.status === "invalid") {
          note(action.id, { kind: "refused", reason: outcome.reason });
        } else note(action.id, null);
        return outcome.status === "applied";
      }),
    [data, notices, note, repository, run],
  );

  const dismiss = useCallback(
    (action: AssistantAction, decisionReason?: AssistantDecisionReason) =>
      run(action.id, async () => {
        await repository.decideAssistantAction(action.id, "dismiss", { decisionReason });
        note(action.id, null);
        return false;
      }),
    [note, repository, run],
  );

  const undo = useCallback(
    (key: string, ids: string[]) =>
      run(key, async () => {
        const results = await repository.undoAssistantActions(ids);
        for (const result of results) {
          if (result.status === "conflict") {
            note(result.actionId, { kind: "conflict", conflicts: result.conflicts });
          } else if (result.status === "unavailable") {
            note(result.actionId, { kind: "unavailable" });
          } else note(result.actionId, null);
        }
        return results.some((result) => result.status === "undone");
      }),
    [note, repository, run],
  );

  const acceptCoach = useCallback(
    (proposal: AiProposal) =>
      run(proposal.id, async () => {
        const applied = await applyCoachProposal(repository, proposal, getTodayDate());
        if (!applied.proposal) note(proposal.id, { kind: "error" });
        return Boolean(applied.proposal);
      }),
    [note, repository, run],
  );

  const dismissCoach = useCallback(
    (proposal: AiProposal) =>
      run(proposal.id, async () => {
        await repository.decideAiProposal(proposal.id, "dismissed");
        return false;
      }),
    [repository, run],
  );

  const isBusy = useCallback((id: string) => busy.current.has(id), []);

  return {
    data,
    failed,
    notices,
    reload,
    accept,
    dismiss,
    undo,
    acceptCoach,
    dismissCoach,
    isBusy,
  };
};

export type AssistantInbox = ReturnType<typeof useAssistantInbox>;
