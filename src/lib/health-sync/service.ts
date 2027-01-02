/**
 * Health sync orchestrator (no React): fetches Oura / Google Health / RENPHO daily records into the
 * repository, and manages connect / disconnect / enable for the Settings screen.
 *
 * Concurrency: all writers for one repository (a sync run, connect's row write, disconnect,
 * enable/disable) go through one serial queue, so a disconnect can never be followed by a late
 * upsert of the run that was in flight, and a reconnect is never overwritten by a stale run. A sync
 * is also single-flight: while one is queued or running, an equivalent call joins it (same promise).
 * A forced call that arrives behind a non-forced run waits for it and then runs forced.
 *
 * Nothing here throws into the caller for a provider or storage failure; failures land in the
 * connection row (`lastError`, `lastSyncStatus`, `needsReconnect`) and in the returned summary.
 */
import {
  defaultHealthConnection,
  emptyHealthDailyRecord,
  HEALTH_FULL_HISTORY_FROM,
  HEALTH_SOURCES,
  preserveHealthFields,
  type HealthConnection,
  type HealthDailyRecord,
  type HealthSource,
} from "../../domain/health";
import { toLocalDateString } from "../date";
import { logDebug } from "../debug";
import { createSerialQueue } from "../serial-queue";
import type { AppRepository } from "../storage/repository";
import { HEALTH_MIN_AUTO_SYNC_INTERVAL_MS } from "./constants";
import {
  createHealthProviders,
  type HealthClientCredentials,
  type HealthProvider,
  type HealthProviders,
  type HealthSourceWarning,
} from "./providers";
import {
  computeFullHistoryWindow,
  computeHealthSyncWindow,
  type HealthSyncWindow,
  isHealthAutoSyncDue,
} from "./windows";

// ---------------------------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------------------------

export type HealthSyncSkipReason = "disabled" | "not_connected" | "needs_reconnect" | "throttled";

export interface HealthSourceSyncResult {
  source: HealthSource;
  /**
   * `synced`: fetched and stored. `skipped`: not attempted (`skipReason`). `needs_reconnect`: the
   * provider says the user must reconnect. `failed`: any other error.
   */
  status: "synced" | "skipped" | "needs_reconnect" | "failed";
  skipReason?: HealthSyncSkipReason;
  /** The fetched window (local dates); `null` when skipped. */
  from: string | null;
  to: string | null;
  /** Records the provider returned and that were written (0 for a `needs_reconnect` run). */
  recordCount: number;
  /** True when stored data differs from before (a new day or a changed value). */
  changed: boolean;
  /** UI-safe French provider warnings (partial scopes, refused data groups). */
  warnings: string[];
  /** UI-safe French message, also stored as `lastError`; `null` on success and skips. */
  error: string | null;
}

export interface HealthSyncSummary {
  startedAt: string;
  finishedAt: string;
  forced: boolean;
  results: HealthSourceSyncResult[];
  /** True when any source's stored data changed: views that show health data should reload. */
  changed: boolean;
}

export interface SyncHealthSourcesOptions {
  repository: AppRepository;
  /** Injectable provider clients; defaults to the real clients. */
  providers?: HealthProviders;
  now?: () => Date;
  /** Manual run: bypasses the automatic minimum interval. Never overrides `needsReconnect`. */
  force?: boolean;
  /** Restrict the run to these sources (default: all). */
  sources?: readonly HealthSource[];
  /** Test seam; defaults to `HEALTH_MIN_AUTO_SYNC_INTERVAL_MS`. */
  minIntervalMs?: number;
}

export const HEALTH_NEEDS_RECONNECT_MESSAGE =
  "Reconnexion nécessaire : l'accès accordé a expiré ou a été révoqué.";
export const HEALTH_STORAGE_ERROR_MESSAGE =
  "Les données de santé n'ont pas pu être enregistrées localement.";

// ---------------------------------------------------------------------------------------------
// Per-repository serialization and single-flight
// ---------------------------------------------------------------------------------------------

