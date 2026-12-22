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
  constructor(readonly code: "reconnect_required" | "request_failed") {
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
  if (response.status === 401 || response.status === 403) {
    throw new FreeBusyError("reconnect_required");
  }
  if (response.status !== 200) throw new FreeBusyError("request_failed");

  const body = JSON.parse(response.body) as {
    calendars?: Record<string, { busy?: BusyRange[]; errors?: unknown[] }>;
  };
  const calendars = Object.entries(body.calendars ?? {});
  const unreadable = calendars.filter(([, value]) => value.errors?.length).map(([id]) => id);
  // An answer that read nothing is a failure: taking it for a free fortnight would be wrong.
  if (calendars.length === 0 || unreadable.length === calendars.length) {
    throw new FreeBusyError("request_failed");
  }
  return {
    ranges: mergeBusyRanges(calendars.flatMap(([, value]) => value.busy ?? [])),
    unreadable,
  };
};
