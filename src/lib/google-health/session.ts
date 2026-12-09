/**
 * Access-token session: an in-memory token cache plus a serialized refresh, keyed by credential
 * store so concurrent callers share one refresh. The access token is never persisted. A refresh
 * rejected with `invalid_grant` throws `needs_reconnect`; it is never retried in a loop.
 *
 * Connection epoch: every connect and disconnect bumps a per-store epoch. A refresh remembers the
 * epoch it started under; if the connection changed while it was in flight (another account was
 * connected, or the user disconnected) its result is discarded (no cache write, no vault write)
 * and the caller gets `connection_changed`. Fetches compare the epoch before and after they run
 * for the same reason. The vault-touching steps (refresh load, refresh commit, connect commit,
 * disconnect wipe) run one at a time through a per-store lock, so a stale refresh can never
 * interleave with a connect or disconnect.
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

interface SessionState {
  epoch: number;
  cache: CachedToken | null;
  inFlight: { epoch: number; promise: Promise<CachedToken> } | null;
  /** Tail of the lock chain. */
  lock: Promise<unknown>;
}

const sessions = new WeakMap<GoogleHealthCredentialStore, SessionState>();

const stateFor = (store: GoogleHealthCredentialStore): SessionState => {
  let state = sessions.get(store);
  if (!state) {
    state = { epoch: 0, cache: null, inFlight: null, lock: Promise.resolve() };
    sessions.set(store, state);
  }
  return state;
};

/** Runs `task` after every earlier locked task of this store has settled. */
const withLock = <T>(store: GoogleHealthCredentialStore, task: () => Promise<T>): Promise<T> => {
  const state = stateFor(store);
  const run = state.lock.then(task, task);
  state.lock = run.catch(() => undefined);
  return run;
};

const invalidate = (state: SessionState): void => {
  state.epoch += 1;
  state.cache = null;
  state.inFlight = null;
};

/** Current connection epoch of `store`; compare before and after a multi-request operation. */
export const getGoogleHealthConnectionEpoch = (store: GoogleHealthCredentialStore): number =>
  stateFor(store).epoch;

export const assertGoogleHealthConnectionEpoch = (
  store: GoogleHealthCredentialStore,
  epoch: number,
): void => {
  if (stateFor(store).epoch !== epoch) {
    throw new GoogleHealthError("connection_changed");
  }
};

/**
 * Stores a newly authorized connection and starts a new epoch: any refresh or fetch that began
 * under the previous connection is now stale. The vault write happens first, so a failed write
 * leaves the previous connection (and its epoch) untouched. `expectedEpoch` is the epoch read when
 * the connect started: if it moved since (a disconnect, or another connect), nothing is stored and
 * `connection_changed` is thrown.
 */
export const commitGoogleHealthConnection = (
  store: GoogleHealthCredentialStore,
  tokens: GoogleHealthStoredTokens,
  access: CachedToken,
  expectedEpoch: number,
): Promise<void> =>
  withLock(store, async () => {
    assertGoogleHealthConnectionEpoch(store, expectedEpoch);
    await store.saveTokens(tokens);
    const state = stateFor(store);
    invalidate(state);
    state.cache = access;
  });

/**
 * Ends the connection: starts a new epoch (so in-flight refreshes cannot restore anything), wipes
 * the stored tokens and returns the tokens that were stored (for the best-effort revoke).
 */
export const wipeGoogleHealthConnection = (
  store: GoogleHealthCredentialStore,
): Promise<GoogleHealthStoredTokens | null> =>
  withLock(store, async () => {
    const tokens = await store.loadTokens();
    invalidate(stateFor(store));
    await store.clearTokens();
    return tokens;
  });

const refresh = async (deps: GoogleHealthDeps): Promise<CachedToken> => {
  const state = stateFor(deps.store);
  // Epoch and credentials are read together so they describe the same connection.
  const { epoch, stored, client } = await withLock(deps.store, async () => ({
    epoch: state.epoch,
    stored: await deps.store.loadTokens(),
    client: await deps.store.loadClient(),
  }));
  if (!stored) {
    throw new GoogleHealthError("needs_reconnect");
  }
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
  const cached: CachedToken = {
    accessToken: result.accessToken,
    expiresAtMs: deps.now().getTime() + result.expiresInSeconds * 1000,
  };
  return withLock(deps.store, async () => {
    // Stale: another account was connected or the user disconnected while Google answered.
    assertGoogleHealthConnectionEpoch(deps.store, epoch);
    if (
      next.refreshToken !== stored.refreshToken ||
      granted.join(" ") !== stored.scopes.join(" ")
    ) {
      await deps.store.saveTokens(next);
    }
    state.cache = cached;
    return cached;
  });
};

/** One refresh at a time per store and epoch; concurrent callers await the same promise. */
const serializedRefresh = (deps: GoogleHealthDeps): Promise<CachedToken> => {
  const state = stateFor(deps.store);
  if (state.inFlight && state.inFlight.epoch === state.epoch) {
    return state.inFlight.promise;
  }
  const entry = { epoch: state.epoch, promise: null as unknown as Promise<CachedToken> };
  entry.promise = refresh(deps).finally(() => {
    if (state.inFlight === entry) state.inFlight = null;
  });
  state.inFlight = entry;
  return entry.promise;
};

export const getGoogleHealthAccessToken = async (deps: GoogleHealthDeps): Promise<string> => {
  const cached = stateFor(deps.store).cache;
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
  const state = stateFor(deps.store);
  const cached = state.cache;
  if (cached && cached.accessToken !== rejectedToken && cached.expiresAtMs > deps.now().getTime()) {
    return cached.accessToken;
  }
  state.cache = null;
  return (await serializedRefresh(deps)).accessToken;
};
