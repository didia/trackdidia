/** Which waiting proposals belong to a step of a review. Pure. */
import { addDays } from "../../lib/date";
import { isFinanceRequest } from "./finance-requests";
import type { MonthlyReviewSectionKey, WeeklyRitualSectionKey } from "../types";
import type { AssistantAction, AssistantRun } from "./types";

/**
 * A weekly step holds the drafts of its section. The Sunday step also holds what prepares the week
 * to come: its kickoff, which sits on the following week's row, the proposed objectives, and
 * whatever else the weekly run left waiting.
 */
export const weeklyStepProposals = (
  actions: readonly AssistantAction[],
  runs: readonly AssistantRun[],
  weekStart: string,
  section: WeeklyRitualSectionKey,
): AssistantAction[] => {
  const next = addDays(weekStart, 7);
  const weeklyRuns = new Set(
    runs.filter((run) => run.kind === "weekly" && run.scopeKey === weekStart).map((run) => run.id),
  );
  return actions.filter((action) => {
    if (action.status !== "proposed") return false;
    const { request } = action;
    if (request.type === "draft_note") {
      const { target } = request;
      if (target.review !== "weekly" || target.section !== section) return false;
      return (
        target.weekStart === weekStart || (section === "dimanche" && target.weekStart === next)
      );
    }
    // Budget changes of the weekly run wait in the budget step.
    if (isFinanceRequest(request)) return section === "budget" && weeklyRuns.has(action.runId);
    if (section !== "dimanche") return false;
    if (request.type === "add_weekly_objective") {
      return request.weekStart === weekStart || request.weekStart === next;
    }
    return weeklyRuns.has(action.runId);
  });
};

export const monthlyStepProposals = (
  actions: readonly AssistantAction[],
  runs: readonly AssistantRun[],
  monthKey: string,
  section: MonthlyReviewSectionKey,
): AssistantAction[] => {
  const monthlyRuns = new Set(
    runs.filter((run) => run.kind === "monthly" && run.scopeKey === monthKey).map((run) => run.id),
  );
  return actions.filter((action) => {
    if (action.status !== "proposed") return false;
    const { request } = action;
    if (isFinanceRequest(request)) {
      return section === "finances" && monthlyRuns.has(action.runId);
    }
    return (
      request.type === "draft_note" &&
      request.target.review === "monthly" &&
      request.target.monthKey === monthKey &&
      request.target.section === section
    );
  });
};
