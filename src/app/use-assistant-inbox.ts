import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AssistantAction,
  AssistantAnswer,
  AssistantClient,
  AssistantDecisionReason,
  AssistantRequest,
  AssistantRun,
  AssistantUndoConflict,
} from "../domain/assistant/types";
import type {
  AiMessage,
  AiProposal,
  AnnualGoal,
  Project,
  Task,
  TaskContext,
} from "../domain/types";
import type { FinanceTransaction } from "../domain/finance";
import { prioritiesFor } from "../domain/priorities";
import { isFinanceRequest } from "../domain/assistant/finance-requests";
import { applyCoachProposal } from "../lib/ai/proposals/apply-proposal";
import { addDays, formatDateMedium, getTodayDate } from "../lib/date";
import { logDebug } from "../lib/debug";
import { formatMoney } from "../lib/finance/money";
import type { AppRepository } from "../lib/storage/repository";
import { useAppContext } from "./app-context";
import { notifyAssistantChange, subscribeAssistantChange } from "./assistant-change";
import { notifyGtdExternalChange, subscribeGtdExternalChange } from "./gtd-external-change";
import { useLatestRequest } from "./use-latest-request";

/** Coach suggestions older than this are expired anyway. */
const COACH_LOOKBACK_DAYS = 8;

export type AssistantNotice =
  /** `seen` is the version the card now shows: confirming accepts that one. */
  | { kind: "stale"; seen: string }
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
  /** The message each coach suggestion came with: its surface and the date it was made for. */
  messages: Map<string, AiMessage>;
  /** What a draft would replace, by coach proposal id or journal action id. */
  replacedNotes: Map<string, string>;
  goals: Map<string, AnnualGoal>;
  /** What budget changes name. Empty when the journal holds none. */
  finance: {
    currency: string;
    categories: Map<string, string>;
    transactions: Map<string, FinanceTransaction>;
  };
}

const NOTE_DRAFTS: Partial<Record<AiProposal["type"], "morningIntention" | "tomorrowFocus">> = {
  intention_draft: "morningIntention",
  tomorrow_focus_draft: "tomorrowFocus",
};

/** The date a coach suggestion was made for: its message is keyed by it. */
export const coachProposalDate = (message: AiMessage | undefined): string =>
  /^\d{4}-\d{2}-\d{2}/.exec(message?.scopeKey ?? "")?.[0] ?? getTodayDate();

/** What the screen already holds where a waiting draft or choice of priorities would go. */
const currentValue = async (
  repository: AppRepository,
  request: AssistantRequest,
): Promise<string | string[] | { date: string; taskIds: string[] }> => {
  if (request.type === "set_priorities") {
    const settings = await repository.getSettings();
    if (request.date <= getTodayDate()) return prioritiesFor(settings, request.date);
    // The one slot for days to come: another day's picks would be replaced, so they are dated.
    const { date, taskIds } = settings.upcomingPriorities;
    if (date <= getTodayDate()) return [];
    return date === request.date ? taskIds : { date, taskIds };
  }
  if (request.type === "evaluate_goal") {
    const goals = await repository.listAnnualGoals();
    const held = goals.find((goal) => goal.id === request.goalId)?.evaluations[request.monthKey];
    if (!held) return "";
    return [
      request.score !== undefined && held.score !== null ? String(held.score) : "",
      request.notes !== undefined ? held.notes : "",
      request.blockers !== undefined ? held.blockers : "",
    ]
      .filter((part) => part.trim())
      .join(" · ");
  }
  if (request.type === "categorize_transaction") {
    const txn = await repository.getFinanceTransaction(request.transactionId);
    const categories = await repository.listFinanceCategories(true);
    return categories.find((category) => category.id === txn?.categoryId)?.name ?? "";
  }
  if (request.type === "assign_budget") {
    const { financeBaseCurrency } = await repository.getSettings();
    const state = await repository.computeFinanceBudgetState(request.monthKey, financeBaseCurrency);
    const envelope = state.categories.find((item) => item.categoryId === request.categoryId);
    return envelope
      ? formatMoney({ amountMinor: envelope.assignedMinor, currency: financeBaseCurrency })
      : "";
  }
  if (request.type !== "draft_note") return "";
  const { target } = request;
  if (target.review === "daily") {
    return (await repository.getDailyEntry(target.date))?.[target.field] ?? "";
  }
  const review =
    target.review === "weekly"
      ? await repository.getWeeklyReview(target.weekStart)
      : await repository.getMonthlyReview(target.monthKey);
  return (review?.notes as Record<string, string> | undefined)?.[target.section] ?? "";
};

