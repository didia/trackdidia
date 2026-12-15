/**
 * Public Google Health client API for the sync orchestrator and the Settings UI. Every function
 * takes optional injectable dependencies (`GoogleHealthOptions`) so it is testable without Tauri.
 */
import {
  isHealthLocalDate,
  type HealthDailyRecord,
  type HealthRecordMetricField,
} from "../../domain/health";
import {
  LoopbackAuthorizationError,
  OAUTH_FIXED_PORT,
  type LoopbackAuthorizationResult,
} from "../oauth/loopback-authorization";
import {
  GOOGLE_HEALTH_ACTIVITY_SCOPE,
  GOOGLE_HEALTH_METRICS_SCOPE,
  GOOGLE_HEALTH_REQUESTED_SCOPES,
  GOOGLE_HEALTH_SLEEP_SCOPE,
} from "./constants";
import { fetchGoogleHealthIdentity } from "./api";
import type { GoogleHealthClientCredentials } from "./credentials";
import { resolveGoogleHealthDeps, type GoogleHealthDeps, type GoogleHealthOptions } from "./deps";
import {
  fromLoopbackError,
  forbiddenGroupWarning,
  GoogleHealthError,
  noUsableScopesWarning,
  partialScopesWarning,
  type GoogleHealthWarning,
} from "./errors";
import { fetchDailyRollup, fetchDailyType, fetchSleepSessions } from "./fetch-data";
import {
  buildGoogleHealthRecords,
  mapDailyRollup,
  mapHeartRateVariability,
  mapRestingHeartRate,
  mapSleepSessions,
  type GoogleHealthDayInputs,
} from "./mappers";
import {
  buildGoogleHealthAuthorizationUrl,
  exchangeGoogleHealthCode,
  missingRequestedScopes,
  parseGrantedScopes,
  revokeGoogleHealthToken,
} from "./oauth";
import {
  assertGoogleHealthConnectionEpoch,
  commitGoogleHealthConnection,
  getGoogleHealthAccessToken,
  getGoogleHealthConnectionEpoch,
  wipeGoogleHealthConnection,
} from "./session";

// ---------------------------------------------------------------------------------------------
// Client credentials (entered in Settings, kept in the OS vault)
// ---------------------------------------------------------------------------------------------

export const saveGoogleHealthClientCredentials = async (
  client: GoogleHealthClientCredentials,
  options?: GoogleHealthOptions,
): Promise<void> => {
  if (!client.clientId.trim() || !client.clientSecret.trim()) {
    throw new GoogleHealthError("not_configured");
  }
  await resolveGoogleHealthDeps(options).store.saveClient(client);
};

export interface GoogleHealthCredentialStatus {
  clientConfigured: boolean;
  /** The OAuth client id (not secret); the client secret is never returned. */
  clientId: string;
  hasRefreshToken: boolean;
  grantedScopes: string[];
  missingScopes: string[];
}

export const readGoogleHealthCredentialStatus = async (
  options?: GoogleHealthOptions,
): Promise<GoogleHealthCredentialStatus> => {
  const { store } = resolveGoogleHealthDeps(options);
  const [client, tokens] = await Promise.all([store.loadClient(), store.loadTokens()]);
  const grantedScopes = tokens ? parseGrantedScopes(tokens.scopes.join(" ")) : [];
  return {
    clientConfigured: client !== null,
    clientId: client?.clientId ?? "",
    hasRefreshToken: tokens !== null,
    grantedScopes,
    missingScopes: tokens ? missingRequestedScopes(grantedScopes) : [],
  };
};

// ---------------------------------------------------------------------------------------------
// Connect / disconnect
// ---------------------------------------------------------------------------------------------

export interface GoogleHealthConnectResult {
  accountLabel: string;
  healthUserId: string | null;
  connectedAt: string;
  grantedScopes: string[];
  missingScopes: string[];
  warnings: GoogleHealthWarning[];
}

const accountLabelFor = (healthUserId: string | null): string =>
  healthUserId ? `Google Health (…${healthUserId.slice(-4)})` : "Google Health";

