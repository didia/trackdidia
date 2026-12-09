/**
 * Access-token session: an in-memory token cache plus a serialized refresh, keyed by credential
 * store so concurrent callers share one refresh. The access token is never persisted. A refresh
 * rejected with `invalid_grant` throws `needs_reconnect`; it is never retried in a loop.
 */
import type { GoogleHealthDeps } from "./deps";
import { GoogleHealthError } from "./errors";
import type { GoogleHealthCredentialStore, GoogleHealthStoredTokens } from "./credentials";
import { parseGrantedScopes, refreshGoogleHealthToken } from "./oauth";

/** Refresh slightly before the real expiry. */
const EXPIRY_SKEW_MS = 60_000;

interface CachedToken {
  accessToken: string;
  expiresAtMs: number;
}

const tokenCache = new WeakMap<GoogleHealthCredentialStore, CachedToken>();
const refreshInFlight = new WeakMap<GoogleHealthCredentialStore, Promise<CachedToken>>();

export const setCachedGoogleHealthAccessToken = (
  store: GoogleHealthCredentialStore,
  accessToken: string,
  expiresAtMs: number,
): void => {
  tokenCache.set(store, { accessToken, expiresAtMs });
};

export const clearCachedGoogleHealthAccessToken = (store: GoogleHealthCredentialStore): void => {
  tokenCache.delete(store);
};

const refresh = async (deps: GoogleHealthDeps): Promise<CachedToken> => {
  const stored = await deps.store.loadTokens();
  if (!stored) {
    throw new GoogleHealthError("needs_reconnect");
  }
  const client = await deps.store.loadClient();
  if (!client) {
    throw new GoogleHealthError("not_configured");
  }
  const result = await refreshGoogleHealthToken(deps, client, stored.refreshToken);
  const granted = result.scope === null ? stored.scopes : parseGrantedScopes(result.scope);
  // Google may rotate the refresh token; keep the new one when it does.
  const next: GoogleHealthStoredTokens = {
    ...stored,
    refreshToken: result.refreshToken ?? stored.refreshToken,
    scopes: granted,
    tokenType: result.tokenType,
  };
  if (next.refreshToken !== stored.refreshToken || granted.join(" ") !== stored.scopes.join(" ")) {
    await deps.store.saveTokens(next);
  }
  const cached: CachedToken = {
    accessToken: result.accessToken,
    expiresAtMs: deps.now().getTime() + result.expiresInSeconds * 1000,
  };
  tokenCache.set(deps.store, cached);
  return cached;
};

/** One refresh at a time per store; concurrent callers await the same promise. */
const serializedRefresh = (deps: GoogleHealthDeps): Promise<CachedToken> => {
  const pending = refreshInFlight.get(deps.store);
  if (pending) return pending;
  const created = refresh(deps).finally(() => {
    refreshInFlight.delete(deps.store);
  });
  refreshInFlight.set(deps.store, created);
  return created;
};

export const getGoogleHealthAccessToken = async (deps: GoogleHealthDeps): Promise<string> => {
  const cached = tokenCache.get(deps.store);
  if (cached && cached.expiresAtMs - EXPIRY_SKEW_MS > deps.now().getTime()) {
    return cached.accessToken;
  }
  return (await serializedRefresh(deps)).accessToken;
};

/**
 * Called after a 401 for `rejectedToken`. If another caller already replaced the cached token,
 * reuse it; otherwise refresh (shared with concurrent callers).
 */
export const refreshAfterUnauthorized = async (
  deps: GoogleHealthDeps,
  rejectedToken: string,
): Promise<string> => {
  const cached = tokenCache.get(deps.store);
  if (cached && cached.accessToken !== rejectedToken && cached.expiresAtMs > deps.now().getTime()) {
    return cached.accessToken;
  }
  tokenCache.delete(deps.store);
  return (await serializedRefresh(deps)).accessToken;
};