/** Reads only what the budget changes of the journal name. */
const loadFinance = async (
  repository: AppRepository,
  actions: AssistantAction[],
): Promise<AssistantData["finance"]> => {
  const requests = actions.flatMap(({ request }) => (isFinanceRequest(request) ? [request] : []));
  if (requests.length === 0) {
    return { currency: "CAD", categories: new Map(), transactions: new Map() };
  }
  const ids = new Set(
    requests.flatMap((request) =>
      request.type === "link_transfer"
        ? [request.transactionId, request.otherTransactionId]
        : "transactionId" in request
          ? [request.transactionId]
          : [],
    ),
  );
  const [settings, categories, transactions] = await Promise.all([
    repository.getSettings(),
    repository.listFinanceCategories(true),
    Promise.all([...ids].map((id) => repository.getFinanceTransaction(id))),
  ]);
  return {
    currency: settings.financeBaseCurrency,
    categories: new Map(categories.map((category) => [category.id, category.name])),
    transactions: new Map(transactions.flatMap((txn) => (txn ? [[txn.id, txn]] : []))),
  };
};

const byId = <T extends { id: string }>(rows: T[]) => new Map(rows.map((row) => [row.id, row]));

/**
 * Everything the assistant screens show and do. Decisions go through the repository; a task that
 * changed since a proposal was read stays proposed, shows its current values and asks again.
 */
