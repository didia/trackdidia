/** One RENPHO call: wraps and unwraps the payload and classifies every failure. */
import { toTimeoutError } from "../http/timeout";
import {
  providerHttpRequest,
  type ProviderHttpClient,
  type ProviderHttpResponse,
} from "../provider-http";
import { isTauriRuntime } from "../storage/factory";
import { RENPHO_API_BASE, RENPHO_APP_VERSION, RENPHO_PLATFORM } from "./constants";
import { decryptRenphoPayload, encryptRenphoPayload } from "./crypto";
import { RenphoError } from "./errors";
import { parseRenphoJson } from "./json";

export const RENPHO_REQUEST_TIMEOUT_MS = 30_000;

/** The native transport (`cloud.renpho.com` is allowlisted there). */
export const createRenphoHttpClient = (): ProviderHttpClient => ({
  async request(input) {
    if (!isTauriRuntime()) throw new RenphoError("browser_preview");
    return providerHttpRequest(input);
  },
});

const SUCCESS = new Set(["0", "101", "200", "20000"]);
const SESSION_ENDED = new Set(["401", "403"]);
const BAD_CREDENTIALS = new Set(["104", "106", "20001"]);
const BAD_PAYLOAD = new Set(["-113", "-114"]);

const assertSuccess = (code: string, message: string, authenticated: boolean): void => {
  if (SUCCESS.has(code) || message.toLowerCase() === "success") return;
  if (authenticated && SESSION_ENDED.has(code)) throw new RenphoError("session_ended");
  if (!authenticated && BAD_CREDENTIALS.has(code)) throw new RenphoError("invalid_credentials");
  if (BAD_PAYLOAD.has(code)) throw new RenphoError("protocol_changed");
  if (code === "429") throw new RenphoError("rate_limited");
  throw new RenphoError("api_error");
};

export interface RenphoRequest {
  path: string;
  payload: unknown;
  /** Omitted for the login itself. */
  session?: { token: string; userId: string };
  headers?: Record<string, string>;
}

/** The decrypted `data` of a successful answer, or `null` when it carries none. */
export const requestRenpho = async (
  http: ProviderHttpClient,
  { path, payload, session, headers }: RenphoRequest,
): Promise<unknown> => {
  const body = JSON.stringify({ encryptData: await encryptRenphoPayload(payload) });
  let response: ProviderHttpResponse;
  try {
    response = await http.request({
      method: "POST",
      url: `${RENPHO_API_BASE}/${path}`,
      headers: {
        "Content-Type": "application/json",
        appVersion: RENPHO_APP_VERSION,
        platform: RENPHO_PLATFORM,
        ...(session ? { token: session.token, userId: session.userId } : {}),
        ...headers,
      },
      body,
      timeoutMs: RENPHO_REQUEST_TIMEOUT_MS,
    });
  } catch (error) {
    if (error instanceof RenphoError) throw error;
    const normalized = toTimeoutError(error, "renpho_timeout", "renpho_network");
    throw new RenphoError(normalized.message === "renpho_timeout" ? "timeout" : "network");
  }

  // A dead session is usually code 403 inside an HTTP 200, but a plain HTTP 401/403 happens too.
  if (response.status < 200 || response.status >= 300) {
    assertSuccess(String(response.status), "", session !== undefined);
  }
  const envelope = parseRenphoJson(response.body) as Record<string, unknown> | null;
  if (!envelope || typeof envelope !== "object") throw new RenphoError("invalid_response");
  assertSuccess(
    String(envelope.code ?? ""),
    String(envelope.msg ?? envelope.message ?? ""),
    session !== undefined,
  );
  if (envelope.data === null || envelope.data === undefined || envelope.data === "") return null;
  if (typeof envelope.data !== "string") throw new RenphoError("invalid_response");
  return decryptRenphoPayload(envelope.data);
};
