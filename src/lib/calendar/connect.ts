/**
 * Connect / reconnect / disconnect the single Google Calendar connection: PKCE, loopback
 * listener, refresh token in the OS vault, access token in memory. See "Loopback collision" and the
 * Settings card section in `specs/done/calendar-sync.md`.
 */
import type { AppRepository } from "../storage/repository";
import { isTauriRuntime } from "../storage/factory";
import { nowIso } from "../gtd/shared";
import { createTauriHttpClient } from "../provider-http";
import {
  LoopbackAuthorizationError,
  runLoopbackAuthorization,
} from "../oauth/loopback-authorization";
import { acquireOAuthLoopbackLease } from "../oauth-loopback-guard";
import { GoogleCalendarApiClient } from "./google-calendar-api";
import {
  buildCalendarSyncAuthorizationUrl,
  exchangeCalendarSyncAuthorizationCode,
  parseCalendarSyncCredentials,
  resolveCalendarSyncOAuthClientId,
  serializeCalendarSyncCredentials,
  storedCalendarSyncClientSecret,
  type CalendarSyncOAuthTokens,
} from "./google-calendar-oauth";
import { CALENDAR_SYNC_TOKEN_CACHE_KEY, clearCalendarSyncAccessTokenCache } from "./session";
import {
  deleteCalendarVaultSecret,
  loadCalendarVaultSecret,
  storeCalendarVaultSecret,
} from "./vault";
import { runCalendarSyncMutation } from "./mutations";
import { setCachedAccessToken } from "../token-cache";

export interface CalendarSyncConnectResult {
  ok: boolean;
  error?: string;
}

/**
 * Runs the OAuth flow and (re)connects the single calendar account. Safe to call again for
 * an already-connected account (reconnect): a different authenticated Google account bumps
 * `generation` and clears every link, handled by `saveCalendarSyncSettings`
 * (`src/lib/storage/calendar-sync-{sqlite,memory}-store.ts`); the same account keeps its
 * existing `calendarId` so `ensureCalendar` does not create a second calendar.
 */