interface PendingRun {
  promise: Promise<HealthSyncSummary>;
  force: boolean;
  sources: ReadonlySet<HealthSource>;
}

interface RepositoryState {
  queue: ReturnType<typeof createSerialQueue>;
  pending: PendingRun | null;
  /** Disconnects requested per source, so a connect that was still waiting can step aside. */
  disconnects: Record<HealthSource, number>;
}

const states = new WeakMap<AppRepository, RepositoryState>();

const stateFor = (repository: AppRepository): RepositoryState => {
  let state = states.get(repository);
  if (!state) {
    state = {
      queue: createSerialQueue(),
      pending: null,
      disconnects: { oura: 0, google_health: 0, renpho: 0 },
    };
    states.set(repository, state);
  }
  return state;
};

// ---------------------------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------------------------

const comparable = (record: HealthDailyRecord): string => {
  const { fetchedAt: _fetchedAt, ...rest } = record;
  return JSON.stringify(rest);
};

const anyRecordChanged = (
  existing: readonly HealthDailyRecord[],
  incoming: readonly HealthDailyRecord[],
): boolean => {
  const byDate = new Map(existing.map((record) => [record.date, comparable(record)]));
  return incoming.some((record) => byDate.get(record.date) !== comparable(record));
};

const syncWindow = async (
  repository: AppRepository,
  provider: HealthProvider,
  connection: HealthConnection,
  now: Date,
): Promise<HealthSyncWindow> => {
  if (!provider.importsFullHistory) return computeHealthSyncWindow(connection, now);
  const stored = await repository.listHealthDailyRecords({
    from: HEALTH_FULL_HISTORY_FROM,
    to: toLocalDateString(now),
    source: provider.source,
  });
  return computeFullHistoryWindow(connection, stored[stored.length - 1]?.date ?? null, now);
};

/**
 * After a complete fetch: an empty row for each stored day the provider no longer has, so a value
 * deleted at the source does not stay here. A fetch that returned nothing at all clears nothing: that
 * looks more like a hiccup of the provider than like a history deleted by hand.
 */
const clearedDays = (
  existing: readonly HealthDailyRecord[],
  incoming: readonly HealthDailyRecord[],
  stamp: string,
): HealthDailyRecord[] => {
  if (incoming.length === 0) return [];
  const returned = new Set(incoming.map((record) => record.date));
  return existing
    .filter((record) => !returned.has(record.date))
    .map((record) => emptyHealthDailyRecord(record.source, record.date, stamp));
};

const skipped = (
  source: HealthSource,
  skipReason: HealthSyncSkipReason,
): HealthSourceSyncResult => ({
  source,
  status: "skipped",
  skipReason,
  from: null,
  to: null,
  recordCount: 0,
  changed: false,
  warnings: [],
  error: null,
});

/** Writes the sync outcome onto the freshest row so concurrent settings changes are not lost. */
const saveSyncOutcome = async (
  repository: AppRepository,
  source: HealthSource,
  stamp: string,
  outcome: Pick<HealthConnection, "lastSyncStatus" | "lastError" | "needsReconnect">,
): Promise<void> => {
  const fresh = await repository.getHealthConnection(source);
  await repository.saveHealthConnection({
    ...fresh,
    ...outcome,
    lastSyncAt: stamp,
    updatedAt: stamp,
  });
};

