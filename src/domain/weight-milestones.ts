/**
 * A weight objective cut into equal milestones, each with a reward. Pure.
 *
 * A milestone is reached when the smoothed trend gets down to it, not when one weigh-in does. A
 * reward is unlocked once: the record of it stays, whatever the weight does afterwards.
 */
import { isValidLocalDate } from "../lib/date";
import type { WeightTrendPoint } from "./weight-trend";

export const DEFAULT_MILESTONE_COUNT = 20;
export const MAX_MILESTONE_COUNT = 100;
/** Milestones closer than this could not be told apart on a scale. */
export const MIN_MILESTONE_STEP_KG = 0.1;
export const MAX_WEIGHT_KG = 500;
/**
 * The trend of the newest days rests on estimated later days (see `buildWeightTrend`), so a few light
 * mornings could unlock a reward. A day counts once the weigh-ins go this many days past it, each side.
 */
export const MILESTONE_CONFIRM_DAYS = 3;

/** One reward won. It keeps its own text, so editing the list never rewrites the past. */
export interface UnlockedReward {
  weightKg: number;
  /** Local day whose trend reached the milestone. */
  reachedOn: string;
  reward: string;
  /** Local day it was enjoyed; `null` while it waits. */
  claimedOn: string | null;
}

export interface WeightMilestonePlan {
  startKg: number;
  targetKg: number;
  count: number;
  /** Local day the objective was set: earlier days unlock nothing. */
  startedOn: string;
  /** In milestone order; a shorter list starts over. Never empty. */
  rewards: string[];
  unlocked: UnlockedReward[];
}

export type WeightMilestoneDraft = Pick<
  WeightMilestonePlan,
  "startKg" | "targetKg" | "count" | "rewards"
>;

export type WeightMilestoneError = "weights" | "precision" | "order" | "count" | "step" | "rewards";

const hundredths = (value: number): number => Math.round(value * 100);

const isWeight = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 && value <= MAX_WEIGHT_KG;

export const validateWeightMilestones = ({
  startKg,
  targetKg,
  count,
  rewards,
}: WeightMilestoneDraft): WeightMilestoneError | null => {
  if (!isWeight(startKg) || !isWeight(targetKg)) return "weights";
  // Milestones are worked out in hundredths; a finer weight would be rounded without saying so.
  if ([startKg, targetKg].some((value) => hundredths(value) / 100 !== value)) return "precision";
  if (targetKg >= startKg) return "order";
  if (!Number.isInteger(count) || count < 1 || count > MAX_MILESTONE_COUNT) return "count";
  // The margin absorbs binary rounding: 80 to 78 in 20 is a step of exactly 0.1.
  if ((startKg - targetKg) / count < MIN_MILESTONE_STEP_KG - 1e-9) return "step";
  return rewards.length === 0 ? "rewards" : null;
};

/** One reward per line, blank lines ignored. */
export const parseRewards = (text: string): string[] =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

/** The trend as it is displayed, so "75,0 kg" on screen always means that 75 kg is reached. */
const toTenth = (value: number): number => Math.round(value * 10) / 10;

/** The highest displayed trend that reaches a milestone, in tenths: 78.9 for both 78.99 and 78.91. */
const qualifyingTenths = (weightKg: number): number => Math.floor(hundredths(weightKg) / 10);

export interface WeightMilestone {
  /** 1 for the first below the starting weight, `count` for the target. */
  number: number;
  weightKg: number;
  reward: string;
  reached: boolean;
}

/**
 * Every milestone, from the starting weight down to the target. Those at or above the lowest one
 * already won, or reached by the same displayed trend, count as reached: changing the objective never
 * gives the same kilos a second reward. Steps of 0.1 kg or more keep those of one objective apart.
 */
