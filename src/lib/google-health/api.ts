/**
 * Authenticated Google Health API calls: `Authorization: Bearer`, 401 -> refresh -> retry once,
 * 429/5xx backoff (in the transport), typed errors. Response bodies are parsed here but never
 * copied into errors.
 */
import { GOOGLE_HEALTH_API_BASE, GOOGLE_HEALTH_MAX_PAGES } from "./constants";
import type { GoogleHealthDeps } from "./deps";
import { GoogleHealthError, sanitizeProviderError } from "./errors";
import { getGoogleHealthAccessToken, refreshAfterUnauthorized } from "./session";
import { readJson, sendWithRetry } from "./transport";

export type GoogleHealthQuery = Record<string, string | number | undefined>;

const buildQuery = (query: GoogleHealthQuery | undefined): string => {
  if (!query) return "";
  const parts = Object.entries(query)
    .filter((entry): entry is [string, string | number] => entry[1] !== undefined)
    // Percent-encode (spaces as %20) as the filter guide shows, not form-encoding.
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  return parts.length > 0 ? `?${parts.join("&")}` : "";
};

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** True when a 400 body is `FAILED_PRECONDITION` / `ACCOUNT_NOT_LINKED`. */
export const isAccountNotLinkedBody = (body: string): boolean => {
  const error = asRecord(asRecord(readJson(body))?.error);
  if (!error) return false;
  const details = Array.isArray(error.details) ? error.details : [];
  return details.some((detail) => asRecord(detail)?.reason === "ACCOUNT_NOT_LINKED");
};

const failureFor = (status: number, body: string): GoogleHealthError => {
  if (status === 400 && isAccountNotLinkedBody(body)) {
    return new GoogleHealthError("account_not_linked", { status });
  }
  if (status === 401) {
    return new GoogleHealthError("needs_reconnect", { status });
  }
  if (status === 403) {
    return new GoogleHealthError("forbidden", { status });
  }
  const errorStatus = asRecord(asRecord(readJson(body))?.error)?.status;
  return new GoogleHealthError("http_error", {
    status,
    providerError: sanitizeProviderError(errorStatus),
  });
};

export const googleHealthRequest = async (
  deps: GoogleHealthDeps,
  options: {
    method: "GET" | "POST";
    path: string;
    query?: GoogleHealthQuery;
    body?: unknown;
  },
): Promise<unknown> => {
  const url = `${GOOGLE_HEALTH_API_BASE}${options.path}${buildQuery(options.query)}`;
  const send = (accessToken: string) =>
    sendWithRetry(deps, {
      method: options.method,
      url,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
        ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    });

  let accessToken = await getGoogleHealthAccessToken(deps);
  let response = await send(accessToken);
  if (response.status === 401) {
    // Refresh and retry exactly once; a second 401 means the grant is no longer valid.
    accessToken = await refreshAfterUnauthorized(deps, accessToken);
    response = await send(accessToken);
  }
  if (response.status < 200 || response.status >= 300) {
    throw failureFor(response.status, response.body);
  }
  const payload = readJson(response.body);
  if (payload === null) {
    throw new GoogleHealthError("invalid_response", { status: response.status });
  }
  return payload;
};

/**
 * Follows `nextPageToken` and concatenates `arrayKey` from every page. A repeated token or a
 * traversal that still has a next page after `GOOGLE_HEALTH_MAX_PAGES` throws `invalid_response`:
 * a truncated history must never be reported as a complete one.
 */
export const googleHealthPaged = async (
  deps: GoogleHealthDeps,
  options: {
    method: "GET" | "POST";
    path: string;
    arrayKey: "dataPoints" | "rollupDataPoints";
    query?: GoogleHealthQuery;
    body?: Record<string, unknown>;
  },
): Promise<unknown[]> => {
  const items: unknown[] = [];
  let pageToken: string | undefined;
  const seen = new Set<string>();
  for (let page = 0; page < GOOGLE_HEALTH_MAX_PAGES; page += 1) {
    const payload = asRecord(
      await googleHealthRequest(deps, {
        method: options.method,
        path: options.path,
        query: options.method === "GET" ? { ...options.query, pageToken } : options.query,
        body: options.method === "POST" ? { ...options.body, pageToken } : undefined,
      }),
    );
    if (!payload) {
      throw new GoogleHealthError("invalid_response");
    }
    const pageItems = payload[options.arrayKey];
    if (Array.isArray(pageItems)) {
      items.push(...pageItems);
    }
    const next = payload.nextPageToken;
    if (typeof next !== "string" || next === "") {
      return items;
    }
    if (seen.has(next)) {
      // A repeated token means the traversal is broken; what we have is not the whole history.
      throw new GoogleHealthError("invalid_response");
    }
    seen.add(next);
    pageToken = next;
  }
  // The bound was reached with another page still pending: incomplete, not complete.
  throw new GoogleHealthError("invalid_response");
};

export interface GoogleHealthIdentity {
  healthUserId: string | null;
  legacyUserId: string | null;
}

/**
 * `users.getIdentity` with an explicit, freshly issued access token (no refresh path: during
 * connect the token was just minted). Throws `account_not_linked` for 400 `ACCOUNT_NOT_LINKED`.
 */
export const fetchGoogleHealthIdentity = async (
  deps: GoogleHealthDeps,
  accessToken: string,
): Promise<GoogleHealthIdentity> => {
  const response = await sendWithRetry(deps, {
    method: "GET",
    url: `${GOOGLE_HEALTH_API_BASE}/users/me/identity`,
    headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
  });
  if (response.status < 200 || response.status >= 300) {
    throw failureFor(response.status, response.body);
  }
  const payload = asRecord(readJson(response.body));
  if (!payload) {
    throw new GoogleHealthError("invalid_response", { status: response.status });
  }
  const text = (value: unknown): string | null =>
    typeof value === "string" && value ? value : null;
  return { healthUserId: text(payload.healthUserId), legacyUserId: text(payload.legacyUserId) };
};