const syncOneSource = async (
  repository: AppRepository,
  provider: HealthProvider,
  source: HealthSource,
  now: Date,
  force: boolean,
  minIntervalMs: number,
): Promise<HealthSourceSyncResult> => {
  const connection = await repository.getHealthConnection(source);
  if (!connection.enabled) return skipped(source, "disabled");
  if (!connection.connected) return skipped(source, "not_connected");
  if (connection.needsReconnect) return skipped(source, "needs_reconnect");
  if (!force && !isHealthAutoSyncDue(connection, now, minIntervalMs)) {
    return skipped(source, "throttled");
  }

  const stamp = now.toISOString();
  const window = await syncWindow(repository, provider, connection, now);
  const base = { source, from: window.from, to: window.to };

  let fetched: Awaited<ReturnType<HealthProvider["fetchDailyRecords"]>>;
  try {
    fetched = await provider.fetchDailyRecords(window, now);
  } catch (error) {
    const message = provider.describeError(error);
    logDebug("error", "health.sync", "Echec de la lecture sante", {
      source,
      code: provider.errorCode(error),
    });
    await saveSyncOutcome(repository, source, stamp, {
      lastSyncStatus: "error",
      lastError: message,
      needsReconnect: false,
    });
    return {
      ...base,
      status: "failed",
      recordCount: 0,
      changed: false,
      warnings: [],
      error: message,
    };
  }

  // One consistent stamp for the run; the source is forced so a provider bug cannot write the
  // other source's rows. A run that ends in `needsReconnect` is partial and an upsert replaces
  // whole days, so nothing of it is written (reconnecting backfills the full window).
  let records = fetched.needsReconnect
    ? []
    : fetched.records.map((record) => ({ ...record, source, fetchedAt: stamp }));
  const warnings = fetched.warnings ?? [];
  let changed = false;
  try {
    if (records.length > 0) {
      const existing = await repository.listHealthDailyRecords({
        from: window.from,
        to: window.to,
        source,
      });
      const unfetched = fetched.unfetchedFields ?? [];
      if (unfetched.length > 0) {
        const stored = new Map(existing.map((record) => [record.date, record]));
        records = records.map((record) =>
          preserveHealthFields(stored.get(record.date), record, unfetched),
        );
      }
      const written = fetched.complete
        ? [...records, ...clearedDays(existing, records, stamp)]
        : records;
      changed = anyRecordChanged(existing, written);
      await repository.upsertHealthDailyRecords(written);
    }
  } catch {
    await saveSyncOutcome(repository, source, stamp, {
      lastSyncStatus: "error",
      lastError: HEALTH_STORAGE_ERROR_MESSAGE,
      needsReconnect: false,
    });
    return {
      ...base,
      status: "failed",
      recordCount: 0,
      changed: false,
      warnings,
      error: HEALTH_STORAGE_ERROR_MESSAGE,
    };
  }

  if (fetched.needsReconnect) {
    await saveSyncOutcome(repository, source, stamp, {
      lastSyncStatus: "error",
      lastError: HEALTH_NEEDS_RECONNECT_MESSAGE,
      needsReconnect: true,
    });
    return {
      ...base,
      status: "needs_reconnect",
      recordCount: 0,
      changed: false,
      warnings,
      error: HEALTH_NEEDS_RECONNECT_MESSAGE,
    };
  }

  await saveSyncOutcome(repository, source, stamp, {
    lastSyncStatus: "ok",
    lastError: null,
    needsReconnect: false,
  });
  return {
    ...base,
    status: "synced",
    recordCount: records.length,
    changed,
    warnings,
    error: null,
  };
};

const executeSync = async (options: SyncHealthSourcesOptions): Promise<HealthSyncSummary> => {
  const now = options.now ?? (() => new Date());
  const startedAt = now();
  const force = options.force === true;
  const providers = options.providers ?? createHealthProviders();
  const minIntervalMs = options.minIntervalMs ?? HEALTH_MIN_AUTO_SYNC_INTERVAL_MS;
  const sources = options.sources ?? HEALTH_SOURCES;

  const results: HealthSourceSyncResult[] = [];
  // Sequential on purpose: the providers share the single loopback/vault resources and a
  // failure of one must not interleave with the other's connection write.
  for (const source of HEALTH_SOURCES) {
    if (!sources.includes(source)) continue;
    try {
      results.push(
        await syncOneSource(
          options.repository,
          providers[source],
          source,
          startedAt,
          force,
          minIntervalMs,
        ),
      );
    } catch {
      // Storage failed even for the bookkeeping; never throw into the UI.
      logDebug("error", "health.sync", "Echec de la synchronisation sante", { source });
      results.push({
        source,
        status: "failed",
        from: null,
        to: null,
        recordCount: 0,
        changed: false,
        warnings: [],
        error: HEALTH_STORAGE_ERROR_MESSAGE,
      });
    }
  }
  return {
    startedAt: startedAt.toISOString(),
    finishedAt: now().toISOString(),
    forced: force,
    results,
    changed: results.some((result) => result.changed),
  };
};

