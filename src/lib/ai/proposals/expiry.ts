import type { AiMessage, AiProposal, AiProposalType } from "../../../domain/types";
import { addDays, addMonths, getWeekStartSunday, toLocalDateString } from "../../date";
import { decodeProposal, isMonthlySectionKey, isWeeklySectionKey } from "./payloads";

/**
 * How long a pending suggestion stays useful. A suggestion is shown up to and including its last
 * local day, then it becomes `expired` (never deleted). See specs/todo/assistant-driven.md, A1.
 */
export const PROPOSAL_EXPIRY = {
  /** `tomorrow_focus_draft` and `commitment`: days after the message's day. */
  nextDayDays: 1,
  gtdActionDays: 7,
  memoryDays: 14,
  reviewSectionAfterPeriodDays: 14,
  goalEvaluationAfterMonthDays: 14,
} as const;

export type ExpiryMessage = Pick<AiMessage, "surface" | "scopeKey" | "createdAt" | "status">;

export interface ProposalExpiryContext {
  /** Ids of the tasks referenced by `gtd_action` suggestions that are still active. */
  activeTaskIds: ReadonlySet<string>;
  closedWeeks: ReadonlySet<string>;
  closedMonths: ReadonlySet<string>;
}

export interface ProposalWithMessage {
  proposal: AiProposal;
  message: ExpiryMessage | null;
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_PATTERN = /^\d{4}-\d{2}$/;

/** Scope keys look like `2026-12-22`, `2026-12-22#close`, `2026-12` or `2026`. */
export const periodOfScopeKey = (scopeKey: string): string => scopeKey.split("#")[0] ?? "";

const createdDay = (proposal: AiProposal): string => toLocalDateString(proposal.createdAt);

const messageDay = (proposal: AiProposal, message: ExpiryMessage | null): string => {
  const period = message ? periodOfScopeKey(message.scopeKey) : "";
  return DATE_PATTERN.test(period) ? period : createdDay(proposal);
};

/**
 * A draft asked for late (a review done weeks after its period) must not vanish as soon as it is
 * generated: it stays until at least the day after it was created.
 */
const atLeastUntilTomorrowOfCreation = (proposal: AiProposal, lastDay: string): string => {
  const floor = addDays(createdDay(proposal), PROPOSAL_EXPIRY.nextDayDays);
  return floor > lastDay ? floor : lastDay;
};

const lastDayOfMonth = (monthKey: string): string => addDays(`${addMonths(monthKey, 1)}-01`, -1);

/**
 * The last local day on which the suggestion is still shown, or `null` when nothing but context
 * (a closed review) can end it.
 */
export const proposalLastDay = (
  proposal: AiProposal,
  message: ExpiryMessage | null,
): string | null => {
  switch (proposal.type) {
    case "intention_draft":
      return messageDay(proposal, message);
    case "tomorrow_focus_draft":
    case "commitment":
      return addDays(messageDay(proposal, message), PROPOSAL_EXPIRY.nextDayDays);
    case "gtd_action":
      return addDays(createdDay(proposal), PROPOSAL_EXPIRY.gtdActionDays);
    case "memory":
      return addDays(createdDay(proposal), PROPOSAL_EXPIRY.memoryDays);
    case "weekly_objective": {
      // The synthesis of week W proposes objectives for W+1. Without its message, the creation
      // week is used, which can only be later than W, never earlier.
      const period = message ? periodOfScopeKey(message.scopeKey) : "";
      const reviewedWeek = DATE_PATTERN.test(period)
        ? period
        : getWeekStartSunday(createdDay(proposal));
      return atLeastUntilTomorrowOfCreation(proposal, addDays(reviewedWeek, 13));
    }
    case "review_section_draft": {
      if (!message) return null;
      const period = periodOfScopeKey(message.scopeKey);
      if (message.surface === "weekly_synthesis" && DATE_PATTERN.test(period)) {
        return atLeastUntilTomorrowOfCreation(
          proposal,
          addDays(period, 6 + PROPOSAL_EXPIRY.reviewSectionAfterPeriodDays),
        );
      }
      if (message.surface === "monthly_synthesis" && MONTH_PATTERN.test(period)) {
        return atLeastUntilTomorrowOfCreation(
          proposal,
          addDays(lastDayOfMonth(period), PROPOSAL_EXPIRY.reviewSectionAfterPeriodDays),
        );
      }
      return null;
    }
    case "goal_evaluation": {
      const decoded = decodeProposal(proposal);
      if (decoded.type !== "goal_evaluation" || !MONTH_PATTERN.test(decoded.payload.monthKey)) {
        return addDays(createdDay(proposal), PROPOSAL_EXPIRY.goalEvaluationAfterMonthDays);
      }
      return atLeastUntilTomorrowOfCreation(
        proposal,
        addDays(
          lastDayOfMonth(decoded.payload.monthKey),
          PROPOSAL_EXPIRY.goalEvaluationAfterMonthDays,
        ),
      );
    }
  }
};

export interface ProposalExpiryResult {
  lastDay: string | null;
  expired: boolean;
}

/** Pure date rule of one suggestion on local day `today`. */
export const proposalExpiry = (
  proposal: AiProposal,
  message: ExpiryMessage | null,
  today: string,
): ProposalExpiryResult => {
  const lastDay = proposalLastDay(proposal, message);
  return { lastDay, expired: lastDay !== null && today > lastDay };
};

const gtdTaskId = (proposal: AiProposal): string | null => {
  const decoded = decodeProposal(proposal);
  return decoded.type === "gtd_action" ? decoded.payload.taskId : null;
};

/** Ids of the tasks the pending `gtd_action` suggestions point at. */
export const referencedTaskIds = (rows: readonly ProposalWithMessage[]): string[] => [
  ...new Set(
    rows
      .filter((row) => row.proposal.status === "pending" && row.proposal.type === "gtd_action")
      .map((row) => gtdTaskId(row.proposal))
      .filter((id): id is string => Boolean(id)),
  ),
];

const isEndedByContext = (row: ProposalWithMessage, context: ProposalExpiryContext): boolean => {
  const { proposal, message } = row;
  if (proposal.type === "gtd_action") {
    const taskId = gtdTaskId(proposal);
    return taskId !== null && !context.activeTaskIds.has(taskId);
  }
  if (proposal.type !== "review_section_draft" || !message) return false;
  const decoded = decodeProposal(proposal);
  if (decoded.type !== "review_section_draft") return false;
  const period = periodOfScopeKey(message.scopeKey);
  const { sectionKey } = decoded.payload;
  if (message.surface === "weekly_synthesis" && isWeeklySectionKey(sectionKey)) {
    return context.closedWeeks.has(period);
  }
  if (message.surface === "monthly_synthesis" && isMonthlySectionKey(sectionKey)) {
    return context.closedMonths.has(period);
  }
  return false;
};

/** Memories accumulate; every other type is a draft that a newer message supersedes. */
const isReplaceable = (type: AiProposalType): boolean => type !== "memory";

const replacementKey = (row: ProposalWithMessage): string | null =>
  row.message && isReplaceable(row.proposal.type)
    ? `${row.message.surface}|${periodOfScopeKey(row.message.scopeKey)}|${row.proposal.type}`
    : null;

/**
 * Only a real success supersedes: a provider failure persists a `fallback` message with local
 * drafts, and the loaders keep showing the last `ok` one.
 */
const isSuccessful = (message: ExpiryMessage): boolean => message.status === "ok";

/**
 * Ids of the pending suggestions to expire. `rows` must hold every suggestion of the surfaces that
 * have a pending one (decided rows count too: a newer message whose draft was already accepted
 * still supersedes the older drafts).
 */
export const selectExpiredProposalIds = (
  rows: readonly ProposalWithMessage[],
  today: string,
  context: ProposalExpiryContext,
): string[] => {
  const newest = new Map<string, { createdAt: string; messageId: string }>();
  for (const row of rows) {
    const key = replacementKey(row);
    if (!key || !row.message || !isSuccessful(row.message)) continue;
    const candidate = { createdAt: row.message.createdAt, messageId: row.proposal.messageId };
    const current = newest.get(key);
    if (
      !current ||
      candidate.createdAt > current.createdAt ||
      (candidate.createdAt === current.createdAt && candidate.messageId > current.messageId)
    ) {
      newest.set(key, candidate);
    }
  }

  return rows
    .filter((row) => {
      if (row.proposal.status !== "pending") return false;
      if (proposalExpiry(row.proposal, row.message, today).expired) return true;
      if (isEndedByContext(row, context)) return true;
      const key = replacementKey(row);
      const latest = key ? newest.get(key) : undefined;
      if (!latest || !row.message || latest.messageId === row.proposal.messageId) return false;
      return latest.createdAt >= row.message.createdAt;
    })
    .map((row) => row.proposal.id);
};
