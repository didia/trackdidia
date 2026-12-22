import { principleDefinitions } from "./definitions";
import type { DailyEntry, PrincipleKey } from "./types";

/** Days needed on each side before a difference is worth saying. */
export const MIN_DAYS_PER_SIDE = 10;
const MIN_GAP = 0.1;

export interface DailyTruth {
  key: PrincipleKey;
  label: string;
  /** Share of the other principles kept on days with, and without, this one. */
  withShare: number;
  withoutShare: number;
}

// The principle itself is left out, so a day does not score higher just for containing it.
const otherShare = (entry: DailyEntry, key: PrincipleKey): number | null => {
  const answered = principleDefinitions.filter(
    (other) => other.key !== key && entry.principleChecks[other.key] !== null,
  );
  if (answered.length === 0) {
    return null;
  }
  return (
    answered.filter((other) => entry.principleChecks[other.key] === true).length / answered.length
  );
};

const average = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

/**
 * Every principle whose days differ enough from the other days, largest gap first. This is an
 * observation about days that happened together, never a cause.
 */
export const findDailyTruths = (entries: readonly DailyEntry[]): DailyTruth[] =>
  principleDefinitions
    .flatMap(({ key, label }) => {
      const shares = (answer: boolean) =>
        entries
          .filter((entry) => entry.principleChecks[key] === answer)
          .map((entry) => otherShare(entry, key))
          .filter((share): share is number => share !== null);
      const kept = shares(true);
      const missed = shares(false);
      if (kept.length < MIN_DAYS_PER_SIDE || missed.length < MIN_DAYS_PER_SIDE) {
        return [];
      }
      const withShare = average(kept);
      const withoutShare = average(missed);
      return withShare - withoutShare >= MIN_GAP ? [{ key, label, withShare, withoutShare }] : [];
    })
    .sort((a, b) => b.withShare - b.withoutShare - (a.withShare - a.withoutShare));