/**
 * Syncs every source that is `enabled && connected && !needsReconnect` (see the module comment for
 * the single-flight rules). Windows: `computeHealthSyncWindow`. Automatic runs (no `force`) skip a
 * source whose last attempt is younger than the minimum interval. Never rejects.
 */
export const syncHealthSources = (
  options: SyncHealthSourcesOptions,
): Promise<HealthSyncSummary> => {
  const state = stateFor(options.repository);
  const force = options.force === true;
  const requested = new Set<HealthSource>(options.sources ?? HEALTH_SOURCES);

  const pending = state.pending;
  if (pending && (pending.force || !force) && [...requested].every((s) => pending.sources.has(s))) {
    return pending.promise;
  }

  const entry: PendingRun = {
    force,
    sources: requested,
    promise: undefined as unknown as Promise<HealthSyncSummary>,
  };
  entry.promise = state.queue
    .run(() => executeSync(options))
    .finally(() => {
      if (state.pending === entry) state.pending = null;
    });
  state.pending = entry;
  return entry.promise;
};

// ---------------------------------------------------------------------------------------------
// Connection management
// ---------------------------------------------------------------------------------------------

export interface HealthSourceDeps {
  repository: AppRepository;
  providers?: HealthProviders;
  now?: () => Date;
  /** Test seam; defaults to `HEALTH_MIN_AUTO_SYNC_INTERVAL_MS`. */
  minIntervalMs?: number;
}

export interface ConnectHealthSourceInput {
  /** New OAuth client id/secret to save first. Omit both to reuse the ones already in the vault. */
  clientId?: string;
  clientSecret?: string;
  /** RENPHO only: the account to read through a secondary one (see `HealthClientCredentials`). */
  readAccount?: string | null;
}

export interface ConnectHealthSourceOptions extends HealthSourceDeps {
  /** Run a forced backfill sync right after connecting (default true). */
  syncAfterConnect?: boolean;
}

export type ConnectHealthSourceResult =
  | {
      ok: true;
      connection: HealthConnection;
      /** Provider-specific non-fatal details, for example Google `partial_scopes`. */
      warnings: HealthSourceWarning[];
      /** The backfill sync, or `null` when `syncAfterConnect` is false. */
      sync: HealthSyncSummary | null;
    }
  | {
      ok: false;
      /** Provider error code (`account_not_linked`, `access_denied`, `not_configured`, ...) or `null`. */
      code: string | null;
      /** UI-safe French message. */
      message: string;
    };

const MISSING_CLIENT_MESSAGE = "Renseignez l'identifiant client et le secret client.";
const MISSING_ACCOUNT_MESSAGE = "Entre l'e-mail et le mot de passe du compte RENPHO.";
const DISCONNECTED_MEANWHILE_MESSAGE =
  "La source a été déconnectée pendant l'autorisation. Reconnectez-la si besoin.";