/**
 * Runs the consent flow (browser + fixed-port loopback `http://localhost:47822/oauth/callback`,
 * PKCE, `access_type=offline`, `prompt=consent`), exchanges the code with the client secret,
 * checks the granted scopes, verifies the account with `users.getIdentity`, and only then stores
 * the refresh token in the vault. On a partial grant it connects with the usable subset and
 * returns a `partial_scopes` warning; on zero granted scopes or `ACCOUNT_NOT_LINKED` it throws
 * and stores nothing. A failed first connection also revokes the new grant at Google; a failed
 * *re*connect leaves the existing connection and its grant untouched (see below). A disconnect
 * that arrives while this is still waiting wins: nothing is stored (`connection_changed`).
 */
export const connectGoogleHealth = async (
  options?: GoogleHealthOptions,
): Promise<GoogleHealthConnectResult> => {
  const deps = resolveGoogleHealthDeps(options);
  const epoch = getGoogleHealthConnectionEpoch(deps.store);
  const client = await deps.store.loadClient();
  if (!client) {
    throw new GoogleHealthError("not_configured");
  }

  let authorization: LoopbackAuthorizationResult;
  try {
    authorization = await deps.authorize({
      owner: "google_health",
      fixedPort: OAUTH_FIXED_PORT,
      redirectHost: "localhost",
      usePkce: true,
      buildAuthorizeUrl: ({ redirectUri, state, codeChallenge }) =>
        buildGoogleHealthAuthorizationUrl({
          clientId: client.clientId,
          redirectUri,
          state,
          codeChallenge,
        }),
    });
  } catch (error) {
    throw error instanceof LoopbackAuthorizationError ? fromLoopbackError(error) : error;
  }

  const tokens = await exchangeGoogleHealthCode(deps, client, {
    code: authorization.code,
    redirectUri: authorization.redirectUri,
    codeVerifier: authorization.codeVerifier,
  });
  if (!tokens.refreshToken) {
    throw new GoogleHealthError("token_exchange_failed");
  }
  const refreshToken = tokens.refreshToken;

  try {
    const grantedScopes = parseGrantedScopes(tokens.scope);
    if (grantedScopes.length === 0) {
      throw new GoogleHealthError("no_scopes_granted");
    }
    const identity = await fetchGoogleHealthIdentity(deps, tokens.accessToken);
    const connectedAt = deps.now().toISOString();
    await commitGoogleHealthConnection(
      deps.store,
      {
        refreshToken,
        scopes: grantedScopes,
        tokenType: tokens.tokenType,
        obtainedAt: connectedAt,
      },
      {
        accessToken: tokens.accessToken,
        expiresAtMs: deps.now().getTime() + tokens.expiresInSeconds * 1000,
      },
      epoch,
    );
    const missingScopes = missingRequestedScopes(grantedScopes);
    return {
      accountLabel: accountLabelFor(identity.healthUserId),
      healthUserId: identity.healthUserId,
      connectedAt,
      grantedScopes,
      missingScopes,
      warnings: missingScopes.length > 0 ? [partialScopesWarning(missingScopes)] : [],
    };
  } catch (error) {
    // Nothing was committed. Only a first connection may revoke the new grant: when a connection
    // already exists, Google shares the grant per account and client, so revoking the new
    // refresh token could also kill the working one (same account reauthorized). In that case
    // the new tokens are simply dropped and the stored credentials stay intact.
    let hasExistingConnection = true;
    try {
      hasExistingConnection = (await deps.store.loadTokens()) !== null;
    } catch {
      // Unknown: protect the existing connection.
    }
    if (!hasExistingConnection) {
      await revokeGoogleHealthToken(deps, refreshToken);
    }
    throw error;
  }
};

/**
 * Revokes the grant at Google (best effort) and wipes the stored refresh token and the in-memory
 * access token. The user's own client id/secret are kept unless `forgetClient` is set.
 * Records already stored in SQLite are the caller's concern (`deleteHealthDailyRecords`).
 */
export const disconnectGoogleHealth = async (
  options?: GoogleHealthOptions,
  disconnect: { forgetClient?: boolean } = {},
): Promise<{ revoked: boolean }> => {
  const deps = resolveGoogleHealthDeps(options);
  // The wipe starts a new connection epoch first, so an in-flight refresh can neither restore
  // the tokens nor re-fill the access-token cache afterwards.
  const tokens = await wipeGoogleHealthConnection(deps.store);
  const revoked = tokens ? await revokeGoogleHealthToken(deps, tokens.refreshToken) : false;
  if (disconnect.forgetClient) {
    await deps.store.clearClient();
  }
  return { revoked };
};

