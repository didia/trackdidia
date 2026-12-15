/**
 * Oura HTTP transport. Everything goes through the Rust `provider_http_request` command
 * (`api.ouraring.com` is allowlisted there). Returns the raw `{ status, body, retryAfterSeconds }`
 * so callers can classify 401/429 themselves; transport failures become typed `OuraError`s whose
 * message never carries the request (URL, headers, body).
 */
import { toTimeoutError } from "../http/timeout";
import { providerHttpRequest, type ProviderHttpClient } from "../provider-http";
import { isTauriRuntime } from "../storage/factory";
import { OuraError } from "./errors";

export const OURA_REQUEST_TIMEOUT_MS = 20_000;
/** Oura asks every client to send a non-empty User-Agent (403 otherwise). */
export const OURA_USER_AGENT = "TrackDidia/1.0";

const TIMEOUT_MARKER = "oura_timeout";

export const createOuraHttpClient = (): ProviderHttpClient => ({
  async request(input) {
    if (!isTauriRuntime()) throw new OuraError("browser_preview");
    try {
      return await providerHttpRequest({
        ...input,
        headers: { "User-Agent": OURA_USER_AGENT, Accept: "application/json", ...input.headers },
        timeoutMs: input.timeoutMs ?? OURA_REQUEST_TIMEOUT_MS,
      });
    } catch (error) {
      const normalized = toTimeoutError(error, TIMEOUT_MARKER, "oura_network");
      throw new OuraError(normalized.message === TIMEOUT_MARKER ? "timeout" : "network");
    }
  },
});
