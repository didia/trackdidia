/**
 * Named tuning constants for the insight engine (spec `ai-integration-v2.md` §3, §14.5).
 * `MIN_SAMPLE_DAYS` is a guess per the spec's open question #5 and is meant to be
 * revisited once phase 0 can report real history sizes.
 */

/** Minimum number of days of evidence required before a correlation or anomaly is reported. */
export const MIN_SAMPLE_DAYS = 10;

/** A next action is "stale" once it has gone untouched for more than this many days. */
export const STALE_NEXT_ACTION_DAYS = 7;

/** A waiting-for item is "aging" once it has gone untouched for more than this many days. */
export const AGING_WAITING_FOR_DAYS = 14;

/** Trailing window used for the short-horizon trend average. */
export const TREND_SHORT_WINDOW_DAYS = 7;

/** Trailing window used for the long-horizon trend average and most rate calculations. */
export const TREND_LONG_WINDOW_DAYS = 28;

/** Daily completed-focus-session target used to normalize focus load (mirrors the weekly `pomodoroTarget` of 56/7). */
export const POMODORO_DAILY_TARGET_SESSIONS = 8;

/** GTD health report (spec `work-coach.md`, layer 1). The report path only: AI snapshots ignore these. */
export const HEALTH_WINDOW_DAYS = 14;
export const INBOX_BACKLOG_WATCH = 10;
/** An Inbox task older than this many days is aging... */
export const INBOX_AGING_DAYS = 2;
/** ...and worth watching once one is older than this many. */
export const INBOX_AGING_WATCH_DAYS = 7;
export const DEADLINE_LOOKAHEAD_DAYS = 14;
export const DEADLINE_CLUSTER_SPAN_DAYS = 3;
export const DEADLINE_CLUSTER_MIN = 4;
export const SCHEDULED_LOOKAHEAD_DAYS = 7;
export const SCHEDULED_DAY_MAX = 6;
/** Mean activity switches per completed focus. */
export const FOCUS_SWITCHES_WATCH = 1.0;
export const FOCUS_CANCEL_WATCH = 0.3;
export const MIN_FOCUS_SAMPLE = 8;
