/** "What did this signal belong to last time", learnt from confirmed entries. */
import { historyKeys, type RowSignals } from "./signals";
import { groupKey } from "./targets";
import type { AllocationConfidence, AllocationTarget, TimeEntry } from "./types";

interface Vote {
  target: AllocationTarget | null;
  seconds: number;
}

export type HistoryIndex = Map<string, Map<string, Vote>>;

export const buildHistoryIndex = (
  entries: readonly TimeEntry[],
  excludeDate: string,
  isKnownTarget: (target: AllocationTarget) => boolean,
): HistoryIndex => {
  const index: HistoryIndex = new Map();
  for (const entry of entries) {
    if (entry.date === excludeDate) continue;
    const target: AllocationTarget | null =
      entry.kind === "ignored"
        ? null
        : { projectId: entry.projectId, taskId: entry.projectId ? null : entry.taskId };
    if (target && !isKnownTarget(target)) continue;
    const group = groupKey(target);
    for (const [key, seconds] of Object.entries(entry.signals)) {
      if (!(seconds > 0)) continue;
      const votes = index.get(key) ?? new Map<string, Vote>();
      const vote = votes.get(group) ?? { target, seconds: 0 };
      vote.seconds += seconds;
      votes.set(group, vote);
      index.set(key, votes);
    }
  }
  return index;
};

export interface HistoryHit {
  key: string;
  group: string;
  target: AllocationTarget | null;
  /** Fraction of the key's confirmed time that went to this target. */
  share: number;
  confidence: AllocationConfidence;
}

/** Below this share the key is shared between too many projects to say anything. */
const MIN_SHARE = 0.5;

/** The most specific signal of the row that has history decides, even when it is inconclusive. */
export const lookupHistory = (index: HistoryIndex, signals: RowSignals): HistoryHit | null => {
  for (const key of historyKeys(signals)) {
    const votes = index.get(key);
    if (!votes) continue;
    const sorted = [...votes.entries()].sort(
      (a, b) => b[1].seconds - a[1].seconds || a[0].localeCompare(b[0]),
    );
    const total = sorted.reduce((sum, [, vote]) => sum + vote.seconds, 0);
    const [group, best] = sorted[0];
    const share = best.seconds / total;
    if (share < MIN_SHARE) return null;
    const confidence: AllocationConfidence =
      share >= 0.8 && best.seconds >= 900
        ? "high"
        : share >= 0.6 && best.seconds >= 300
          ? "medium"
          : "low";
    return { key, group, target: best.target, share, confidence };
  }
  return null;
};
