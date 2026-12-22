/**
 * Google `freeBusy` queries: when you are taken, never what with. A separate connection from the
 * calendar sync, with its own permission, so that the sync's stays as it was.
 */
import { type BusyRange, mergeBusyRanges } from "../../domain/busy";
import { GMAIL_AUTH_URL } from "../oauth/google-oauth";
import type { ProviderHttpClient } from "../provider-http";

export const FREEBUSY_OAUTH_SCOPE = "https://www.googleapis.com/auth/calendar.freebusy";
const FREEBUSY_URL = "https://www.googleapis.com/calendar/v3/freeBusy";

export const buildFreeBusyAuthorizationUrl = (options: {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string => {
  const params = new URLSearchParams({
    client_id: options.clientId,
    redirect_uri: options.redirectUri,
    response_type: "code",
    scope: FREEBUSY_OAUTH_SCOPE,
    state: options.state,
    code_challenge: options.codeChallenge,
    code_challenge_method: "S256",
    access_type: "offline",
    prompt: "consent",
  });
  return `${GMAIL_AUTH_URL}?${params.toString()}`;
};

export interface FreeBusyAnswer {
  ranges: BusyRange[];
  /** Calendars Google could not read: unknown id, or no right to see it. */
  unreadable: string[];
}

export class FreeBusyError extends Error {
  /** `unauthorized`: this access token was refused; a fresh one may still be accepted. */
  constructor(readonly code: "reconnect_required" | "request_failed" | "unauthorized") {
    super(code);
  }
}

export const queryFreeBusy = async (
  http: ProviderHttpClient,
  accessToken: string,
  query: { timeMin: string; timeMax: string; calendarIds: readonly string[] },
): Promise<FreeBusyAnswer> => {
  const response = await http.request({
    method: "POST",
    url: FREEBUSY_URL,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      timeMin: query.timeMin,
      timeMax: query.timeMax,
      items: query.calendarIds.map((id) => ({ id })),
    }),
  });
  if (response.status === 401) throw new FreeBusyError("unauthorized");
  // Only a missing permission calls for a new consent: a 403 is also a rate limit or a disabled API.
  if (response.status === 403 && /insufficient/i.test(response.body)) {
    throw new FreeBusyError("reconnect_required");
  }
  if (response.status !== 200) throw new FreeBusyError("request_failed");

  const body = JSON.parse(response.body) as {
    calendars?: Record<string, { busy?: BusyRange[]; errors?: unknown[] }>;
  };
  const calendars = body.calendars ?? {};
  const unreadable = query.calendarIds.filter(
    (id) => !calendars[id] || calendars[id].errors?.length,
  );
  // Without your own calendar, or with none at all, a busy day would read as a free one.
  if (unreadable.includes("primary") || unreadable.length === query.calendarIds.length) {
    throw new FreeBusyError("request_failed");
  }
  return {
    ranges: mergeBusyRanges(Object.values(calendars).flatMap((value) => value.busy ?? [])),
    unreadable,
  };
};
