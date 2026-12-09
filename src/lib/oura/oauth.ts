/**
 * Oura OAuth2 (authorization-code) primitives. Pure apart from the injected HTTP client.
 *
 * - Authorize: `https://cloud.ouraring.com/oauth/authorize`; token: `https://api.ouraring.com/oauth/token`
 *   (form POST, `client_secret` in the body). PKCE (S256) is supported by Oura and used.
 * - Refresh tokens are single-use: every refresh returns a new one that MUST replace the old one
 *   (see `token-manager.ts`).
 * - Errors never include the provider body, the code, tokens or the secret.
 */
import { parseJsonBody, type ProviderHttpClient } from "../provider-http";
import { OuraError } from "./errors";
import type { OuraClientCredentials, OuraTokenSet } from "./credential-store";

export const OURA_AUTHORIZE_URL = "https://cloud.ouraring.com/oauth/authorize";
export const OURA_TOKEN_URL = "https://api.ouraring.com/oauth/token";
export const OURA_REVOKE_URL = "https://api.ouraring.com/oauth/revoke";

/**
 * `daily`: daily_sleep, daily_readiness, daily_activity and sleep periods. `personal` and `email`
 * only serve the account label (`personal_info`); a missing label never fails a sync. `heartrate`
 * is NOT requested: HRV and lowest heart rate come from the sleep period.
 */
export const OURA_SCOPES = ["email", "personal", "daily"] as const;
export const OURA_SCOPE_PARAM = OURA_SCOPES.join(" ");

/** Used when the token response omits `expires_in`; the 401 retry covers a wrong guess. */
const DEFAULT_EXPIRES_IN_SECONDS = 3600;

export const buildOuraAuthorizeUrl = (options: {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge?: string;
}): string => {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: options.clientId,
    redirect_uri: options.redirectUri,
    scope: OURA_SCOPE_PARAM,
    state: options.state,
  });
  if (options.codeChallenge) {
    params.set("code_challenge", options.codeChallenge);
    params.set("code_challenge_method", "S256");
  }
  return `${OURA_AUTHORIZE_URL}?${params.toString()}`;
};

interface TokenPayload {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
  scope?: unknown;
  error?: unknown;
}

const readErrorCode = (body: string): string | null => {
  try {
    const payload = JSON.parse(body) as TokenPayload | null;
    return payload && typeof payload.error === "string" ? payload.error : null;
  } catch {
    return null;
  }
};

const requestTokens = async (
  http: ProviderHttpClient,
  params: Record<string, string>,
  failure: "authorization_failed" | "needs_reconnect",
  now: Date,
  fallbackScope: string,
): Promise<OuraTokenSet> => {
  const response = await http.request({
    method: "POST",
    url: OURA_TOKEN_URL,
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
  if (response.status < 200 || response.status >= 300) {
    const code = readErrorCode(response.body);
    if (code === "invalid_client")
      throw new OuraError("invalid_client", { status: response.status });
    if (code === "invalid_grant") throw new OuraError(failure, { status: response.status });
    if (response.status === 429) {
      throw new OuraError("rate_limited", {
        status: 429,
        retryAfterSeconds: response.retryAfterSeconds ?? undefined,
      });
    }
    // On refresh only `invalid_grant` (above) means the token is dead: any other status must not
    // drop a refresh token that was probably never consumed.
    const transient = response.status >= 500 || failure === "needs_reconnect";
    throw new OuraError(transient ? "api_error" : failure, { status: response.status });
  }
  let payload: TokenPayload | null;
  try {
    payload = parseJsonBody<TokenPayload | null>(response);
  } catch {
    throw new OuraError("invalid_response", { status: response.status });
  }
  if (
    !payload ||
    typeof payload !== "object" ||
    typeof payload.access_token !== "string" ||
    !payload.access_token ||
    typeof payload.refresh_token !== "string" ||
    !payload.refresh_token
  ) {
    throw new OuraError("invalid_response", { status: response.status });
  }
  const expiresIn =
    typeof payload.expires_in === "number" && Number.isFinite(payload.expires_in)
      ? payload.expires_in
      : DEFAULT_EXPIRES_IN_SECONDS;
  return {
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token,
    expiresAt: new Date(now.getTime() + expiresIn * 1000).toISOString(),
    scope: typeof payload.scope === "string" ? payload.scope : fallbackScope,
  };
};

export const exchangeOuraAuthorizationCode = (
  http: ProviderHttpClient,
  options: OuraClientCredentials & { code: string; redirectUri: string; codeVerifier?: string },
  now: Date,
): Promise<OuraTokenSet> =>
  requestTokens(
    http,
    {
      grant_type: "authorization_code",
      code: options.code,
      redirect_uri: options.redirectUri,
      client_id: options.clientId,
      client_secret: options.clientSecret,
      ...(options.codeVerifier ? { code_verifier: options.codeVerifier } : {}),
    },
    "authorization_failed",
    now,
    OURA_SCOPE_PARAM,
  );

/** Consumes `refreshToken` (single-use): the caller must persist the returned set before use. */
export const refreshOuraTokens = (
  http: ProviderHttpClient,
  options: OuraClientCredentials & { refreshToken: string; scope: string },
  now: Date,
): Promise<OuraTokenSet> =>
  requestTokens(
    http,
    {
      grant_type: "refresh_token",
      refresh_token: options.refreshToken,
      client_id: options.clientId,
      client_secret: options.clientSecret,
    },
    "needs_reconnect",
    now,
    options.scope,
  );

/** Best-effort revocation of an access token (`GET /oauth/revoke?access_token=`). Never throws. */
export const revokeOuraAccessToken = async (
  http: ProviderHttpClient,
  accessToken: string,
): Promise<boolean> => {
  try {
    const url = `${OURA_REVOKE_URL}?${new URLSearchParams({ access_token: accessToken }).toString()}`;
    const response = await http.request({ method: "GET", url, headers: {} });
    return response.status >= 200 && response.status < 300;
  } catch {
    return false;
  }
};
