/**
 * Public Oura operations for the health sync orchestrator (slice 5) and Settings (slice 6):
 * connect, disconnect and fetch normalized daily records. Every dependency is injectable; the
 * defaults are the OS credential vault, the Rust HTTP command and the system clock.
 */
import type { HealthConnection, HealthDailyRecord } from "../../domain/health";
import { addDays } from "../date";
import {
  OAUTH_FIXED_PORT,
  OAUTH_LOCALHOST_REDIRECT_URI,
  runLoopbackAuthorization,
} from "../oauth/loopback-authorization";
import { maskEmailAddress } from "../oauth/shared";
import type { ProviderHttpClient } from "../provider-http";
import { createOuraApiClient, type OuraApiClient } from "./api-client";
import { createVaultOuraCredentialStore, type OuraCredentialStore } from "./credential-store";
import { OuraError, ouraErrorNeedsReconnect } from "./errors";
import { mapOuraAccountEmail, mapOuraToDailyRecords } from "./mappers";
import {
  buildOuraAuthorizeUrl,
  exchangeOuraAuthorizationCode,
  revokeOuraAccessToken,
} from "./oauth";
import { createOuraTokenManager, runAfterOuraRefresh } from "./token-manager";
import { createOuraHttpClient } from "./transport";

export interface OuraDeps {
  /** Defaults to the OS credential vault. */
  store?: OuraCredentialStore;
  /** Defaults to the Rust `provider_http_request` transport. */
  http?: ProviderHttpClient;
  /** Defaults to `() => new Date()`. */
  now?: () => Date;
  /** Test seam for 429 backoff. */
  sleep?: (ms: number) => Promise<void>;
  /** Test seam for the browser step. */
  authorize?: typeof runLoopbackAuthorization;
}

const resolve = (deps: OuraDeps) => {
  const store = deps.store ?? createVaultOuraCredentialStore();
  const http = deps.http ?? createOuraHttpClient();
  const now = deps.now ?? (() => new Date());
  const tokens = createOuraTokenManager({ store, http, now });
  const api: OuraApiClient = createOuraApiClient({ http, tokens, sleep: deps.sleep });
  return { store, http, now, api };
};

/** What the orchestrator merges into the stored `HealthConnection` after a successful connect. */
export type OuraConnectionInfo = Pick<
  HealthConnection,
  "source" | "connected" | "accountLabel" | "connectedAt" | "needsReconnect" | "lastError"
>;

const DEFAULT_ACCOUNT_LABEL = "Oura";

/**
 * Runs the OAuth flow (system browser + loopback on `OAUTH_LOCALHOST_REDIRECT_URI`), stores the
 * tokens in the vault, and reads an account label (masked e-mail) when the scope allows it.
 * Throws `OuraError` / `LoopbackAuthorizationError`; see `describeOuraError`.
 */
export const connectOura = async (deps: OuraDeps = {}): Promise<OuraConnectionInfo> => {
  const { store, http, now, api } = resolve(deps);
  const client = await store.loadClient();
  if (!client) throw new OuraError("not_configured");

  const authorize = deps.authorize ?? runLoopbackAuthorization;
  const authorization = await authorize({
    owner: "oura",
    fixedPort: OAUTH_FIXED_PORT,
    redirectHost: "localhost",
    usePkce: true,
    buildAuthorizeUrl: ({ state, codeChallenge }) =>
      buildOuraAuthorizeUrl({
        clientId: client.clientId,
        redirectUri: OAUTH_LOCALHOST_REDIRECT_URI,
        state,
        codeChallenge,
      }),
  });

  const tokens = await exchangeOuraAuthorizationCode(
    http,
    {
      ...client,
      code: authorization.code,
      redirectUri: authorization.redirectUri,
      codeVerifier: authorization.codeVerifier,
    },
    now(),
  );
  await store.saveTokens(tokens);

  let accountLabel = DEFAULT_ACCOUNT_LABEL;
  try {
    const email = mapOuraAccountEmail(await api.getPersonalInfo());
    if (email) accountLabel = maskEmailAddress(email);
  } catch {
    // The label is cosmetic: a missing scope or a transient error must not fail the connection.
  }

  return {
    source: "oura",
    connected: true,
    accountLabel,
    connectedAt: now().toISOString(),
    needsReconnect: false,
    lastError: null,
  };
};

/**
 * Revokes the access token at Oura (best effort) and wipes the stored tokens. The client id and
 * secret are kept so reconnecting is one click, unless `forgetClientCredentials` is set. Local
 * records are not touched here (the caller deletes them with `deleteHealthDailyRecords`).
 */
export const disconnectOura = async (
  options: OuraDeps & { forgetClientCredentials?: boolean } = {},
): Promise<{ revoked: boolean }> => {
  const { store, http } = resolve(options);
  let revoked = false;
  const tokens = await store.loadTokens().catch(() => null);
  if (tokens) revoked = await revokeOuraAccessToken(http, tokens.accessToken);
  await runAfterOuraRefresh(() => store.clearTokens());
  if (options.forgetClientCredentials) await store.clearClient();
  return { revoked };
};

export interface FetchOuraDailyRecordsInput extends OuraDeps {
  /** First day, local `YYYY-MM-DD`. */
  from: string;
  /** Last day (inclusive), local `YYYY-MM-DD`. */
  to: string;
}

export interface FetchOuraDailyRecordsResult {
  records: HealthDailyRecord[];
  /** The user must reconnect (dead refresh token, no tokens, withdrawn access, bad client). */
  needsReconnect?: boolean;
}

/**
 * Reads the four collections for `[from, to]` and maps them to one record per day. Reconnect-class
 * failures return `{ records: [], needsReconnect: true }`; other failures (rate limit, network,
 * 403, missing client credentials, vault) throw a typed `OuraError`.
 */
export const fetchOuraDailyRecords = async (
  input: FetchOuraDailyRecordsInput,
): Promise<FetchOuraDailyRecordsResult> => {
  const { api, now } = resolve(input);
  // The sleep endpoint treats `end_date` as exclusive in practice, so ask one day further and
  // filter on Oura's own `day` locally.
  const range = { startDate: input.from, endDate: addDays(input.to, 1) };
  try {
    const dailySleep = await api.getCollection("daily_sleep", range);
    const sleep = await api.getCollection("sleep", range);
    const dailyReadiness = await api.getCollection("daily_readiness", range);
    const dailyActivity = await api.getCollection("daily_activity", range);
    return {
      records: mapOuraToDailyRecords(
        { dailySleep, sleep, dailyReadiness, dailyActivity },
        { from: input.from, to: input.to, fetchedAt: now().toISOString() },
      ),
    };
  } catch (error) {
    if (ouraErrorNeedsReconnect(error)) {
      return { records: [], needsReconnect: true };
    }
    throw error;
  }
};
