import { useEffect } from "react";
import type { AppSettings } from "../domain/types";
import { formatUnknownError, logDebug } from "../lib/debug";
import type { AppRepository } from "../lib/storage/repository";
import { purgeExpiredEvidence } from "../lib/time-allocation/service";

/**
 * Drops window titles older than the retention period: after startup, on a new day, and when the
 * retention or time zone changes. Never blocks anything and never fails loudly.
 */
export const useTimeEvidenceRetention = (
  repository: AppRepository | null,
  settings: AppSettings,
  { allowStart, calendarDay }: { allowStart: boolean; calendarDay: string },
): void => {
  const { timeAllocationEvidenceRetentionDays, timeAllocationTimeZone } = settings;

  useEffect(() => {
    if (!repository || !allowStart) return;
    void Promise.resolve()
      .then(() => purgeExpiredEvidence(repository, settings))
      .catch((error) => {
        logDebug("warn", "time-allocation", "Evidence purge failed", formatUnknownError(error));
      });
  }, [
    repository,
    allowStart,
    calendarDay,
    timeAllocationEvidenceRetentionDays,
    timeAllocationTimeZone,
  ]);
};