export const listWeightMilestones = (plan: WeightMilestonePlan): WeightMilestone[] => {
  const lowestWon = Math.min(...plan.unlocked.map(({ weightKg }) => qualifyingTenths(weightKg)));
  // Whole hundredths up to the one division: the same weight comes out identical from two objectives.
  const start = hundredths(plan.startKg);
  const distance = start - hundredths(plan.targetKg);
  return Array.from({ length: plan.count }, (_, index) => {
    const weightKg = Math.round((start * plan.count - distance * (index + 1)) / plan.count) / 100;
    const won = plan.unlocked.find((entry) => entry.weightKg === weightKg);
    return {
      number: index + 1,
      weightKg,
      reward: won?.reward ?? plan.rewards[index % plan.rewards.length],
      reached: qualifyingTenths(weightKg) >= lowestWon,
    };
  });
};

/** What is left before the milestone, from the trend as displayed; 0 once it is there or under it. */
export const remainingToMilestone = (trendKg: number, weightKg: number): number =>
  Math.max(0, hundredths(toTenth(trendKg)) - hundredths(weightKg)) / 100;

/** Adds the rewards the trend has newly won. Returns `plan` itself when there is none. */
export const unlockWeightRewards = (
  plan: WeightMilestonePlan,
  trend: readonly WeightTrendPoint[],
): WeightMilestonePlan => {
  const counted = trend.filter(
    (point) => point.date >= plan.startedOn && point.reachDays >= MILESTONE_CONFIRM_DAYS,
  );
  const won = listWeightMilestones(plan).flatMap(({ weightKg, reward, reached }) => {
    if (reached) return [];
    const day = counted.find((point) => remainingToMilestone(point.trendKg, weightKg) === 0);
    return day ? [{ weightKg, reachedOn: day.date, reward, claimedOn: null }] : [];
  });
  return won.length === 0 ? plan : { ...plan, unlocked: [...plan.unlocked, ...won] };
};

/** Sets or edits the objective. What was won, and the day it started, are kept. */
export const saveWeightMilestones = (
  current: WeightMilestonePlan | null,
  draft: WeightMilestoneDraft,
  today: string,
): WeightMilestonePlan => ({
  ...draft,
  startedOn: current?.startedOn ?? today,
  unlocked: current?.unlocked ?? [],
});

export const claimWeightReward = (
  plan: WeightMilestonePlan,
  weightKg: number,
  today: string,
): WeightMilestonePlan => ({
  ...plan,
  unlocked: plan.unlocked.map((entry) =>
    entry.weightKg === weightKg && entry.claimedOn === null
      ? { ...entry, claimedOn: today }
      : entry,
  ),
});

const isDay = (value: unknown): value is string =>
  typeof value === "string" && isValidLocalDate(value);

/** A stored plan that cannot be used is no plan; an unusable reward record is dropped alone. */
export const normalizeWeightMilestones = (value: unknown): WeightMilestonePlan | null => {
  if (!value || typeof value !== "object") return null;
  const stored = value as Partial<WeightMilestonePlan>;
  const plan = {
    startKg: stored.startKg as number,
    targetKg: stored.targetKg as number,
    count: stored.count as number,
    rewards: Array.isArray(stored.rewards)
      ? stored.rewards.filter((entry): entry is string => typeof entry === "string" && entry !== "")
      : [],
  };
  if (!isDay(stored.startedOn) || validateWeightMilestones(plan)) return null;
  const seen = new Set<number>();
  const unlocked = (Array.isArray(stored.unlocked) ? stored.unlocked : []).flatMap((entry) => {
    if (!entry || !isWeight(entry.weightKg) || !isDay(entry.reachedOn)) return [];
    if (typeof entry.reward !== "string" || seen.has(entry.weightKg)) return [];
    seen.add(entry.weightKg);
    return [
      {
        weightKg: entry.weightKg,
        reachedOn: entry.reachedOn,
        reward: entry.reward,
        claimedOn: isDay(entry.claimedOn) ? entry.claimedOn : null,
      },
    ];
  });
  return { ...plan, startedOn: stored.startedOn, unlocked };
};