export const connectHealthSource = async (
  source: HealthSource,
  input: ConnectHealthSourceInput,
  options: ConnectHealthSourceOptions,
): Promise<ConnectHealthSourceResult> => {
  const { repository } = options;
  const now = options.now ?? (() => new Date());
  const provider = (options.providers ?? createHealthProviders())[source];
  const state = stateFor(repository);
  const disconnectsAtStart = state.disconnects[source];

  try {
    const clientId = input.clientId?.trim() ?? "";
    // A password may begin or end with a space; a client secret never does.
    const clientSecret =
      (source === "renpho" ? input.clientSecret : input.clientSecret?.trim()) ?? "";
    // Only a fully omitted pair reuses the vault: two emptied fields are a missing pair.
    if (input.clientId !== undefined || input.clientSecret !== undefined) {
      if (!clientId || !clientSecret) {
        return {
          ok: false,
          code: "not_configured",
          message: source === "renpho" ? MISSING_ACCOUNT_MESSAGE : MISSING_CLIENT_MESSAGE,
        };
      }
      await provider.saveClientCredentials({
        clientId,
        clientSecret,
        ...(input.readAccount === undefined
          ? {}
          : { readAccount: input.readAccount?.trim() || null }),
      } satisfies HealthClientCredentials);
    }

    // The browser consent step can take minutes: it runs outside the queue so syncs are not held.
    const connected = await provider.connect();

    let superseded = false;
    await state.queue.run(async () => {
      // A disconnect queued ahead of this write has already wiped the new tokens.
      if (state.disconnects[source] !== disconnectsAtStart) {
        superseded = true;
        return;
      }
      // A failure here stores no new grant, so there is none to undo.
      await connected.commit?.(() => repository.deleteHealthDailyRecords(source));
      try {
        const stamp = now().toISOString();
        const fresh = await repository.getHealthConnection(source);
        await repository.saveHealthConnection({
          ...fresh,
          enabled: true,
          connected: true,
          accountLabel: connected.accountLabel,
          connectedAt: connected.connectedAt,
          needsReconnect: false,
          lastError: null,
          // A new grant starts over: backfill window, and the automatic throttle must not apply.
          lastSyncAt: null,
          lastSyncStatus: "never",
          updatedAt: stamp,
        });
      } catch (error) {
        // Tokens are stored but the row is not: undo so no hidden grant lingers.
        await provider.disconnect().catch(() => undefined);
        throw error;
      }
    });
    if (superseded) {
      return { ok: false, code: "connection_changed", message: DISCONNECTED_MEANWHILE_MESSAGE };
    }

    const sync =
      options.syncAfterConnect === false
        ? null
        : await syncHealthSources({
            repository,
            providers: options.providers,
            now: options.now,
            force: true,
            sources: [source],
            minIntervalMs: options.minIntervalMs,
          });
    return {
      ok: true,
      connection: await repository.getHealthConnection(source),
      warnings: connected.warnings,
      sync,
    };
  } catch (error) {
    const code = provider.errorCode(error);
    // The code only: an untyped error could carry provider text.
    logDebug("error", "health.connect", "Echec de la connexion sante", { source, code });
    return { ok: false, code, message: provider.describeError(error) };
  }
};

export type DisconnectHealthSourceResult = { ok: true } | { ok: false; message: string };

export const disconnectHealthSource = async (
  source: HealthSource,
  options: HealthSourceDeps & { forgetClient?: boolean },
): Promise<DisconnectHealthSourceResult> => {
  const { repository } = options;
  const now = options.now ?? (() => new Date());
  const provider = (options.providers ?? createHealthProviders())[source];
  try {
    // Queued behind any running sync, so its upsert cannot land after the delete below.
    const state = stateFor(repository);
    state.disconnects[source] += 1;
    await state.queue.run(async () => {
      await provider.disconnect({ forgetClient: options.forgetClient });
      await repository.deleteHealthDailyRecords(source);
      await repository.saveHealthConnection({
        ...defaultHealthConnection(source),
        updatedAt: now().toISOString(),
      });
    });
    return { ok: true };
  } catch (error) {
    return { ok: false, message: provider.describeError(error) };
  }
};

export const setHealthSourceEnabled = (
  source: HealthSource,
  enabled: boolean,
  options: Pick<HealthSourceDeps, "repository" | "now">,
): Promise<HealthConnection> => {
  const { repository } = options;
  const now = options.now ?? (() => new Date());
  return stateFor(repository).queue.run(async () => {
    const fresh = await repository.getHealthConnection(source);
    return repository.saveHealthConnection({
      ...fresh,
      enabled,
      updatedAt: now().toISOString(),
    });
  });
};