export const connectCalendarSyncAccount = async (
  repository: AppRepository,
  options: { clientId?: string | null; clientSecret?: string | null } = {},
): Promise<CalendarSyncConnectResult> => {
  if (!isTauriRuntime()) {
    return { ok: false, error: "browser_preview" };
  }

  // Acquire synchronously, before any await, and hold through the complete commit.
  const loopbackLease = acquireOAuthLoopbackLease("calendar_sync");
  if (!loopbackLease.ok) {
    return { ok: false, error: "oauth_loopback_busy" };
  }
  try {
    return await runCalendarSyncMutation(async () => {
      const settings = await repository.getCalendarSyncSettings();
      const clientId = resolveCalendarSyncOAuthClientId(
        options.clientId?.trim() || settings.oauthClientId,
      );
      if (!clientId) {
        return { ok: false, error: "missing_client_id" };
      }
      // Google refuses the exchange without it. Left empty, the one kept with the grant serves.
      const clientSecret =
        options.clientSecret?.trim() ||
        storedCalendarSyncClientSecret(
          parseCalendarSyncCredentials(await loadCalendarVaultSecret("calendar_credentials")),
          clientId,
        );
      if (!clientSecret) {
        return { ok: false, error: "missing_client_secret" };
      }

      let tokens: CalendarSyncOAuthTokens;
      try {
        // The calendar flow already holds the loopback lease through the whole commit, so it is
        // handed to the helper instead of being acquired again.
        const authorization = await runLoopbackAuthorization({
          owner: "calendar_sync",
          lease: loopbackLease.lease,
          buildAuthorizeUrl: ({ redirectUri, state, codeChallenge }) =>
            buildCalendarSyncAuthorizationUrl({
              clientId,
              redirectUri,
              state,
              codeChallenge: codeChallenge ?? "",
            }),
        });
        tokens = await exchangeCalendarSyncAuthorizationCode(createTauriHttpClient(), {
          clientId,
          clientSecret,
          code: authorization.code,
          redirectUri: authorization.redirectUri,
          codeVerifier: authorization.codeVerifier ?? "",
        });
      } catch (error) {
        if (error instanceof LoopbackAuthorizationError) {
          if (error.code === "access_denied" || error.code === "oauth_state_mismatch") {
            return { ok: false, error: error.code };
          }
        }
        return { ok: false, error: "connect_failed" };
      }
      if (!tokens.refreshToken) {
        return { ok: false, error: "missing_refresh_token" };
      }

      const bootstrapApi = new GoogleCalendarApiClient(
        createTauriHttpClient(),
        async () => tokens.accessToken,
      );
      let accountEmail: string;
      try {
        accountEmail = (await bootstrapApi.getAccountProfile()).email;
      } catch {
        clearCalendarSyncAccessTokenCache();
        return { ok: false, error: "connect_failed" };
      }

      // A failed vault read must abort before creating a calendar or overwriting credentials.
      const previousSecret = await loadCalendarVaultSecret("calendar_credentials");
      const current = await repository.getCalendarSyncSettings();
      const existingCalendarId =
        current.connectedAccountId === accountEmail ? current.calendarId : null;
      let createdCalendarId: string | null = null;
      let vaultWriteAttempted = false;
      try {
        const calendarId = await bootstrapApi.ensureCalendar({
          existingCalendarId,
          summary: current.calendarSummary || "TrackDidia",
        });
        if (!existingCalendarId) {
          createdCalendarId = calendarId;
        }
        const credentials = serializeCalendarSyncCredentials({
          refreshToken: tokens.refreshToken,
          tokenType: tokens.tokenType,
          scope: tokens.scope,
          clientId,
          clientSecret,
        });
        vaultWriteAttempted = true;
        await storeCalendarVaultSecret("calendar_credentials", credentials);
        await repository.saveCalendarSyncSettings({
          ...current,
          enabled: true,
          oauthClientId: clientId,
          connectedAccountId: accountEmail,
          calendarId,
          state: "active",
          lastError: null,
          updatedAt: nowIso(),
        });
      } catch (error) {
        clearCalendarSyncAccessTokenCache();
        // Attempt both compensations even when one fails; never delete an existing calendar.
        const cleanup = await Promise.allSettled([
          vaultWriteAttempted
            ? previousSecret === null
              ? deleteCalendarVaultSecret("calendar_credentials")
              : storeCalendarVaultSecret("calendar_credentials", previousSecret)
            : Promise.resolve(),
          createdCalendarId ? bootstrapApi.deleteCalendar(createdCalendarId) : Promise.resolve(),
        ]);
        const failures = cleanup.filter((result) => result.status === "rejected");
        if (failures.length) {
          throw new AggregateError(
            [error, ...failures.map((result) => result.reason)],
            "connect_failed",
          );
        }
        throw error;
      }
      setCachedAccessToken(CALENDAR_SYNC_TOKEN_CACHE_KEY, tokens.accessToken, tokens.expiresIn);
      return { ok: true };
    });
  } finally {
    loopbackLease.lease.release();
  }
};

/** Reconnect is the same flow as connect: identity comparison happens inside it. */
export const reconnectCalendarSyncAccount = connectCalendarSyncAccount;

export const disconnectCalendarSyncAccount = async (repository: AppRepository): Promise<void> => {
  await runCalendarSyncMutation(async () => {
    const settings = await repository.getCalendarSyncSettings();
    // Identity (connectedAccountId/calendarId) is kept so reconnecting the same account
    // resumes without bumping `generation` or clearing links; see "generation" in
    // specs/done/calendar-sync.md.
    await repository.saveCalendarSyncSettings({
      ...settings,
      enabled: false,
      state: "disconnected",
      lastError: null,
      updatedAt: nowIso(),
    });
    clearCalendarSyncAccessTokenCache();
    await deleteCalendarVaultSecret("calendar_credentials");
  });
};
