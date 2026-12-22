/**
 * Connects, refreshes and disconnects the busy-times reading. The refresh token stays in the OS
 * vault; what is kept in settings is the ranges of the next 14 days, on this device only.
 */
import { BUSY_DAYS, BUSY_FRESH_MINUTES, type BusyTimesSettings } from "../../domain/busy";
import {
  deleteCalendarVaultSecret,
  loadCalendarVaultSecret,
  storeCalendarVaultSecret,
} from "../calendar/vault";
import {
  exchangeGmailAuthorizationCode,
  parseProviderCredentials,
  refreshGmailAccessToken,
  serializeProviderCredentials,
} from "../oauth/google-oauth";
import {
  LoopbackAuthorizationError,
  runLoopbackAuthorization,
} from "../oauth/loopback-authorization";
import { createTauriHttpClient, type ProviderHttpClient } from "../provider-http";
import type { AppRepository } from "../storage/repository";
import { clearCachedAccessToken, getCachedAccessToken, setCachedAccessToken } from "../token-cache";
import { buildFreeBusyAuthorizationUrl, FreeBusyError, queryFreeBusy } from "./freebusy";

const VAULT_KIND = "calendar_freebusy";
const TOKEN_CACHE_KEY = "busy-times";

export interface BusyTimesDeps {
  http: ProviderHttpClient;
  loadSecret: () => Promise<string | null>;
  storeSecret: (secret: string) => Promise<void>;
  deleteSecret: () => Promise<void>;
  authorize: typeof runLoopbackAuthorization;
  now: () => Date;
}

const systemDeps = (): BusyTimesDeps => ({
  http: createTauriHttpClient(),
  loadSecret: () => loadCalendarVaultSecret(VAULT_KIND),
  storeSecret: (secret) => storeCalendarVaultSecret(VAULT_KIND, secret),
  deleteSecret: () => deleteCalendarVaultSecret(VAULT_KIND),
  authorize: runLoopbackAuthorization,
  now: () => new Date(),
});

const write = (
  repository: AppRepository,
  change: (current: BusyTimesSettings) => Partial<BusyTimesSettings>,
) =>
  repository.updateSettings((current) => ({
    ...current,
    busyTimes: { ...current.busyTimes, ...change(current.busyTimes) },
  }));

const accessToken = async (clientId: string, deps: BusyTimesDeps): Promise<string> => {
  const cached = getCachedAccessToken(TOKEN_CACHE_KEY);
  if (cached) return cached;
  const credentials = parseProviderCredentials(await deps.loadSecret());
  if (!credentials) throw new FreeBusyError("reconnect_required");
  try {
    const refreshed = await refreshGmailAccessToken(deps.http, {
      clientId,
      refreshToken: credentials.refreshToken,
    });
    setCachedAccessToken(TOKEN_CACHE_KEY, refreshed.accessToken, refreshed.expiresIn);
    return refreshed.accessToken;
  } catch (error) {
    if (error instanceof Error && error.message.includes("invalid_grant")) {
      throw new FreeBusyError("reconnect_required");
    }
    throw new FreeBusyError("request_failed");
  }
};

/** Reads the next 14 days. Never throws: what failed is kept in settings, the old ranges with it. */
export const refreshBusyTimes = async (
  repository: AppRepository,
  deps: BusyTimesDeps = systemDeps(),
): Promise<void> => {
  const settings = await repository.getSettings();
  const busy = settings.busyTimes;
  if (busy.state !== "connected" || settings.syncProfile !== "personal") return;
  const from = deps.now();
  from.setHours(0, 0, 0, 0);
  const to = new Date(from);
  to.setDate(to.getDate() + BUSY_DAYS);
  // The sync's own calendar holds your tasks: they would be counted twice.
  const own = (await repository.getCalendarSyncSettings()).calendarId;
  const calendarIds = [...new Set(["primary", ...busy.calendarIds])].filter((id) => id !== own);
  try {
    const answer = await queryFreeBusy(deps.http, await accessToken(busy.clientId, deps), {
      timeMin: from.toISOString(),
      timeMax: to.toISOString(),
      calendarIds,
    });
    // Nothing is written if the connection was removed while Google was answering.
    await write(repository, (current) =>
      current.state === "connected"
        ? {
            ranges: answer.ranges,
            fetchedAt: deps.now().toISOString(),
            error: answer.unreadable.length > 0 ? "unreadable_calendar" : "",
          }
        : {},
    );
  } catch (error) {
    const code = error instanceof FreeBusyError ? error.code : "request_failed";
    if (code === "reconnect_required") clearCachedAccessToken(TOKEN_CACHE_KEY);
    await write(repository, (current) =>
      current.state === "connected"
        ? { error: code, ...(code === "reconnect_required" ? { state: code } : {}) }
        : {},
    );
  }
};

/** Reads again only what is older than half an hour, before busy times are used. */
export const ensureFreshBusyTimes = async (
  repository: AppRepository,
  deps: BusyTimesDeps = systemDeps(),
): Promise<void> => {
  const { busyTimes } = await repository.getSettings();
  const age = deps.now().getTime() - Date.parse(busyTimes.fetchedAt || "1970-01-01");
  if (age < BUSY_FRESH_MINUTES * 60_000) return;
  await refreshBusyTimes(repository, deps);
};

export const connectBusyTimes = async (
  repository: AppRepository,
  clientId: string,
  deps: BusyTimesDeps = systemDeps(),
): Promise<{ ok: boolean; error?: string }> => {
  if (!clientId) return { ok: false, error: "missing_client_id" };
  try {
    const authorization = await deps.authorize({
      owner: "busy_times",
      buildAuthorizeUrl: ({ redirectUri, state, codeChallenge }) =>
        buildFreeBusyAuthorizationUrl({
          clientId,
          redirectUri,
          state,
          codeChallenge: codeChallenge ?? "",
        }),
    });
    const tokens = await exchangeGmailAuthorizationCode(deps.http, {
      clientId,
      code: authorization.code,
      redirectUri: authorization.redirectUri,
      codeVerifier: authorization.codeVerifier ?? "",
    });
    if (!tokens.refreshToken) return { ok: false, error: "missing_refresh_token" };
    await deps.storeSecret(
      serializeProviderCredentials({
        refreshToken: tokens.refreshToken,
        tokenType: tokens.tokenType,
        scope: tokens.scope,
      }),
    );
    setCachedAccessToken(TOKEN_CACHE_KEY, tokens.accessToken, tokens.expiresIn);
  } catch (error) {
    const code =
      error instanceof LoopbackAuthorizationError &&
      ["access_denied", "oauth_loopback_busy", "oauth_state_mismatch"].includes(error.code)
        ? error.code
        : "connect_failed";
    return { ok: false, error: code };
  }
  await write(repository, () => ({
    state: "connected",
    clientId,
    ranges: [],
    fetchedAt: "",
    error: "",
  }));
  await refreshBusyTimes(repository, deps);
  return { ok: true };
};

export const disconnectBusyTimes = async (
  repository: AppRepository,
  deps: BusyTimesDeps = systemDeps(),
): Promise<void> => {
  // Settings first: a read in progress then writes nothing back.
  await write(repository, () => ({ state: "off", ranges: [], fetchedAt: "", error: "" }));
  clearCachedAccessToken(TOKEN_CACHE_KEY);
  await deps.deleteSecret();
};