// ---------------------------------------------------------------------------------------------
// Fetch
// ---------------------------------------------------------------------------------------------

export interface FetchGoogleHealthParams {
  /** Inclusive local dates `YYYY-MM-DD`. */
  from: string;
  to: string;
  /** Injected clock for `fetchedAt` (defaults to `deps.now()`). */
  now?: Date;
  /** IANA zone, only used when a sleep point carries neither civil time nor a UTC offset. */
  timeZone?: string;
}

export interface FetchGoogleHealthResult {
  records: HealthDailyRecord[];
  /** True when the token is missing/revoked (`invalid_grant`): the caller must reconnect. */
  needsReconnect?: boolean;
  /** UI-safe French messages (partial scopes, refused data groups). */
  warnings?: string[];
  /**
   * Record fields whose data group was not read (scope not granted, refused, or the run stopped):
   * their `null` means "unknown", so the caller must keep what it already stored for them.
   */
  unfetchedFields?: HealthRecordMetricField[];
}

const defaultTimeZone = (): string | undefined => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
};

/**
 * Fetches `[from, to]` and returns one `google_health` record per local day that has data.
 * Token problems resolve with `needsReconnect: true` (never a loop, never a throw); other
 * failures (`account_not_linked`, rate limit, network, ...) throw `GoogleHealthError`. Data
 * groups the user did not grant at consent are skipped with a warning.
 */
