import { useEffect } from "react";
import type { SettingsUpdater } from "../domain/settings";
import { unlockWeightRewards, type WeightMilestonePlan } from "../domain/weight-milestones";
import { formatUnknownError, logDebug } from "../lib/debug";
import { loadWeightTrend } from "../lib/storage/health-days";
import type { AppRepository } from "../lib/storage/repository";

/**
 * Writes down the rewards the weight trend has won: after startup, on a new day, when weigh-ins
 * arrive and when the objective changes. Done here and not on the weight page, because the trend of
 * the last 30 days still moves: a milestone reached while that page is closed must count too.
 */
export const useWeightRewards = (
  repository: AppRepository | null,
  plan: WeightMilestonePlan | null,
  options: {
    allowStart: boolean;
    calendarDay: string;
    healthRevision: number;
    updateSettings: (updater: SettingsUpdater) => Promise<unknown>;
  },
): void => {
  const { allowStart, calendarDay, healthRevision, updateSettings } = options;
  // Every settings write rebuilds the plan object: compared by content, so that saving something
  // else does not read the whole weight history again.
  const planKey = JSON.stringify(plan);

  useEffect(() => {
    if (!repository || !allowStart || !plan) return;
    let current = true;
    void (async () => {
      const trend = await loadWeightTrend(repository, calendarDay);
      if (!current || unlockWeightRewards(plan, trend) === plan) return;
      // Worked out again on the stored plan, so that a reward is never written twice.
      await updateSettings((stored) =>
        stored.weightMilestones
          ? { ...stored, weightMilestones: unlockWeightRewards(stored.weightMilestones, trend) }
          : stored,
      );
    })().catch((error) => {
      logDebug("warn", "health.weight", "Weight rewards not saved", formatUnknownError(error));
    });
    return () => {
      current = false;
    };
  }, [repository, allowStart, planKey, calendarDay, healthRevision, updateSettings]);
};