export const useAssistantInbox = () => {
  const { repository, calendarDay, pulseRevision } = useAppContext();
  const [data, setData] = useState<AssistantData | null>(null);
  const [failed, setFailed] = useState(false);
  const [expired, setExpired] = useState(false);
  const [notices, setNotices] = useState<Record<string, AssistantNotice>>({});
  const busy = useRef(new Set<string>());
  const [, setBusyIds] = useState<string[]>([]);
  const { run: runLatest } = useLatestRequest();

  const reload = useCallback(
    () =>
      runLatest(async ({ isLatest }) => {
        try {
          const since = `${addDays(getTodayDate(), -COACH_LOOKBACK_DAYS)}T00:00:00.000Z`;
          // The journal keeps a bounded history, so it is read whole: nothing that waits or can
          // still be undone is cut off.
          const [actions, runs, clients, tasks, projects, contexts, proposals, messages, goals] =
            await Promise.all([
              repository.listAssistantActions(),
              repository.listAssistantRuns(),
              repository.listAssistantClients(),
              repository.listTasks({ includeCompleted: true }),
              repository.listProjects(),
              repository.listContexts(),
              repository.listAiProposalsSince(since),
              repository.listAiMessagesSince(since),
              repository.listAnnualGoals(),
            ]);
          const coach = proposals.filter((proposal) => proposal.status === "pending");
          const messagesById = byId(messages);
          const replacedNotes = new Map<string, string>();
          for (const proposal of coach) {
            const field = NOTE_DRAFTS[proposal.type];
            if (!field) continue;
            const date = coachProposalDate(messagesById.get(proposal.messageId));
            const note = (await repository.getDailyEntry(date))?.[field];
            if (note?.trim()) replacedNotes.set(proposal.id, note);
          }
          const taskTitle = new Map(tasks.map((task) => [task.id, task.title]));
          for (const action of actions.filter((item) => item.status === "proposed")) {
            const current = await currentValue(repository, action.request);
            const titles = (ids: string[]) => ids.map((id) => taskTitle.get(id) ?? id).join(", ");
            const text = Array.isArray(current)
              ? titles(current)
              : typeof current === "string"
                ? current.trim()
                : `${formatDateMedium(current.date)} : ${titles(current.taskIds)}`;
            if (text) replacedNotes.set(action.id, text);
          }
          const finance = await loadFinance(repository, actions);
          if (!isLatest()) return;
          setData({
            actions,
            runs,
            clients,
            tasks: byId(tasks),
            projects: byId(projects),
            contexts: byId(contexts),
            coach,
            messages: messagesById,
            replacedNotes,
            goals: byId(goals),
            finance,
          });
          setFailed(false);
        } catch (error) {
          logDebug("error", "assistant.inbox", "Failed to load the assistant journal", error);
          if (isLatest()) setFailed(true);
        }
      }),
    [repository, runLatest],
  );

  useEffect(() => {
    void reload();
    const stop = [
      subscribeAssistantChange(() => void reload()),
      subscribeGtdExternalChange(() => void reload()),
    ];
    return () => {
      for (const unsubscribe of stop) unsubscribe();
    };
  }, [reload, calendarDay, pulseRevision]);

  const note = useCallback((id: string, notice: AssistantNotice | null) => {
    setNotices((current) => {
      const next = { ...current };
      if (notice) next[id] = notice;
      else delete next[id];
      return next;
    });
  }, []);

  /** One decision at a time per card: a second click is ignored until the screen caught up. */
  const run = useCallback(
    async (id: string, work: () => Promise<boolean>) => {
      if (busy.current.has(id)) return false;
      busy.current.add(id);
      setBusyIds([...busy.current]);
      try {
        const wrote = await work();
        if (wrote) {
          try {
            // A change dated today must be promoted now, as after a change of your own.
            await repository.reconcileDay(getTodayDate());
          } catch (error) {
            logDebug("warn", "assistant.inbox", "Reconciliation failed after a decision", error);
          }
          notifyGtdExternalChange();
        }
        notifyAssistantChange();
        await reload();
        return wrote;
      } catch (error) {
        logDebug("error", "assistant.inbox", "Assistant decision failed", error);
        note(id, { kind: "error" });
        return false;
      } finally {
        busy.current.delete(id);
        setBusyIds([...busy.current]);
      }
    },
    [note, reload, repository],
  );

  /** Resolves to whether it was applied. `seen` confirms a version that changed since proposed. */
  const accept = useCallback(
    (action: AssistantAction, options: { request?: AssistantRequest; seen?: string } = {}) =>
      run(action.id, async () => {
        setExpired(false);
        const outcome = await repository.decideAssistantAction(action.id, "accept", {
          ...(options.request ? { request: options.request } : {}),
          ...(options.seen ? { expectedUpdatedAt: options.seen } : {}),
        });
        if (outcome.status === "stale") {
          note(action.id, { kind: "stale", seen: outcome.current.updatedAt });
        } else if (outcome.status === "invalid") {
          note(action.id, { kind: "refused", reason: outcome.reason });
        } else note(action.id, null);
        // Its card goes away: said on the screen instead.
        if (outcome.status === "expired") setExpired(true);
        return outcome.status === "applied";
      }),
    [note, repository, run],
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

  const answer = useCallback(
    (action: AssistantAction, value: AssistantAnswer) =>
      run(action.id, async () => {
        const outcome = await repository.answerAssistantQuestion(action.id, value);
        if (outcome.status === "invalid") {
          note(action.id, { kind: "refused", reason: outcome.reason });
        } else note(action.id, null);
        return outcome.status === "applied";
      }),
    [note, repository, run],
  );

  const acceptCoach = useCallback(
    (proposal: AiProposal) =>
      run(proposal.id, async () => {
        const date = coachProposalDate(data?.messages.get(proposal.messageId));
        const applied = await applyCoachProposal(repository, proposal, date);
        if (!applied.proposal) note(proposal.id, { kind: "error" });
        return Boolean(applied.proposal);
      }),
    [data, note, repository, run],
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
    expired,
    notices,
    reload,
    accept,
    answer,
    dismiss,
    undo,
    acceptCoach,
    dismissCoach,
    isBusy,
  };
};

export type AssistantInbox = ReturnType<typeof useAssistantInbox>;
