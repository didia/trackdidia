/**
 * The seam between the orchestrator and the provider clients. The orchestrator only knows
 * `HealthProvider`; tests pass fakes, production uses `createHealthProviders()` which wires the
 * Oura, Google Health and RENPHO clients (and, through their own deps, the OS vault and Rust HTTP).
 */
import type { HealthDailyRecord, HealthRecordMetricField, HealthSource } from "../../domain/health";
import {
  connectGoogleHealth,
  describeGoogleHealthError,
  disconnectGoogleHealth,
  fetchGoogleHealthDailyRecords,
  isGoogleHealthError,
  saveGoogleHealthClientCredentials,
  type GoogleHealthOptions,
} from "../google-health";
import { LoopbackAuthorizationError } from "../oauth/loopback-authorization";
import {
  connectOura,
  createVaultOuraCredentialStore,
  describeOuraError,
  disconnectOura,
  fetchOuraDailyRecords,
  isOuraError,
  type OuraDeps,
} from "../oura";
import {
  connectRenpho,
  createVaultRenphoCredentialStore,
  describeRenphoError,
  disconnectRenpho,
  fetchRenphoDailyRecords,
  isRenphoError,
  type RenphoDeps,
} from "../renpho";

/** An OAuth client id and secret; for RENPHO, the account's e-mail and password. */
export interface HealthClientCredentials {
  clientId: string;
  clientSecret: string;
  /** RENPHO only: the friend to read when the account is a secondary one, else `null`. */
  readAccount?: string | null;
}

/** Non-fatal provider detail shown next to a successful connect (for example partial scopes). */
export interface HealthSourceWarning {
  /** Provider-specific machine code, for example `partial_scopes`. */
  code: string;
  /** UI-safe French message. */
  message: string;
  missingScopes?: string[];
}

export interface HealthProviderConnectResult {
  accountLabel: string;
  connectedAt: string;
  warnings: HealthSourceWarning[];
  /**
   * For a grant that `connect` did not store yet (RENPHO): the orchestrator calls this in turn with
   * the syncs, before it writes the connection row. `forgetStoredData` deletes this source's days,
   * for a grant that reads someone else.
   */
  commit?: (forgetStoredData: () => Promise<void>) => Promise<void>;
}

export interface HealthProviderFetchResult {
  records: HealthDailyRecord[];
  needsReconnect?: boolean;
  /** UI-safe French messages (partial scopes, refused data groups). */
  warnings?: string[];
  /** Fields this fetch did not read: stored values are kept for them. */
  unfetchedFields?: readonly HealthRecordMetricField[];
  /** Every day of the range that has data is in `records`: a stored day that is not was deleted. */
  complete?: boolean;
}

export interface HealthProvider {
  readonly source: HealthSource;
  /** The first import takes all the history instead of the last `HEALTH_BACKFILL_DAYS` days. */
  readonly importsFullHistory?: boolean;
  /** Persists the user's own OAuth client id/secret in the credential vault. */
  saveClientCredentials(client: HealthClientCredentials): Promise<void>;
  /** Runs the whole consent flow and stores the grant, unless it returns `commit`. Typed errors. */
  connect(): Promise<HealthProviderConnectResult>;
  /** Revokes (best effort) and wipes stored tokens. Does not touch SQLite. */
  disconnect(options?: { forgetClient?: boolean }): Promise<unknown>;
  fetchDailyRecords(
    range: { from: string; to: string },
    now: Date,
  ): Promise<HealthProviderFetchResult>;
  /** UI-safe French message for a thrown value; never contains a secret. */
  describeError(error: unknown): string;
  /** Machine code of a thrown value when the provider typed it (for UI branching). */
  errorCode(error: unknown): string | null;
}

export type HealthProviders = Record<HealthSource, HealthProvider>;

export interface HealthProviderOptions {
  oura?: OuraDeps;
  googleHealth?: GoogleHealthOptions;
  renpho?: RenphoDeps;
}

export const createOuraHealthProvider = (deps: OuraDeps = {}): HealthProvider => {
  // One store for save/connect/fetch so a test (or the vault default) is consistent.
  const store = deps.store ?? createVaultOuraCredentialStore();
  const shared: OuraDeps = { ...deps, store };
  return {
    source: "oura",
    saveClientCredentials: (client) => store.saveClient(client),
    connect: async () => {
      const info = await connectOura(shared);
      return {
        accountLabel: info.accountLabel,
        connectedAt: info.connectedAt ?? (deps.now ?? (() => new Date()))().toISOString(),
        warnings: [],
      };
    },
    disconnect: (options) =>
      disconnectOura({ ...shared, forgetClientCredentials: options?.forgetClient }),
    fetchDailyRecords: (range, now) =>
      fetchOuraDailyRecords({ ...shared, ...range, now: () => now }),
    describeError: describeOuraError,
    errorCode: (error) =>
      isOuraError(error)
        ? error.code
        : error instanceof LoopbackAuthorizationError
          ? error.code
          : null,
  };
};

export const createGoogleHealthProvider = (options: GoogleHealthOptions = {}): HealthProvider => ({
  source: "google_health",
  saveClientCredentials: (client) => saveGoogleHealthClientCredentials(client, options),
  connect: async () => {
    const result = await connectGoogleHealth(options);
    return {
      accountLabel: result.accountLabel,
      connectedAt: result.connectedAt,
      warnings: result.warnings.map((warning) => ({
        code: warning.code,
        message: warning.message,
        ...(warning.missingScopes ? { missingScopes: warning.missingScopes } : {}),
      })),
    };
  },
  disconnect: (disconnectOptions) =>
    disconnectGoogleHealth(options, { forgetClient: disconnectOptions?.forgetClient }),
  fetchDailyRecords: (range, now) => fetchGoogleHealthDailyRecords({ ...range, now }, options),
  describeError: describeGoogleHealthError,
  errorCode: (error) => (isGoogleHealthError(error) ? error.code : null),
});

export const createRenphoHealthProvider = (deps: RenphoDeps = {}): HealthProvider => {
  const store = deps.store ?? createVaultRenphoCredentialStore();
  const shared: RenphoDeps = { ...deps, store };
  return {
    source: "renpho",
    importsFullHistory: true,
    saveClientCredentials: ({ clientId, clientSecret, readAccount }) =>
      store.saveClient({
        email: clientId,
        password: clientSecret,
        readAccount: readAccount || null,
      }),
    connect: async () => {
      const { accountLabel, connectedAt, commit } = await connectRenpho(shared);
      return { accountLabel, connectedAt, warnings: [], commit };
    },
    disconnect: (options) => disconnectRenpho({ ...shared, ...options }),
    fetchDailyRecords: async (range, now) => ({
      ...(await fetchRenphoDailyRecords({ ...shared, ...range, now: () => now })),
      complete: true,
    }),
    describeError: describeRenphoError,
    errorCode: (error) => (isRenphoError(error) ? error.code : null),
  };
};

export const createHealthProviders = (options: HealthProviderOptions = {}): HealthProviders => ({
  oura: createOuraHealthProvider(options.oura),
  google_health: createGoogleHealthProvider(options.googleHealth),
  renpho: createRenphoHealthProvider(options.renpho),
});
