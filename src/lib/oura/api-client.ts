/**
 * Oura Ring API v2 reads (`https://api.ouraring.com/v2/usercollection/...`).
 *
 * - 401 -> refresh once (single-use rotation, see `token-manager.ts`) -> retry once; a second 401
 *   means the access was withdrawn (`needs_reconnect`).
 * - 429 -> wait `Retry-After` (capped) and retry a bounded number of times, then `rate_limited`.
 * - `next_token` pagination with a page cap.
 * - Failures are typed `OuraError`s; response bodies are never copied into them.
 */
import {
  parseJsonBody,
  type ProviderHttpClient,
  type ProviderHttpResponse,
} from "../provider-http";
import { OuraError } from "./errors";
import type { OuraTokenManager } from "./token-manager";

export const OURA_API_BASE = "https://api.ouraring.com/v2/usercollection";

export const OURA_COLLECTIONS = [
  "daily_sleep",
  "sleep",
  "daily_readiness",
  "daily_activity",
] as const;
export type OuraCollection = (typeof OURA_COLLECTIONS)[number];

export const OURA_MAX_PAGES = 50;
export const OURA_MAX_RATE_LIMIT_RETRIES = 2;
/** A longer `Retry-After` than this is surfaced to the caller instead of blocking a sync. */
export const OURA_MAX_RETRY_AFTER_SECONDS = 30;
const DEFAULT_RETRY_AFTER_SECONDS = 5;

export interface OuraApiClientOptions {
  http: ProviderHttpClient;
  tokens: OuraTokenManager;
  sleep?: (ms: number) => Promise<void>;
}

export interface OuraApiClient {
  /** All items of a collection for `startDate..endDate` (both inclusive, YYYY-MM-DD), paginated. */
  getCollection(
    collection: OuraCollection,
    range: { startDate: string; endDate: string },
  ): Promise<unknown[]>;
  /** `personal_info` payload (email needs the `email` scope), or `null` when unreadable. */
  getPersonalInfo(): Promise<Record<string, unknown> | null>;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export const createOuraApiClient = (options: OuraApiClientOptions): OuraApiClient => {
  const { http, tokens } = options;
  const sleep = options.sleep ?? defaultSleep;

  const send = (url: string, accessToken: string): Promise<ProviderHttpResponse> =>
    http.request({ method: "GET", url, headers: { Authorization: `Bearer ${accessToken}` } });

  const getJson = async (url: string): Promise<unknown> => {
    let accessToken = await tokens.getAccessToken();
    let refreshed = false;
    let rateLimitRetries = 0;
    for (;;) {
      // A disconnect or reconnect since this operation began: send nothing more.
      tokens.assertCurrent();
      const response = await send(url, accessToken);
      const { status } = response;
      if (status >= 200 && status < 300) {
        try {
          return parseJsonBody<unknown>(response);
        } catch {
          throw new OuraError("invalid_response", { status });
        }
      }
      if (status === 401) {
        if (refreshed) throw new OuraError("needs_reconnect", { status });
        refreshed = true;
        accessToken = await tokens.refreshAfterRejection(accessToken);
        continue;
      }
      if (status === 429) {
        const retryAfter = response.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS;
        if (
          rateLimitRetries >= OURA_MAX_RATE_LIMIT_RETRIES ||
          retryAfter > OURA_MAX_RETRY_AFTER_SECONDS
        ) {
          throw new OuraError("rate_limited", { status, retryAfterSeconds: retryAfter });
        }
        rateLimitRetries += 1;
        await sleep(Math.max(0, retryAfter) * 1000);
        continue;
      }
      if (status === 403) throw new OuraError("forbidden", { status });
      throw new OuraError("api_error", { status });
    }
  };

  return {
    async getCollection(collection, range) {
      const items: unknown[] = [];
      let nextToken: string | null = null;
      for (let page = 0; page < OURA_MAX_PAGES; page += 1) {
        const params = new URLSearchParams({
          start_date: range.startDate,
          end_date: range.endDate,
        });
        if (nextToken) params.set("next_token", nextToken);
        const body = await getJson(`${OURA_API_BASE}/${collection}?${params.toString()}`);
        if (
          !body ||
          typeof body !== "object" ||
          !Array.isArray((body as { data?: unknown }).data)
        ) {
          throw new OuraError("invalid_response");
        }
        items.push(...(body as { data: unknown[] }).data);
        const token = (body as { next_token?: unknown }).next_token;
        if (typeof token !== "string" || token === "") return items;
        nextToken = token;
      }
      throw new OuraError("invalid_response");
    },
    async getPersonalInfo() {
      const body = await getJson(`${OURA_API_BASE}/personal_info`);
      return body && typeof body === "object" && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : null;
    },
  };
};
