import type { HealthConnection } from "../../domain/health";
import { addDays, toLocalDateString } from "../date";
import {
  HEALTH_BACKFILL_DAYS,
  HEALTH_MIN_AUTO_SYNC_INTERVAL_MS,
  HEALTH_REFETCH_DAYS,
} from "./constants";

export interface HealthSyncWindow {
  /** First local day, `YYYY-MM-DD`. */
  from: string;
  /** Last local day (inclusive, today), `YYYY-MM-DD`. */
  to: string;
}

const validInstant = (value: string | null): Date | null => {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

/**
 * The days to fetch for one source, as local calendar dates (never UTC arithmetic).
 *
 * - First sync, or the last attempt failed (`lastSyncStatus !== "ok"`): the last
 *   `HEALTH_BACKFILL_DAYS` days, today included.
 * - Otherwise the last `HEALTH_REFETCH_DAYS` days, today included. When the previous successful
 *   sync was on an earlier day than today, the window is widened so it still starts
 *   `HEALTH_REFETCH_DAYS - 1` days before that day (a laptop that slept for two weeks leaves no
 *   gap), capped at `HEALTH_BACKFILL_DAYS`.
 */
export const computeHealthSyncWindow = (
  connection: Pick<HealthConnection, "lastSyncAt" | "lastSyncStatus">,
  now: Date,
): HealthSyncWindow => {
  const to = toLocalDateString(now);
  const backfillFrom = addDays(to, -(HEALTH_BACKFILL_DAYS - 1));
  const lastSync = validInstant(connection.lastSyncAt);
  if (connection.lastSyncStatus !== "ok" || !lastSync) {
    return { from: backfillFrom, to };
  }
  const lastSyncDay = toLocalDateString(lastSync);
  const anchor = lastSyncDay < to ? lastSyncDay : to;
  const refetchFrom = addDays(anchor, -(HEALTH_REFETCH_DAYS - 1));
  return { from: refetchFrom < backfillFrom ? backfillFrom : refetchFrom, to };
};

/**
 * Whether an automatic run should touch this source. A source is due when it never synced, when its
 * last attempt (successful or not) is at least `minIntervalMs` old, when that attempt was on an
 * earlier local day (the first automatic run of a new day always goes through), or when its stamp is
 * in the future (clock set back).
 */
export const isHealthAutoSyncDue = (
  connection: Pick<HealthConnection, "lastSyncAt">,
  now: Date,
  minIntervalMs: number = HEALTH_MIN_AUTO_SYNC_INTERVAL_MS,
): boolean => {
  const last = validInstant(connection.lastSyncAt);
  if (!last) return true;
  const elapsed = now.getTime() - last.getTime();
  if (elapsed < 0 || elapsed >= minIntervalMs) return true;
  return toLocalDateString(last) !== toLocalDateString(now);
};
