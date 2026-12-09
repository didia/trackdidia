/**
 * One HTTP exchange with timeout and 429/5xx backoff, shared by the token endpoints and the
 * Health API. Returns the final response (any status); failures to get a response at all become
 * typed `GoogleHealthError`s. Response bodies are returned to the caller but never put in errors.
 */
import type { ProviderHttpRequest, ProviderHttpResponse } from "../provider-http";
import { createTimeoutController, toTimeoutError } from "../http/timeout";
import { GOOGLE_HEALTH_RETRY_DELAYS_MS } from "./constants";
import type { GoogleHealthDeps } from "./deps";
import { GoogleHealthError } from "./errors";

const TIMEOUT_MESSAGE = "google_health_timeout";
const NETWORK_MESSAGE = "google_health_network";

const isRetryableStatus = (status: number): boolean =>
  status === 429 || status === 500 || status === 502 || status === 503 || status === 504;

const attempt = async (
  deps: Pick<GoogleHealthDeps, "http" | "requestTimeoutMs">,
  request: ProviderHttpRequest,
): Promise<ProviderHttpResponse> => {
  const timeout = createTimeoutController(deps.requestTimeoutMs);
  try {
    return await Promise.race([
      deps.http.request({ ...request, timeoutMs: deps.requestTimeoutMs }),
      new Promise<never>((_, reject) => {
        timeout.signal.addEventListener("abort", () => reject(new Error(TIMEOUT_MESSAGE)));
      }),
    ]);
  } catch (error) {
    const normalized = toTimeoutError(error, TIMEOUT_MESSAGE, NETWORK_MESSAGE);
    throw new GoogleHealthError(normalized.message === TIMEOUT_MESSAGE ? "timeout" : "network");
  } finally {
    timeout.clear();
  }
};

export const sendWithRetry = async (
  deps: Pick<GoogleHealthDeps, "http" | "requestTimeoutMs" | "sleep">,
  request: ProviderHttpRequest,
): Promise<ProviderHttpResponse> => {
  for (let index = 0; ; index += 1) {
    const response = await attempt(deps, request);
    if (!isRetryableStatus(response.status)) {
      return response;
    }
    const delay = GOOGLE_HEALTH_RETRY_DELAYS_MS[index];
    if (delay === undefined) {
      throw new GoogleHealthError(response.status === 429 ? "rate_limited" : "server_error", {
        status: response.status,
      });
    }
    await deps.sleep(delay);
  }
};

/** Reads `{ "error": "<code>" }` (token endpoints) or `{ "error": { "status": ... } }`. */
export const readJson = (body: string): unknown => {
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return null;
  }
};
