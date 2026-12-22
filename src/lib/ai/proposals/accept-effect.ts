import { decodeProposal } from "./payloads";
import type {
  DailyEntryPatch,
  MonthlyReviewPatch,
  WeeklyReviewPatch,
} from "../../../domain/field-patch";
import type {
  AiMemory,
  AnnualGoalEvaluation,
  AiProposal,
  Task,
  WeeklyObjective,
} from "../../../domain/types";
import { applyScheduleChange } from "../../gtd/schedule";
import { cloneTask } from "../../gtd/shared";

export type GtdProposalAction = "schedule" | "defer" | "delegate" | "drop";

export type AcceptEffect =
  | { kind: "memory"; memory: AiMemory }
  | { kind: "weeklyObjective"; objective: WeeklyObjective }
  // Review and day effects patch only the accepted field (`domain/field-patch.ts`).
  | { kind: "weeklyReview"; weekStartDate: string; patch: WeeklyReviewPatch }
  | { kind: "monthlyReview"; monthKey: string; patch: MonthlyReviewPatch }
  | { kind: "dailyEntry"; date: string; patch: DailyEntryPatch }
  | {
      kind: "goalEvaluation";
      goalId: string;
      monthKey: string;
      evaluation: Partial<AnnualGoalEvaluation>;
    }
  | { kind: "gtdTask"; taskId: string; action: GtdProposalAction; scheduledDate: string };

export interface AiProposalAcceptResult {
  proposal: AiProposal;
  appliedEntityId: string | null;
  /** True only when this call applied an effect and committed the decision. */
  effectApplied: boolean;
}

/** Keep the operation, rather than a stale task snapshot, for the atomic writer. */
export const gtdAcceptEffectFromProposal = (
  proposal: AiProposal,
  scheduledDate: string,
): AcceptEffect | null => {
  const decoded = decodeProposal(proposal);
  if (decoded.type !== "gtd_action") return null;
  return {
    kind: "gtdTask",
    taskId: decoded.payload.taskId,
    action: decoded.payload.action,
    scheduledDate,
  };
};

/** Deterministic GTD mutation, evaluated against the task inside the writer slot. */
export const taskForAcceptEffect = (
  task: Task,
  effect: Extract<AcceptEffect, { kind: "gtdTask" }>,
): Task | null => {
  if (task.status !== "active") return null;
  const next = cloneTask(task);
  switch (effect.action) {
    case "schedule":
      return applyScheduleChange(next, effect.scheduledDate);
    case "defer":
      return { ...next, bucket: "someday_maybe" };
    case "delegate":
      return { ...next, bucket: "waiting_for" };
    case "drop":
      return { ...next, status: "cancelled", completedAt: null };
  }
};
