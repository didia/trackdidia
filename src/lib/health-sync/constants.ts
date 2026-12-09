/** First sync of a source (or a retry after a failed one): this many local days, today included. */
export const HEALTH_BACKFILL_DAYS = 30;

/**
 * Later syncs re-fetch at least this many local days ending today, because providers revise recent
 * sleep and activity (a sleep score lands hours after waking, steps keep growing until midnight).
 */
export const HEALTH_REFETCH_DAYS = 7;

/** An automatic run skips a source whose last sync attempt is younger than this. Manual runs bypass it. */
export const HEALTH_MIN_AUTO_SYNC_INTERVAL_MS = 30 * 60 * 1000;