export const fetchGoogleHealthDailyRecords = async (
  params: FetchGoogleHealthParams,
  options?: GoogleHealthOptions,
): Promise<FetchGoogleHealthResult> => {
  if (!isHealthLocalDate(params.from) || !isHealthLocalDate(params.to)) {
    throw new RangeError("Invalid Google Health fetch range");
  }
  const deps = resolveGoogleHealthDeps(options);
  if (params.from > params.to) {
    return { records: [] };
  }
  // Everything below belongs to this connection; a connect/disconnect mid-fetch discards it.
  const epoch = getGoogleHealthConnectionEpoch(deps.store);
  const stored = await deps.store.loadTokens();
  if (!stored) {
    return { records: [], needsReconnect: true };
  }
  if (parseGrantedScopes(stored.scopes.join(" ")).length === 0) {
    return { records: [], needsReconnect: true, warnings: [noUsableScopesWarning().message] };
  }
  // Obtain (refresh if needed) the access token BEFORE choosing data groups: a refresh reports
  // the scopes in effect now, which may be fewer than the ones stored at the last sync.
  try {
    await getGoogleHealthAccessToken(deps);
  } catch (error) {
    if (error instanceof GoogleHealthError && error.code === "needs_reconnect") {
      assertGoogleHealthConnectionEpoch(deps.store, epoch);
      return { records: [], needsReconnect: true };
    }
    throw error;
  }

  /** Scopes in effect right now (re-read, since a mid-fetch 401 refresh can change them). */
  const readScopes = async (): Promise<Set<string> | null> => {
    const tokens = await deps.store.loadTokens();
    return tokens ? new Set(parseGrantedScopes(tokens.scopes.join(" "))) : null;
  };

  const warnings: GoogleHealthWarning[] = [];
  const range = { from: params.from, to: params.to };
  const timeZone = params.timeZone ?? defaultTimeZone();
  const inputs: GoogleHealthDayInputs = {};
  const fetchedAt = (): string => (params.now ?? deps.now()).toISOString();
  const fetchedGroups = new Set<string>();
  const unfetched = (): { unfetchedFields?: HealthRecordMetricField[] } => {
    const fields = groups
      .filter((group) => !fetchedGroups.has(group.label))
      .flatMap((group) => group.fields);
    return fields.length > 0 ? { unfetchedFields: fields } : {};
  };

  const finish = (needsReconnect: boolean): FetchGoogleHealthResult => {
    assertGoogleHealthConnectionEpoch(deps.store, epoch);
    return {
      records: buildGoogleHealthRecords(inputs, fetchedAt()),
      ...(needsReconnect ? { needsReconnect: true } : {}),
      ...(warnings.length > 0 ? { warnings: warnings.map((warning) => warning.message) } : {}),
      ...unfetched(),
    };
  };

  const groups: {
    scope: string;
    label: string;
    fields: HealthRecordMetricField[];
    run: () => Promise<void>;
  }[] = [
    {
      scope: GOOGLE_HEALTH_SLEEP_SCOPE,
      label: "sommeil",
      fields: [
        "sleepMinutes",
        "sleepStart",
        "sleepEnd",
        "sleepStages",
        "sleepEfficiency",
        "sourceUpdatedAt",
      ],
      run: async () => {
        inputs.sleep = mapSleepSessions(await fetchSleepSessions(deps, range), {
          ...range,
          timeZone,
        });
      },
    },
    {
      scope: GOOGLE_HEALTH_ACTIVITY_SCOPE,
      label: "pas",
      fields: ["steps"],
      run: async () => {
        inputs.steps = mapDailyRollup(await fetchDailyRollup(deps, "steps", range), "steps", range);
      },
    },
    {
      scope: GOOGLE_HEALTH_ACTIVITY_SCOPE,
      label: "calories totales",
      fields: ["totalCalories"],
      run: async () => {
        inputs.totalCalories = mapDailyRollup(
          await fetchDailyRollup(deps, "total-calories", range),
          "totalCalories",
          range,
        );
      },
    },
    {
      scope: GOOGLE_HEALTH_ACTIVITY_SCOPE,
      label: "calories actives",
      fields: ["activeCalories"],
      run: async () => {
        inputs.activeCalories = mapDailyRollup(
          await fetchDailyRollup(deps, "active-energy-burned", range),
          "activeEnergyBurned",
          range,
        );
      },
    },
    {
      scope: GOOGLE_HEALTH_METRICS_SCOPE,
      label: "fréquence cardiaque au repos",
      fields: ["restingHeartRate"],
      run: async () => {
        inputs.restingHeartRate = mapRestingHeartRate(
          await fetchDailyType(deps, "daily-resting-heart-rate", range),
          range,
        );
      },
    },
    {
      scope: GOOGLE_HEALTH_METRICS_SCOPE,
      label: "variabilité cardiaque",
      fields: ["hrvMs"],
      run: async () => {
        inputs.hrvMs = mapHeartRateVariability(
          await fetchDailyType(deps, "daily-heart-rate-variability", range),
          range,
        );
      },
    },
  ];

  let lastScopes: Set<string> | null = null;
  try {
    for (const group of groups) {
      lastScopes = await readScopes();
      if (!lastScopes || lastScopes.size === 0) {
        // The grant disappeared (mid-fetch refresh reported no usable scope): reconnect.
        assertGoogleHealthConnectionEpoch(deps.store, epoch);
        return {
          records: buildGoogleHealthRecords(inputs, fetchedAt()),
          needsReconnect: true,
          warnings: [noUsableScopesWarning().message],
          ...unfetched(),
        };
      }
      if (!lastScopes.has(group.scope)) continue;
      try {
        await group.run();
        fetchedGroups.add(group.label);
      } catch (error) {
        if (error instanceof GoogleHealthError && error.code === "forbidden") {
          // A scope removed by a mid-group refresh is reported as missing, not as refused.
          const now = await readScopes();
          lastScopes = now;
          if (now?.has(group.scope)) warnings.push(forbiddenGroupWarning(group.label));
          continue;
        }
        throw error;
      }
    }
  } catch (error) {
    if (error instanceof GoogleHealthError && error.code === "needs_reconnect") {
      warnings.unshift(...partialWarnings(lastScopes));
      return finish(true);
    }
    throw error;
  }

  lastScopes = (await readScopes()) ?? lastScopes;
  warnings.unshift(...partialWarnings(lastScopes));
  return finish(false);
};

const partialWarnings = (granted: Set<string> | null): GoogleHealthWarning[] => {
  if (!granted) return [];
  const missing = GOOGLE_HEALTH_REQUESTED_SCOPES.filter((scope) => !granted.has(scope));
  return missing.length > 0 ? [partialScopesWarning([...missing])] : [];
};

export type { GoogleHealthDeps };
