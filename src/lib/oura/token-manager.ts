/**
 * Access-token lifecycle for Oura with SINGLE-USE refresh tokens.
 *
 * Invariants (each covered by `token-manager.test.ts`):
 * 1. Refreshes are serialized through one module-level queue, so two concurrent callers (or two
 *    manager instances) never spend the same refresh token; the second caller re-reads the vault
 *    and reuses the token the first one stored.
 * 2. The rotated token pair is persisted BEFORE the new access token is handed out. If it cannot
 *    be stored the old refresh token is already burned, so the connection is dropped
 *    (`token_persist_failed`) instead of continuing with a token nothing can renew.
 * 3. `invalid_grant` clears the stored tokens and raises `needs_reconnect`; it is never retried.
 *    No other failure drops the tokens.
 * 4. Every vault token write (refresh, connect commit, disconnect wipe) goes through the same
 *    queue, so a late refresh can never wipe or overwrite what a reconnect just saved.
 *
 * Connection epoch: a connect and a disconnect each bump a module-level epoch (there is a single
 * Oura connection). A token manager remembers the epoch it was created under and refuses to hand
 * out or use tokens once it has moved (`connection_changed`), so a running fetch stops there.
 */
import { createSerialQueue } from "../serial-queue";
import type { ProviderHttpClient } from "../provider-http";
import type { OuraCredentialStore, OuraTokenSet } from "./credential-store";
import { OuraError } from "./errors";
import { refreshOuraTokens } from "./oauth";

/** Refresh slightly before expiry so a token does not die mid-request. */
export const OURA_TOKEN_EXPIRY_SKEW_MS = 60_000;

const refreshQueue = createSerialQueue();

/** Runs `work` after any in-flight refresh, so a wipe cannot be undone by a late token save. */
export const runAfterOuraRefresh = <T>(work: () => Promise<T>): Promise<T> =>
  refreshQueue.run(work);

let connectionEpoch = 0;

export const getOuraConnectionEpoch = (): number => connectionEpoch;

/** Starts a new epoch: everything that began under the previous connection is now stale. */
export const bumpOuraConnectionEpoch = (): void => {
  connectionEpoch += 1;
};

export const assertOuraConnectionEpoch = (epoch: number): void => {
  if (epoch !== connectionEpoch) throw new OuraError("connection_changed");
};

export interface OuraTokenManagerOptions {
  store: OuraCredentialStore;
  http: ProviderHttpClient;
  now?: () => Date;
}

export interface OuraTokenManager {
  /** A usable access token, refreshing first when the stored one is (nearly) expired. */
  getAccessToken(): Promise<string>;
  /**
   * Call after a 401: refreshes unless another caller already replaced `rejectedAccessToken`.
   */
  refreshAfterRejection(rejectedAccessToken: string): Promise<string>;
  /** Throws `connection_changed` after a connect or disconnect since this manager was created. */
  assertCurrent(): void;
}

export const createOuraTokenManager = (options: OuraTokenManagerOptions): OuraTokenManager => {
  const { store, http } = options;
  const now = options.now ?? (() => new Date());
  const epoch = getOuraConnectionEpoch();
  const assertCurrent = (): void => assertOuraConnectionEpoch(epoch);

  const isFresh = (tokens: OuraTokenSet): boolean =>
    Date.parse(tokens.expiresAt) - OURA_TOKEN_EXPIRY_SKEW_MS > now().getTime();

  const persist = async (tokens: OuraTokenSet): Promise<void> => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await store.saveTokens(tokens);
        return;
      } catch {
        // retry once, then give up below
      }
    }
    // The consumed refresh token is still what the vault holds: drop it so the next call does not
    // spend it again for an `invalid_grant`.
    await store.clearTokens().catch(() => undefined);
    throw new OuraError("token_persist_failed");
  };

  const refreshSerialized = (rejected: string | null): Promise<string> =>
    refreshQueue.run(async () => {
      assertCurrent();
      const current = await store.loadTokens();
      if (!current) throw new OuraError("not_connected");
      // Another caller refreshed while this one waited its turn.
      if (isFresh(current) && current.accessToken !== rejected) return current.accessToken;

      const client = await store.loadClient();
      if (!client) throw new OuraError("not_configured");

      let next: OuraTokenSet;
      try {
        next = await refreshOuraTokens(
          http,
          { ...client, refreshToken: current.refreshToken, scope: current.scope },
          now(),
        );
      } catch (error) {
        if (error instanceof OuraError && error.code === "needs_reconnect") {
          await store.clearTokens().catch(() => undefined);
        }
        throw error;
      }
      // Persist even if the epoch moved meanwhile: a queued disconnect must find (and revoke)
      // the rotated pair, and a queued reconnect overwrites it.
      await persist(next);
      assertCurrent();
      return next.accessToken;
    });

  return {
    async getAccessToken() {
      const tokens = await options.store.loadTokens();
      assertCurrent();
      if (!tokens) throw new OuraError("not_connected");
      if (isFresh(tokens)) return tokens.accessToken;
      return refreshSerialized(null);
    },
    refreshAfterRejection: (rejected) => refreshSerialized(rejected),
    assertCurrent,
  };
};
