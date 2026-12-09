/**
 * Google OAuth for Google Health: authorization URL, authorization-code exchange, refresh and
 * revoke. The user's client is a Google "Web application" client with a confidential secret
 * and the single registered redirect `http://localhost:47822/oauth/callback`, so every token
 * call sends `client_secret` (the shared installed-app helpers in `src/lib/oauth/shared.ts` do not
 * carry one). Secrets and tokens never reach an error or a log.
 */
import {
  GOOGLE_HEALTH_AUTH_URL,
  GOOGLE_HEALTH_REQUESTED_SCOPES,
  GOOGLE_HEALTH_REVOKE_URL,
  GOOGLE_HEALTH_TOKEN_URL,
} from "./constants";
import type { GoogleHealthClientCredentials } from "./credentials";
import type { GoogleHealthDeps } from "./deps";
import { GoogleHealthError, sanitizeProviderError } from "./errors";
import { readJson, sendWithRetry } from "./transport";

export const buildGoogleHealthAuthorizationUrl = (options: {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge?: string;
}): string => {
  const params = new URLSearchParams({
    client_id: options.clientId,
    redirect_uri: options.redirectUri,
    response_type: "code",
    scope: GOOGLE_HEALTH_REQUESTED_SCOPES.join(" "),
    state: options.state,
    access_type: "offline",
    prompt: "consent",
    ...(options.codeChallenge
      ? { code_challenge: options.codeChallenge, code_challenge_method: "S256" }
      : {}),
  });
  return `${GOOGLE_HEALTH_AUTH_URL}?${params.toString()}`;
};

/** Splits a space-separated `scope` string and keeps only Google Health scopes. */
export const parseGrantedScopes = (scope: string | undefined | null): string[] => {
  if (!scope) return [];
  const known = new Set<string>(GOOGLE_HEALTH_REQUESTED_SCOPES);
  return [...new Set(scope.split(/\s+/).filter((value) => known.has(value)))];
};

export const missingRequestedScopes = (granted: readonly string[]): string[] =>
  GOOGLE_HEALTH_REQUESTED_SCOPES.filter((scope) => !granted.includes(scope));

export interface GoogleHealthTokenResult {
  accessToken: string;
  refreshToken: string | null;
  expiresInSeconds: number;
  tokenType: string;
  /** Raw `scope` string from Google; `null` when the response omitted it (refresh). */
  scope: string | null;
}

const tokenRequest = async (
  deps: Pick<GoogleHealthDeps, "http" | "requestTimeoutMs" | "sleep">,
  params: Record<string, string>,
  failureCode: "token_exchange_failed" | "token_refresh_failed",
): Promise<GoogleHealthTokenResult> => {
  const response = await sendWithRetry(deps, {
    method: "POST",
    url: GOOGLE_HEALTH_TOKEN_URL,
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(params).toString(),
  });
  const payload = readJson(response.body) as {
    access_token?: unknown;
    refresh_token?: unknown;
    expires_in?: unknown;
    token_type?: unknown;
    scope?: unknown;
    error?: unknown;
  } | null;
  if (response.status < 200 || response.status >= 300) {
    const providerError = sanitizeProviderError(payload?.error);
    // `invalid_grant` on refresh: the refresh token is revoked/expired. Never retried.
    if (
      failureCode === "token_refresh_failed" &&
      (providerError === "invalid_grant" || providerError === "invalid_token")
    ) {
      throw new GoogleHealthError("needs_reconnect", {
        status: response.status,
        providerError,
      });
    }
    throw new GoogleHealthError(failureCode, { status: response.status, providerError });
  }
  if (!payload || typeof payload.access_token !== "string" || !payload.access_token) {
    throw new GoogleHealthError("invalid_response", { status: response.status });
  }
  return {
    accessToken: payload.access_token,
    refreshToken:
      typeof payload.refresh_token === "string" && payload.refresh_token
        ? payload.refresh_token
        : null,
    expiresInSeconds:
      typeof payload.expires_in === "number" && payload.expires_in > 0 ? payload.expires_in : 3600,
    tokenType: typeof payload.token_type === "string" ? payload.token_type : "Bearer",
    scope: typeof payload.scope === "string" ? payload.scope : null,
  };
};

export const exchangeGoogleHealthCode = (
  deps: Pick<GoogleHealthDeps, "http" | "requestTimeoutMs" | "sleep">,
  client: GoogleHealthClientCredentials,
  options: { code: string; redirectUri: string; codeVerifier?: string },
): Promise<GoogleHealthTokenResult> =>
  tokenRequest(
    deps,
    {
      client_id: client.clientId,
      client_secret: client.clientSecret,
      code: options.code,
      redirect_uri: options.redirectUri,
      grant_type: "authorization_code",
      ...(options.codeVerifier ? { code_verifier: options.codeVerifier } : {}),
    },
    "token_exchange_failed",
  );

export const refreshGoogleHealthToken = (
  deps: Pick<GoogleHealthDeps, "http" | "requestTimeoutMs" | "sleep">,
  client: GoogleHealthClientCredentials,
  refreshToken: string,
): Promise<GoogleHealthTokenResult> =>
  tokenRequest(
    deps,
    {
      client_id: client.clientId,
      client_secret: client.clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    },
    "token_refresh_failed",
  );

/**
 * Revokes a token at Google. Best effort: resolves `true` when Google accepted it (or says it is
 * already invalid), `false` on any failure.
 */
export const revokeGoogleHealthToken = async (
  deps: Pick<GoogleHealthDeps, "http" | "requestTimeoutMs" | "sleep">,
  token: string,
): Promise<boolean> => {
  try {
    const response = await sendWithRetry(deps, {
      method: "POST",
      url: GOOGLE_HEALTH_REVOKE_URL,
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }).toString(),
    });
    return (response.status >= 200 && response.status < 300) || response.status === 400;
  } catch {
    return false;
  }
};
