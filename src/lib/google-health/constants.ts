/**
 * Google Health API (the Fitbit Web API successor) constants. Verified against
 * https://developers.google.com/health (setup, scopes, endpoints, data types, aggregate-data).
 * The retired Fitbit Web API is deliberately not supported.
 */
export const GOOGLE_HEALTH_API_BASE = "https://health.googleapis.com/v4";
export const GOOGLE_HEALTH_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_HEALTH_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_HEALTH_REVOKE_URL = "https://oauth2.googleapis.com/revoke";

const SCOPE_PREFIX = "https://www.googleapis.com/auth/googlehealth";

export const GOOGLE_HEALTH_SLEEP_SCOPE = `${SCOPE_PREFIX}.sleep.readonly`;
export const GOOGLE_HEALTH_ACTIVITY_SCOPE = `${SCOPE_PREFIX}.activity_and_fitness.readonly`;
export const GOOGLE_HEALTH_METRICS_SCOPE = `${SCOPE_PREFIX}.health_metrics_and_measurements.readonly`;

/** The read-only scopes requested at consent, in the order they are shown. */
export const GOOGLE_HEALTH_REQUESTED_SCOPES: readonly string[] = [
  GOOGLE_HEALTH_SLEEP_SCOPE,
  GOOGLE_HEALTH_ACTIVITY_SCOPE,
  GOOGLE_HEALTH_METRICS_SCOPE,
];

/** Sleep `list`/`reconcile` default and maximum page size. */
export const GOOGLE_HEALTH_SLEEP_PAGE_SIZE = 25;
/** `dailyRollUp` range cap (days) for `total-calories`; other rollup types allow 90. */
export const GOOGLE_HEALTH_ROLLUP_MAX_DAYS_TOTAL_CALORIES = 14;
export const GOOGLE_HEALTH_ROLLUP_MAX_DAYS_DEFAULT = 90;

/**
 * Safety valve against a server that never stops returning `nextPageToken`. Hitting it (or a
 * repeated token) is an error, never a silent success: callers chunk their ranges (below) so a
 * legitimate traversal stays far under this bound.
 */
export const GOOGLE_HEALTH_MAX_PAGES = 200;
/** Sleep and daily-type reads are split into chunks of at most this many civil days. */
export const GOOGLE_HEALTH_LIST_CHUNK_DAYS = 366;

export const GOOGLE_HEALTH_REQUEST_TIMEOUT_MS = 30_000;
/** Backoff before retry n (0-based) after a 429/5xx; the request is attempted at most 4 times. */
export const GOOGLE_HEALTH_RETRY_DELAYS_MS: readonly number[] = [1_000, 2_000, 4_000];
/** A server `Retry-After` longer than this is surfaced (`rate_limited`) instead of awaited. */
export const GOOGLE_HEALTH_MAX_RETRY_WAIT_MS = 30_000;
/** Total time one request may spend sleeping between retries. */
export const GOOGLE_HEALTH_RETRY_BUDGET_MS = 60_000;
