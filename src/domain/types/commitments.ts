import type { PrincipleKey } from "./daily";
import type { AnnualGoalDimension } from "./goals";

/** What is kept beside one principle answer of one day. */
export interface PrincipleDetail {
  /** The principle did not apply that day: it leaves every denominator. */
  notApplicable?: boolean;
  /** Why it did not apply. */
  reason?: string;
  /** After a miss only, and only what you picked: what got in the way. */
  friction?: string[];
  /** After a miss: when you chose to start again. */
  resume?: string;
}

/**
 * A daily commitment: one or more principles read together. Nothing is stored for it: its state
 * comes from the answers of `keys`, so there is one place to answer.
 */
export interface Commitment {
  id: string;
  label: string;
  dimension: AnnualGoalDimension;
  /** What counts as done. */
  what: string;
  /** When it happens, in words; also the next opportunity after a miss. */
  when: string;
  /** Local `HH:mm` from which an unanswered commitment counts as a gap; empty for the day's end. */
  dueTime: string;
  keys: PrincipleKey[];
  /** `all`: every applicable principle must be kept. `any`: one is enough. */
  rule: "all" | "any";
  /** Principles that a "done" answers too, when they have no answer yet. */
  implies: PrincipleKey[];
}

/** How many days a week a principle aims at, by month (January first). */
export interface WeeklyAim {
  key: PrincipleKey;
  months: number[];
}

export interface BudgetLine {
  id: string;
  label: string;
  hours: number;
  /** `work` lines get a weekly card (result, hours, blocker); `life` lines only use up hours. */
  kind: "work" | "life";
  /** What shows the week delivered. */
  evidence: string;
  /** False while the hours are only a proposal. */
  confirmed: boolean;
  /** The GTD context whose confirmed time counts as measured hours. */
  contextId: string | null;
}

/** The plan of a year: what was promised, in your words. Personal content lives here, not in code. */
export interface YearPlan {
  mission: string;
  rules: string[];
  reviewQuestions: string[];
  frictionTags: string[];
  commitments: Commitment[];
  /** Adherence aimed at, in percent, by month (January first). */
  adherenceTargets: number[];
  aims: WeeklyAim[];
  budget: BudgetLine[];
  /** Under this many free hours, the week is shown as overloaded. */
  minFreeHours: number;
  /** When this year was last written: laptops merge the years one by one. */
  updatedAt?: string;
}

/** One responsibility in one Sunday-to-Saturday week. */
export interface WeeklyCommitment {
  weekStartDate: string;
  lineId: string;
  /** Null follows the year's plan. */
  plannedHours: number | null;
  actualHours: number | null;
  promisedResult: string;
  done: boolean | null;
  blocker: string;
  nextAction: string;
  updatedAt: string;
}

/** The fields of a week row you write; only those given change. */
export type WeeklyCommitmentPatch = Partial<
  Omit<WeeklyCommitment, "weekStartDate" | "lineId" | "updatedAt">
>;

/** One AI-assisted task, in aggregate figures only. */
export interface AiTrial {
  id: string;
  weekStartDate: string;
  /** A generic category ("tests"), never client or employer detail. */
  category: string;
  estimatedMinutes: number | null;
  /** Setup, review and rework included. */
  handsOnMinutes: number | null;
  interruptions: number | null;
  elapsedMinutes: number | null;
  passedReview: boolean | null;
  createdAt: string;
  updatedAt: string;
}
