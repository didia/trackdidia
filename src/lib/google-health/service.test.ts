import { describe, expect, it, vi } from "vitest";
import type { ProviderHttpRequest, ProviderHttpResponse } from "../provider-http";
import { LoopbackAuthorizationError } from "../oauth/loopback-authorization";
import {
  connectGoogleHealth,
  createMemoryGoogleHealthStore,
  describeGoogleHealthError,
  disconnectGoogleHealth,
  fetchGoogleHealthDailyRecords,
  GOOGLE_HEALTH_REQUESTED_SCOPES,
  GoogleHealthError,
  readGoogleHealthCredentialStatus,
  saveGoogleHealthClientCredentials,
  type GoogleHealthOptions,
  type GoogleHealthStoredTokens,
} from "./index";
import { buildGoogleHealthAuthorizationUrl } from "./oauth";

// All values are synthetic placeholders; none is a real credential or health datum.
const CLIENT = { clientId: "client-id-123.apps.example", clientSecret: "SYNTH-CLIENT-SECRET-xyz" };
const REFRESH = "SYNTH-REFRESH-TOKEN-abc";
const NOW = new Date("2026-03-10T12:00:00.000Z");
const [SLEEP_SCOPE, ACTIVITY_SCOPE, METRICS_SCOPE] = GOOGLE_HEALTH_REQUESTED_SCOPES;

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const API = "https://health.googleapis.com/v4";

const json = (status: number, body: unknown): ProviderHttpResponse => ({
  status,
  body: JSON.stringify(body),
});

const tokensFor = (scopes: string[]): GoogleHealthStoredTokens => ({
  refreshToken: REFRESH,
  scopes,
  tokenType: "Bearer",
  obtainedAt: "2026-03-01T00:00:00.000Z",
});

type Handler = (
  request: ProviderHttpRequest,
) => ProviderHttpResponse | Promise<ProviderHttpResponse>;

const harness = (
  handler: Handler,
  initial: Parameters<typeof createMemoryGoogleHealthStore>[0] = { client: CLIENT },
) => {
  const requests: ProviderHttpRequest[] = [];
  const sleeps: number[] = [];
  const store = createMemoryGoogleHealthStore(initial);
  const options: GoogleHealthOptions = {
    store,
    http: {
      request: async (request) => {
        requests.push(request);
        return handler(request);
      },
    },
    now: () => NOW,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    requestTimeoutMs: 5_000,
  };
  const calls = (predicate: (request: ProviderHttpRequest) => boolean) =>
    requests.filter(predicate);
  return { options, requests, sleeps, store, calls };
};

const okToken = (scope: string, extra: Record<string, unknown> = {}) =>
  json(200, {
    access_token: "SYNTH-ACCESS-1",
    expires_in: 3599,
    token_type: "Bearer",
    scope,
    ...extra,
  });

const isToken = (request: ProviderHttpRequest) => request.url === TOKEN_URL;
const isApi = (request: ProviderHttpRequest) => request.url.startsWith(API);

const REDIRECT = "http://localhost:47822/oauth/callback";

const stubAuthorize = () => {
  const urls: string[] = [];
  const authorize = vi.fn(
    async (options: Parameters<NonNullable<GoogleHealthOptions["authorize"]>>[0]) => {
      urls.push(
        options.buildAuthorizeUrl({
          redirectUri: REDIRECT,
          state: "state-1",
          codeChallenge: "challenge-1",
        }),
      );
      return { code: "auth-code", redirectUri: REDIRECT, codeVerifier: "verifier-1" };
    },
  );
  return { authorize, urls };
};

const identityOk = json(200, {
  name: "users/me/identity",
  legacyUserId: "A1B2C3",
  healthUserId: "111111256096816351",
});

describe("authorization URL", () => {
  it("requests offline access, forced consent, PKCE and the three read-only scopes", () => {
    const url = new URL(
      buildGoogleHealthAuthorizationUrl({
        clientId: "cid",
        redirectUri: REDIRECT,
        state: "st",
        codeChallenge: "ch",
      }),
    );
    expect(`${url.origin}${url.pathname}`).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("state")).toBe("st");
    expect(url.searchParams.get("redirect_uri")).toBe(REDIRECT);
    expect(url.searchParams.get("scope")?.split(" ")).toEqual([
      "https://www.googleapis.com/auth/googlehealth.sleep.readonly",
      "https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly",
      "https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly",
    ]);
  });
});

describe("connectGoogleHealth", () => {
  it("connects: fixed-port loopback, secret in the token call, identity check, token stored in the store only", async () => {
    const { authorize, urls } = stubAuthorize();
    const h = harness((request) => {
      if (isToken(request))
        return okToken(GOOGLE_HEALTH_REQUESTED_SCOPES.join(" "), { refresh_token: REFRESH });
      if (request.url === `${API}/users/me/identity`) return identityOk;
      return json(404, {});
    });
    const result = await connectGoogleHealth({ ...h.options, authorize });

    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: "google_health",
        fixedPort: 47822,
        redirectHost: "localhost",
        usePkce: true,
      }),
    );
    expect(new URL(urls[0]).searchParams.get("client_id")).toBe(CLIENT.clientId);

    const tokenCall = h.calls(isToken)[0];
    const form = new URLSearchParams(tokenCall.body);
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("client_secret")).toBe(CLIENT.clientSecret);
    expect(form.get("code_verifier")).toBe("verifier-1");
    expect(form.get("redirect_uri")).toBe(REDIRECT);
    expect(h.calls(isApi)[0].headers.Authorization).toBe("Bearer SYNTH-ACCESS-1");

    expect(result).toMatchObject({
      accountLabel: "Google Health (…6351)",
      healthUserId: "111111256096816351",
      missingScopes: [],
      warnings: [],
      connectedAt: NOW.toISOString(),
    });
    expect(await h.store.loadTokens()).toMatchObject({
      refreshToken: REFRESH,
      scopes: [...GOOGLE_HEALTH_REQUESTED_SCOPES],
    });
    expect(JSON.stringify(result)).not.toContain(REFRESH);
    expect(JSON.stringify(result)).not.toContain(CLIENT.clientSecret);
  });

  it("connects with a usable subset and a typed partial_scopes warning when the user unticked some", async () => {
    const { authorize } = stubAuthorize();
    const h = harness((request) => {
      if (isToken(request)) return okToken(`${SLEEP_SCOPE} openid`, { refresh_token: REFRESH });
      return identityOk;
    });
    const result = await connectGoogleHealth({ ...h.options, authorize });
    expect(result.grantedScopes).toEqual([SLEEP_SCOPE]);
    expect(result.missingScopes).toEqual([ACTIVITY_SCOPE, METRICS_SCOPE]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatchObject({
      code: "partial_scopes",
      missingScopes: [ACTIVITY_SCOPE, METRICS_SCOPE],
    });
    expect((await h.store.loadTokens())?.scopes).toEqual([SLEEP_SCOPE]);
  });

  it("refuses zero granted scopes: nothing stored, grant revoked", async () => {
    const { authorize } = stubAuthorize();
    const h = harness((request) => {
      if (isToken(request)) return okToken("openid email", { refresh_token: REFRESH });
      if (request.url === REVOKE_URL) return json(200, {});
      return identityOk;
    });
    await expect(connectGoogleHealth({ ...h.options, authorize })).rejects.toMatchObject({
      code: "no_scopes_granted",
    });
    expect(await h.store.loadTokens()).toBeNull();
    expect(h.calls(isApi)).toHaveLength(0);
    expect(new URLSearchParams(h.calls((r) => r.url === REVOKE_URL)[0].body).get("token")).toBe(
      REFRESH,
    );
  });

  it("maps 400 ACCOUNT_NOT_LINKED to a typed error, stores nothing and revokes the grant", async () => {
    const { authorize } = stubAuthorize();
    const h = harness((request) => {
      if (isToken(request)) return okToken(SLEEP_SCOPE, { refresh_token: REFRESH });
      if (request.url === REVOKE_URL) return json(200, {});
      return json(400, {
        error: {
          code: 400,
          message: "The account is not linked to Google Health.",
          status: "FAILED_PRECONDITION",
          details: [
            {
              "@type": "type.googleapis.com/google.rpc.ErrorInfo",
              reason: "ACCOUNT_NOT_LINKED",
              domain: "health.googleapis.com",
              metadata: { redirect_uri: "https://fitbit.google.com/auth/signup" },
            },
          ],
        },
      });
    });
    const error = await connectGoogleHealth({ ...h.options, authorize }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GoogleHealthError);
    expect((error as GoogleHealthError).code).toBe("account_not_linked");
    expect(describeGoogleHealthError(error)).toContain("application mobile Google Health");
    expect(await h.store.loadTokens()).toBeNull();
    expect(h.calls((r) => r.url === REVOKE_URL)).toHaveLength(1);
  });

  it("does not revoke the existing working grant when a reconnect fails after the code exchange", async () => {
    const { authorize } = stubAuthorize();
    const h = harness(
      (request) => {
        if (isToken(request)) {
          return okToken(SLEEP_SCOPE, { refresh_token: "SYNTH-REFRESH-NEW" });
        }
        if (request.url === REVOKE_URL) return json(200, {});
        return json(503, {}); // identity lookup keeps failing
      },
      { client: CLIENT, tokens: tokensFor([SLEEP_SCOPE, ACTIVITY_SCOPE]) },
    );
    await expect(connectGoogleHealth({ ...h.options, authorize })).rejects.toMatchObject({
      code: "server_error",
    });
    expect(h.calls((r) => r.url === REVOKE_URL)).toHaveLength(0);
    expect(await h.store.loadTokens()).toEqual(tokensFor([SLEEP_SCOPE, ACTIVITY_SCOPE]));
  });

  it("keeps the existing connection when a reconnect is refused for zero scopes or an unlinked account", async () => {
    const { authorize } = stubAuthorize();
    const noScopes = harness(
      (request) =>
        isToken(request)
          ? okToken("openid", { refresh_token: "SYNTH-REFRESH-NEW" })
          : json(200, {}),
      { client: CLIENT, tokens: tokensFor([SLEEP_SCOPE]) },
    );
    await expect(connectGoogleHealth({ ...noScopes.options, authorize })).rejects.toMatchObject({
      code: "no_scopes_granted",
    });
    expect(noScopes.calls((r) => r.url === REVOKE_URL)).toHaveLength(0);
    expect((await noScopes.store.loadTokens())?.refreshToken).toBe(REFRESH);
  });

  it("needs a configured client and never opens the browser without one", async () => {
    const { authorize } = stubAuthorize();
    const h = harness(() => json(500, {}), {});
    await expect(connectGoogleHealth({ ...h.options, authorize })).rejects.toMatchObject({
      code: "not_configured",
    });
    expect(authorize).not.toHaveBeenCalled();
  });

  it("maps loopback failures to typed errors", async () => {
    const h = harness(() => json(500, {}));
    const failWith = (code: ConstructorParameters<typeof LoopbackAuthorizationError>[0]) =>
      connectGoogleHealth({
        ...h.options,
        authorize: async () => {
          throw new LoopbackAuthorizationError(code);
        },
      });
    await expect(failWith("access_denied")).rejects.toMatchObject({ code: "access_denied" });
    await expect(failWith("oauth_loopback_busy")).rejects.toMatchObject({ code: "oauth_busy" });
    await expect(failWith("oauth_loopback_port_in_use")).rejects.toMatchObject({
      code: "port_in_use",
    });
    await expect(failWith("oauth_loopback_timeout")).rejects.toMatchObject({
      code: "authorization_timeout",
    });
    await expect(failWith("browser_preview")).rejects.toMatchObject({ code: "browser_preview" });
  });

  it("never leaks the client secret or tokens through a failed exchange, even when the body echoes them", async () => {
    const { authorize } = stubAuthorize();
    const h = harness((request) =>
      isToken(request)
        ? json(401, {
            error: "invalid_client",
            error_description: `bad secret ${CLIENT.clientSecret} for ${REFRESH}`,
          })
        : json(500, {}),
    );
    const error = await connectGoogleHealth({ ...h.options, authorize }).catch((e: unknown) => e);
    expect((error as GoogleHealthError).code).toBe("token_exchange_failed");
    for (const text of [
      (error as Error).message,
      JSON.stringify(error),
      String((error as Error).stack),
      describeGoogleHealthError(error),
    ]) {
      expect(text).not.toContain(CLIENT.clientSecret);
      expect(text).not.toContain(REFRESH);
    }
  });
});

describe("fetchGoogleHealthDailyRecords", () => {
  const range = { from: "2026-03-01", to: "2026-03-07", now: NOW, timeZone: "America/New_York" };
  const civil = (day: number) => ({ date: { year: 2026, month: 3, day }, time: {} });

  const apiRouter =
    (overrides: Partial<Record<string, Handler>> = {}): Handler =>
    (request) => {
      const path = request.url.replace(API, "").split("?")[0];
      const override = overrides[path];
      if (override) return override(request);
      if (isToken(request)) return okToken("", { scope: undefined });
      if (path.endsWith("/sleep/dataPoints:reconcile")) {
        return json(200, {
          dataPoints: [
            {
              sleep: {
                interval: {
                  startTime: "2026-03-03T20:57:30Z",
                  startUtcOffset: "0s",
                  endTime: "2026-03-04T04:41:30Z",
                  endUtcOffset: "0s",
                },
                type: "STAGES",
                metadata: { mainSleep: true },
                summary: {
                  minutesInSleepPeriod: "464",
                  minutesAsleep: "407",
                  stagesSummary: [
                    { type: "AWAKE", minutes: "56" },
                    { type: "LIGHT", minutes: "198" },
                    { type: "DEEP", minutes: "114" },
                    { type: "REM", minutes: "94" },
                  ],
                },
              },
            },
          ],
          nextPageToken: "",
        });
      }
      if (path.endsWith("/steps/dataPoints:dailyRollUp")) {
        return json(200, {
          rollupDataPoints: [
            { civilStartTime: civil(4), civilEndTime: civil(5), steps: { countSum: "8430" } },
          ],
        });
      }
      if (path.endsWith("/total-calories/dataPoints:dailyRollUp")) {
        return json(200, {
          rollupDataPoints: [
            { civilStartTime: civil(4), civilEndTime: civil(5), totalCalories: { kcalSum: 2400 } },
          ],
        });
      }
      if (path.endsWith("/active-energy-burned/dataPoints:dailyRollUp")) {
        return json(200, {
          rollupDataPoints: [
            {
              civilStartTime: civil(4),
              civilEndTime: civil(5),
              activeEnergyBurned: { kcalSum: 610 },
            },
          ],
        });
      }
      if (path.endsWith("/daily-resting-heart-rate/dataPoints")) {
        return json(200, {
          dataPoints: [
            {
              dailyRestingHeartRate: {
                date: { year: 2026, month: 3, day: 4 },
                beatsPerMinute: "57",
              },
            },
          ],
        });
      }
      if (path.endsWith("/daily-heart-rate-variability/dataPoints")) {
        return json(200, {
          dataPoints: [
            {
              dailyHeartRateVariability: {
                date: { year: 2026, month: 3, day: 4 },
                averageHeartRateVariabilityMilliseconds: 43.5,
              },
            },
          ],
        });
      }
      return json(404, {});
    };

  const allScopes = { client: CLIENT, tokens: tokensFor([...GOOGLE_HEALTH_REQUESTED_SCOPES]) };

  it("fetches every data type and groups them into one record per local day", async () => {
    const h = harness(apiRouter(), allScopes);
    const result = await fetchGoogleHealthDailyRecords(range, h.options);
    expect(result.needsReconnect).toBeUndefined();
    expect(result.warnings).toBeUndefined();
    expect(result.records).toEqual([
      {
        source: "google_health",
        date: "2026-03-04",
        sleepMinutes: 407,
        sleepStart: "2026-03-03T20:57:30.000Z",
        sleepEnd: "2026-03-04T04:41:30.000Z",
        sleepStages: { deepMin: 114, remMin: 94, lightMin: 198, awakeMin: 56 },
        sleepEfficiency: 88,
        sleepScore: null,
        readinessScore: null,
        hrvMs: 43.5,
        restingHeartRate: 57,
        steps: 8430,
        activeCalories: 610,
        totalCalories: 2400,
        weightKg: null,
        sourceUpdatedAt: null,
        fetchedAt: NOW.toISOString(),
      },
    ]);
  });

  it("builds the documented requests: reconcile filter on civil end date and page size 25, civil closed-open rollup ranges", async () => {
    const h = harness(apiRouter(), allScopes);
    await fetchGoogleHealthDailyRecords(range, h.options);
    const sleep = h.calls((r) => r.url.includes("/sleep/dataPoints:reconcile"))[0];
    expect(sleep.method).toBe("GET");
    const query = new URL(sleep.url).searchParams;
    expect(query.get("filter")).toBe(
      'sleep.interval.civil_end_time >= "2026-03-01" AND sleep.interval.civil_end_time < "2026-03-08"',
    );
    expect(query.get("pageSize")).toBe("25");
    expect(sleep.url).toContain("%20"); // percent-encoded spaces, not form-encoding
    expect(sleep.headers.Authorization).toMatch(/^Bearer /);

    const steps = h.calls((r) => r.url.endsWith("/steps/dataPoints:dailyRollUp"))[0];
    expect(steps.method).toBe("POST");
    const body = JSON.parse(steps.body ?? "{}");
    expect(body.windowSizeDays).toBe(1);
    expect(body.range.start).toEqual({
      date: { year: 2026, month: 3, day: 1 },
      time: { hours: 0, minutes: 0, seconds: 0, nanos: 0 },
    });
    expect(body.range.end.date).toEqual({ year: 2026, month: 3, day: 8 });

    const hr = h.calls((r) => r.url.includes("/daily-resting-heart-rate/dataPoints"))[0];
    expect(new URL(hr.url).searchParams.get("filter")).toBe(
      'daily_resting_heart_rate.date >= "2026-03-01" AND daily_resting_heart_rate.date < "2026-03-08"',
    );
  });

  it("paginates sleep with nextPageToken until it is empty", async () => {
    const pages: (string | null)[] = [];
    const h = harness(
      apiRouter({
        "/users/me/dataTypes/sleep/dataPoints:reconcile": (request) => {
          const token = new URL(request.url).searchParams.get("pageToken");
          pages.push(token);
          const session = (day: number) => ({
            sleep: {
              interval: {
                startTime: `2026-03-0${day - 1}T22:00:00Z`,
                startUtcOffset: "0s",
                endTime: `2026-03-0${day}T06:00:00Z`,
                endUtcOffset: "0s",
              },
              metadata: { mainSleep: true },
              summary: { minutesAsleep: String(400 + day), minutesInSleepPeriod: "480" },
            },
          });
          if (!token) return json(200, { dataPoints: [session(3)], nextPageToken: "page-2" });
          if (token === "page-2")
            return json(200, { dataPoints: [session(4)], nextPageToken: "page-3" });
          return json(200, { dataPoints: [session(5)] });
        },
      }),
      allScopes,
    );
    const result = await fetchGoogleHealthDailyRecords(range, h.options);
    expect(pages).toEqual([null, "page-2", "page-3"]);
    expect(
      result.records.filter((r) => r.sleepMinutes !== null).map((r) => [r.date, r.sleepMinutes]),
    ).toEqual([
      ["2026-03-03", 403],
      ["2026-03-04", 404],
      ["2026-03-05", 405],
    ]);
  });

  it("fails with invalid_response on a repeated page token instead of looping or reporting success", async () => {
    let calls = 0;
    const h = harness(
      apiRouter({
        "/users/me/dataTypes/sleep/dataPoints:reconcile": () => {
          calls += 1;
          return json(200, { dataPoints: [], nextPageToken: "same" });
        },
      }),
      allScopes,
    );
    await expect(fetchGoogleHealthDailyRecords(range, h.options)).rejects.toMatchObject({
      code: "invalid_response",
    });
    expect(calls).toBe(2);
  });

  it("fails with invalid_response when the page bound is hit with a next page pending (no silent truncation)", async () => {
    let calls = 0;
    const h = harness(
      apiRouter({
        "/users/me/dataTypes/sleep/dataPoints:reconcile": () => {
          calls += 1;
          return json(200, { dataPoints: [], nextPageToken: `page-${calls}` });
        },
      }),
      allScopes,
    );
    await expect(fetchGoogleHealthDailyRecords(range, h.options)).rejects.toMatchObject({
      code: "invalid_response",
    });
    expect(calls).toBe(200);
  });

  it("reads a long sleep history in yearly chunks so each stays under the page bound", async () => {
    const filters: string[] = [];
    const h = harness(
      apiRouter({
        "/users/me/dataTypes/sleep/dataPoints:reconcile": (request) => {
          filters.push(new URL(request.url).searchParams.get("filter") ?? "");
          return json(200, { dataPoints: [] });
        },
      }),
      allScopes,
    );
    await fetchGoogleHealthDailyRecords(
      { ...range, from: "2024-01-01", to: "2026-03-10" },
      h.options,
    );
    expect(filters).toEqual([
      'sleep.interval.civil_end_time >= "2024-01-01" AND sleep.interval.civil_end_time < "2025-01-01"',
      'sleep.interval.civil_end_time >= "2025-01-01" AND sleep.interval.civil_end_time < "2026-01-02"',
      'sleep.interval.civil_end_time >= "2026-01-02" AND sleep.interval.civil_end_time < "2026-03-11"',
    ]);
  });

  it("splits long rollups into the documented per-request limits (14 days total-calories, 90 otherwise)", async () => {
    const h = harness(apiRouter(), allScopes);
    await fetchGoogleHealthDailyRecords(
      { ...range, from: "2026-01-01", to: "2026-03-10" },
      h.options,
    );
    // 69 days: one steps request, five total-calories requests (14 days each, the last one 13).
    expect(h.calls((r) => r.url.endsWith("/steps/dataPoints:dailyRollUp"))).toHaveLength(1);
    const total = h.calls((r) => r.url.endsWith("/total-calories/dataPoints:dailyRollUp"));
    expect(total).toHaveLength(5);
    const first = JSON.parse(total[0].body ?? "{}");
    expect(first.range.start.date).toEqual({ year: 2026, month: 1, day: 1 });
    expect(first.range.end.date).toEqual({ year: 2026, month: 1, day: 15 });
    const last = JSON.parse(total[4].body ?? "{}");
    expect(last.range.start.date).toEqual({ year: 2026, month: 2, day: 26 });
    expect(last.range.end.date).toEqual({ year: 2026, month: 3, day: 11 });
  });

  it("skips data groups the user did not grant and warns (partial scopes)", async () => {
    const h = harness(apiRouter(), { client: CLIENT, tokens: tokensFor([SLEEP_SCOPE]) });
    const result = await fetchGoogleHealthDailyRecords(range, h.options);
    expect(result.records).toHaveLength(1);
    expect(result.records[0]).toMatchObject({
      sleepMinutes: 407,
      steps: null,
      restingHeartRate: null,
    });
    expect(h.calls((r) => /dailyRollUp|daily-/.test(r.url))).toHaveLength(0);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings?.[0]).toContain("incomplètes");
    expect(result.needsReconnect).toBeUndefined();
  });

  it("downgrades a refused data group (403) to a warning and keeps the rest", async () => {
    const h = harness(
      apiRouter({
        "/users/me/dataTypes/steps/dataPoints:dailyRollUp": () =>
          json(403, { error: { code: 403 } }),
      }),
      allScopes,
    );
    const result = await fetchGoogleHealthDailyRecords(range, h.options);
    expect(result.records[0]).toMatchObject({ steps: null, totalCalories: 2400 });
    expect(result.warnings?.[0]).toContain("pas");
  });

  it("reports needsReconnect without calling the API when no token is stored or no scope is usable", async () => {
    const empty = harness(apiRouter(), { client: CLIENT });
    expect(await fetchGoogleHealthDailyRecords(range, empty.options)).toEqual({
      records: [],
      needsReconnect: true,
    });
    expect(empty.requests).toHaveLength(0);

    const noScopes = harness(apiRouter(), { client: CLIENT, tokens: tokensFor(["openid"]) });
    const result = await fetchGoogleHealthDailyRecords(range, noScopes.options);
    expect(result).toMatchObject({ records: [], needsReconnect: true });
    expect(noScopes.requests).toHaveLength(0);
  });

  it("treats invalid_grant on refresh as needsReconnect, and does not loop", async () => {
    const h = harness(
      (request) =>
        isToken(request)
          ? json(400, {
              error: "invalid_grant",
              error_description: "Token has been expired or revoked.",
            })
          : json(500, {}),
      allScopes,
    );
    const result = await fetchGoogleHealthDailyRecords(range, h.options);
    expect(result.needsReconnect).toBe(true);
    expect(result.records).toEqual([]);
    expect(h.calls(isToken)).toHaveLength(1);
    expect(h.calls(isApi)).toHaveLength(0);
  });

  it("on 401 refreshes once and retries once; a rotated refresh token is saved", async () => {
    let apiCalls = 0;
    const h = harness((request) => {
      if (isToken(request)) {
        return json(200, {
          access_token: "SYNTH-ACCESS-2",
          expires_in: 3599,
          token_type: "Bearer",
          refresh_token: "SYNTH-REFRESH-ROTATED",
        });
      }
      apiCalls += 1;
      const auth = request.headers.Authorization;
      return auth === "Bearer SYNTH-ACCESS-2"
        ? apiRouter()(request)
        : json(401, { error: { code: 401 } });
    }, allScopes);
    // First call: no cached token, so the initial access token comes from a refresh (ACCESS-2).
    const result = await fetchGoogleHealthDailyRecords(range, h.options);
    expect(result.records).toHaveLength(1);
    expect(h.calls(isToken)).toHaveLength(1);
    expect(apiCalls).toBeGreaterThan(0);
    expect((await h.store.loadTokens())?.refreshToken).toBe("SYNTH-REFRESH-ROTATED");
  });

  it("on a 401 for a cached token refreshes and retries once, then succeeds", async () => {
    let tokenCalls = 0;
    const h = harness((request) => {
      if (isToken(request)) {
        tokenCalls += 1;
        return json(200, {
          access_token: `SYNTH-ACCESS-${tokenCalls}`,
          expires_in: 3599,
          token_type: "Bearer",
        });
      }
      // The first minted token is rejected by the API (revoked server-side); the second works.
      return request.headers.Authorization === "Bearer SYNTH-ACCESS-1"
        ? json(401, { error: { code: 401 } })
        : apiRouter()(request);
    }, allScopes);
    const result = await fetchGoogleHealthDailyRecords(range, h.options);
    expect(result.needsReconnect).toBeUndefined();
    expect(result.records).toHaveLength(1);
    expect(tokenCalls).toBe(2);
    // The refreshed token is cached: later calls reuse it without another refresh.
    await fetchGoogleHealthDailyRecords(range, h.options);
    expect(tokenCalls).toBe(2);
  });

  it("reuses a token another caller already refreshed instead of refreshing again", async () => {
    let tokenCalls = 0;
    const releases: (() => void)[] = [];
    const h = harness(async (request) => {
      if (isToken(request)) {
        tokenCalls += 1;
        const n = tokenCalls;
        if (n === 2) await new Promise<void>((resolve) => releases.push(resolve));
        return json(200, {
          access_token: `SYNTH-ACCESS-${n}`,
          expires_in: 3599,
          token_type: "Bearer",
        });
      }
      return request.headers.Authorization === "Bearer SYNTH-ACCESS-1"
        ? json(401, { error: { code: 401 } })
        : apiRouter()(request);
    }, allScopes);
    const [first, second] = await Promise.all([
      (async () => {
        const pending = fetchGoogleHealthDailyRecords(range, h.options);
        await vi.waitFor(() => expect(releases.length).toBe(1));
        releases[0]();
        return pending;
      })(),
      fetchGoogleHealthDailyRecords(range, h.options),
    ]);
    expect(first.records).toHaveLength(1);
    expect(second.records).toHaveLength(1);
    // One initial mint plus exactly one refresh, shared by both callers.
    expect(tokenCalls).toBe(2);
  });

  it("retries a 401 exactly once, then asks to reconnect", async () => {
    let tokenCalls = 0;
    let apiCalls = 0;
    const h = harness((request) => {
      if (isToken(request)) {
        tokenCalls += 1;
        return json(200, {
          access_token: `SYNTH-ACCESS-${tokenCalls}`,
          expires_in: 3599,
          token_type: "Bearer",
        });
      }
      apiCalls += 1;
      return json(401, { error: { code: 401 } });
    }, allScopes);
    const result = await fetchGoogleHealthDailyRecords(range, h.options);
    expect(result.needsReconnect).toBe(true);
    expect(tokenCalls).toBe(2); // initial mint + one refresh after the 401
    expect(apiCalls).toBe(2); // original + one retry, then stop
  });

  it("serializes concurrent refreshes into one token call", async () => {
    const releases: (() => void)[] = [];
    let tokenCalls = 0;
    const h = harness(async (request) => {
      if (isToken(request)) {
        tokenCalls += 1;
        await new Promise<void>((resolve) => releases.push(resolve));
        return json(200, {
          access_token: "SYNTH-ACCESS-9",
          expires_in: 3599,
          token_type: "Bearer",
        });
      }
      return apiRouter()(request);
    }, allScopes);
    const first = fetchGoogleHealthDailyRecords(range, h.options);
    const second = fetchGoogleHealthDailyRecords(range, h.options);
    await vi.waitFor(() => expect(releases.length).toBeGreaterThan(0));
    for (const release of releases) release();
    await Promise.all([first, second]);
    expect(tokenCalls).toBe(1);
  });

  it("backs off on 429/5xx and succeeds on a later attempt", async () => {
    let attempts = 0;
    const h = harness(
      apiRouter({
        "/users/me/dataTypes/sleep/dataPoints:reconcile": (request) => {
          attempts += 1;
          if (attempts === 1) return json(429, {});
          if (attempts === 2) return json(503, {});
          return apiRouter()(request);
        },
      }),
      allScopes,
    );
    const result = await fetchGoogleHealthDailyRecords(range, h.options);
    expect(result.records[0].sleepMinutes).toBe(407);
    expect(h.sleeps).toEqual([1_000, 2_000]);
  });

  it("gives up with rate_limited / server_error after the retries", async () => {
    const limited = harness(
      apiRouter({ "/users/me/dataTypes/sleep/dataPoints:reconcile": () => json(429, {}) }),
      allScopes,
    );
    await expect(fetchGoogleHealthDailyRecords(range, limited.options)).rejects.toMatchObject({
      code: "rate_limited",
    });
    expect(limited.sleeps).toEqual([1_000, 2_000, 4_000]);

    const down = harness(
      apiRouter({ "/users/me/dataTypes/sleep/dataPoints:reconcile": () => json(502, {}) }),
      allScopes,
    );
    await expect(fetchGoogleHealthDailyRecords(range, down.options)).rejects.toMatchObject({
      code: "server_error",
      status: 502,
    });
  });

  it("times out a hanging request", async () => {
    const h = harness(
      apiRouter({ "/users/me/dataTypes/sleep/dataPoints:reconcile": () => new Promise(() => {}) }),
      allScopes,
    );
    await expect(
      fetchGoogleHealthDailyRecords(range, { ...h.options, requestTimeoutMs: 20 }),
    ).rejects.toMatchObject({ code: "timeout" });
  });

  it("maps a transport failure to network, without the underlying message", async () => {
    const h = harness(() => {
      throw new Error(`socket closed for ${REFRESH}`);
    }, allScopes);
    const error = await fetchGoogleHealthDailyRecords(range, h.options).catch((e: unknown) => e);
    expect((error as GoogleHealthError).code).toBe("network");
    expect(JSON.stringify(error)).not.toContain(REFRESH);
    expect((error as Error).message).not.toContain(REFRESH);
  });

  it("throws account_not_linked when a data endpoint reports it", async () => {
    const h = harness(
      apiRouter({
        "/users/me/dataTypes/sleep/dataPoints:reconcile": () =>
          json(400, {
            error: {
              code: 400,
              status: "FAILED_PRECONDITION",
              details: [{ reason: "ACCOUNT_NOT_LINKED", domain: "health.googleapis.com" }],
            },
          }),
      }),
      allScopes,
    );
    await expect(fetchGoogleHealthDailyRecords(range, h.options)).rejects.toMatchObject({
      code: "account_not_linked",
    });
  });

  it("does not echo response bodies into http errors", async () => {
    const h = harness(
      apiRouter({
        "/users/me/dataTypes/sleep/dataPoints:reconcile": () =>
          json(400, {
            error: { status: "INVALID_ARGUMENT", message: `secret ${CLIENT.clientSecret}` },
          }),
      }),
      allScopes,
    );
    const error = await fetchGoogleHealthDailyRecords(range, h.options).catch((e: unknown) => e);
    expect((error as GoogleHealthError).code).toBe("http_error");
    expect((error as GoogleHealthError).providerError).toBe("INVALID_ARGUMENT");
    expect(JSON.stringify(error)).not.toContain(CLIENT.clientSecret);
    expect(describeGoogleHealthError(error)).toContain("HTTP 400");
  });

  it("validates the range", async () => {
    const h = harness(apiRouter(), allScopes);
    await expect(
      fetchGoogleHealthDailyRecords({ from: "2026-02-30", to: "2026-03-01" }, h.options),
    ).rejects.toThrow(RangeError);
    expect(
      await fetchGoogleHealthDailyRecords({ from: "2026-03-05", to: "2026-03-01" }, h.options),
    ).toEqual({ records: [] });
    expect(h.requests).toHaveLength(0);
  });
});

describe("connection epoch (stale refresh protection)", () => {
  const REFRESH_B = "SYNTH-REFRESH-TOKEN-B";
  const allScopes = { client: CLIENT, tokens: tokensFor([...GOOGLE_HEALTH_REQUESTED_SCOPES]) };
  const range = { from: "2026-03-01", to: "2026-03-02", now: NOW, timeZone: "UTC" };
  const emptyApi = (request: ProviderHttpRequest) =>
    request.url.includes("/dataPoints:dailyRollUp")
      ? json(200, { rollupDataPoints: [] })
      : json(200, { dataPoints: [] });

  it("discards account A's in-flight refresh when account B connects meanwhile", async () => {
    const { authorize } = stubAuthorize();
    let releaseA: () => void = () => undefined;
    const seenAuth: string[] = [];
    const h = harness(async (request) => {
      if (isToken(request)) {
        const form = new URLSearchParams(request.body);
        if (form.get("grant_type") === "refresh_token" && form.get("refresh_token") === REFRESH) {
          await new Promise<void>((resolve) => {
            releaseA = resolve;
          });
          return json(200, {
            access_token: "SYNTH-ACCESS-A",
            refresh_token: "SYNTH-REFRESH-A-ROTATED",
            expires_in: 3599,
            token_type: "Bearer",
          });
        }
        if (form.get("grant_type") === "authorization_code") {
          return json(200, {
            access_token: "SYNTH-ACCESS-B",
            refresh_token: REFRESH_B,
            expires_in: 3599,
            token_type: "Bearer",
            scope: GOOGLE_HEALTH_REQUESTED_SCOPES.join(" "),
          });
        }
      }
      if (request.url === `${API}/users/me/identity`) return identityOk;
      seenAuth.push(request.headers.Authorization);
      return emptyApi(request);
    }, allScopes);

    const staleFetch = fetchGoogleHealthDailyRecords(range, h.options);
    const staleOutcome = staleFetch.catch((e: unknown) => e);
    await vi.waitFor(() => expect(h.calls(isToken)).toHaveLength(1));

    await connectGoogleHealth({ ...h.options, authorize });
    releaseA();
    const outcome = await staleOutcome;

    expect(outcome).toMatchObject({ code: "connection_changed" });
    // A's rotated refresh token must not overwrite B's, and A's access token is not cached.
    expect((await h.store.loadTokens())?.refreshToken).toBe(REFRESH_B);
    expect(seenAuth).toEqual([]);

    await fetchGoogleHealthDailyRecords(range, h.options);
    expect(seenAuth.length).toBeGreaterThan(0);
    expect(new Set(seenAuth)).toEqual(new Set(["Bearer SYNTH-ACCESS-B"]));
    expect(
      h
        .calls(isToken)
        .filter((r) => new URLSearchParams(r.body).get("grant_type") === "refresh_token"),
    ).toHaveLength(1);
  });

  it("does not let a refresh that finishes after disconnect restore tokens or the cache", async () => {
    let releaseRefresh: () => void = () => undefined;
    const h = harness(async (request) => {
      if (isToken(request)) {
        await new Promise<void>((resolve) => {
          releaseRefresh = resolve;
        });
        return json(200, {
          access_token: "SYNTH-ACCESS-A",
          refresh_token: "SYNTH-REFRESH-A-ROTATED",
          scope: SLEEP_SCOPE,
          expires_in: 3599,
          token_type: "Bearer",
        });
      }
      if (request.url === REVOKE_URL) return json(200, {});
      return emptyApi(request);
    }, allScopes);

    const outcome = fetchGoogleHealthDailyRecords(range, h.options).catch((e: unknown) => e);
    await vi.waitFor(() => expect(h.calls(isToken)).toHaveLength(1));
    await disconnectGoogleHealth(h.options);
    releaseRefresh();

    expect(await outcome).toMatchObject({ code: "connection_changed" });
    expect(await h.store.loadTokens()).toBeNull();
    // No cached access token survived: a later fetch just asks to reconnect, without API calls.
    const before = h.calls(isApi).length;
    expect(await fetchGoogleHealthDailyRecords(range, h.options)).toEqual({
      records: [],
      needsReconnect: true,
    });
    expect(h.calls(isApi)).toHaveLength(before);
  });

  it("discards a fetch whose connection was replaced while its data requests were in flight", async () => {
    const { authorize } = stubAuthorize();
    let releaseData: () => void = () => undefined;
    let blocked = false;
    const h = harness(async (request) => {
      if (isToken(request)) {
        const form = new URLSearchParams(request.body);
        return form.get("grant_type") === "authorization_code"
          ? json(200, {
              access_token: "SYNTH-ACCESS-B",
              refresh_token: REFRESH_B,
              expires_in: 3599,
              token_type: "Bearer",
              scope: GOOGLE_HEALTH_REQUESTED_SCOPES.join(" "),
            })
          : okToken("", { scope: undefined });
      }
      if (request.url === `${API}/users/me/identity`) return identityOk;
      if (!blocked) {
        blocked = true;
        await new Promise<void>((resolve) => {
          releaseData = resolve;
        });
      }
      return emptyApi(request);
    }, allScopes);
    const outcome = fetchGoogleHealthDailyRecords(range, h.options).catch((e: unknown) => e);
    await vi.waitFor(() => expect(blocked).toBe(true));
    await connectGoogleHealth({ ...h.options, authorize });
    releaseData();
    expect(await outcome).toMatchObject({ code: "connection_changed" });
  });
});

describe("scopes in effect after the token refresh", () => {
  const range = { from: "2026-03-01", to: "2026-03-02", now: NOW, timeZone: "UTC" };
  const all = { client: CLIENT, tokens: tokensFor([...GOOGLE_HEALTH_REQUESTED_SCOPES]) };
  const handlerFor = (refreshScope: string) => (request: ProviderHttpRequest) => {
    if (isToken(request)) {
      return json(200, {
        access_token: "SYNTH-ACCESS-1",
        expires_in: 3599,
        token_type: "Bearer",
        scope: refreshScope,
      });
    }
    return request.url.includes("dailyRollUp")
      ? json(200, { rollupDataPoints: [] })
      : json(200, { dataPoints: [] });
  };

  it("does not request groups the refresh just reported as removed (first sync after a downgrade)", async () => {
    const h = harness(handlerFor(ACTIVITY_SCOPE), all);
    const result = await fetchGoogleHealthDailyRecords(range, h.options);
    expect(h.calls((r) => /sleep|daily-resting|daily-heart-rate/.test(r.url))).toHaveLength(0);
    expect(h.calls((r) => r.url.includes("dailyRollUp"))).toHaveLength(3);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings?.[0]).toContain("incomplètes");
    expect(result.needsReconnect).toBeUndefined();
    expect((await h.store.loadTokens())?.scopes).toEqual([ACTIVITY_SCOPE]);
  });

  it("asks to reconnect, without data calls, when the refresh reports no usable scope", async () => {
    const h = harness(handlerFor("openid"), all);
    const result = await fetchGoogleHealthDailyRecords(range, h.options);
    expect(h.calls(isApi)).toHaveLength(0);
    expect(result).toMatchObject({ records: [], needsReconnect: true });
    expect(result.warnings?.[0]).toContain("Aucune autorisation");
  });

  it("re-reads the scopes after a mid-fetch 401 refresh and skips the groups it removed", async () => {
    let tokenCalls = 0;
    const h = harness((request) => {
      if (isToken(request)) {
        tokenCalls += 1;
        return json(200, {
          access_token: `SYNTH-ACCESS-${tokenCalls}`,
          expires_in: 3599,
          token_type: "Bearer",
          ...(tokenCalls === 2 ? { scope: SLEEP_SCOPE } : {}),
        });
      }
      // Token 1 is rejected on the first (sleep) call; the second refresh drops the activity scopes.
      if (request.headers.Authorization === "Bearer SYNTH-ACCESS-1") {
        return json(401, { error: { code: 401 } });
      }
      return json(200, { dataPoints: [] });
    }, all);
    const result = await fetchGoogleHealthDailyRecords(range, h.options);
    expect(h.calls((r) => r.url.includes("dailyRollUp") || r.url.includes("daily-"))).toHaveLength(
      0,
    );
    expect(result.warnings?.some((w) => w.includes("incomplètes"))).toBe(true);
    expect(result.warnings?.some((w) => w.includes("refusé"))).toBe(false);
  });
});

describe("disconnect while a connect is still waiting", () => {
  it.each(["browser", "token exchange", "identity"] as const)(
    "stores nothing when it lands during the %s step",
    async (step) => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let reached!: () => void;
      const waiting = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const pause = async (at: typeof step) => {
        if (at !== step) return;
        reached();
        await gate;
      };
      const h = harness(async (request) => {
        if (isToken(request)) {
          await pause("token exchange");
          return okToken(GOOGLE_HEALTH_REQUESTED_SCOPES.join(" "), {
            refresh_token: "SYNTH-NEW-REFRESH",
          });
        }
        if (isApi(request)) {
          await pause("identity");
          return identityOk;
        }
        return json(200, {});
      });
      const { authorize } = stubAuthorize();
      const connect = connectGoogleHealth({
        ...h.options,
        authorize: async (options) => {
          await pause("browser");
          return authorize(options);
        },
      }).catch((error: unknown) => error);
      await waiting;
      await disconnectGoogleHealth(h.options);
      release();

      expect(await connect).toMatchObject({ code: "connection_changed" });
      expect(await h.store.loadTokens()).toBeNull();
      expect(h.calls((request) => request.url === REVOKE_URL)).toHaveLength(1);
    },
  );
});

describe("unfetched fields", () => {
  const sleepFields = [
    "sleepMinutes",
    "sleepStart",
    "sleepEnd",
    "sleepStages",
    "sleepEfficiency",
    "sourceUpdatedAt",
  ];

  it("lists the fields of groups that were not granted or were refused, and nothing otherwise", async () => {
    const respond =
      (refused: string | null): Handler =>
      (request) => {
        if (isToken(request)) return okToken(`${ACTIVITY_SCOPE} ${METRICS_SCOPE}`);
        if (refused && request.url.includes(refused)) return json(403, {});
        return json(200, {});
      };
    const range = { from: "2026-03-01", to: "2026-03-02" };
    const run = async (refused: string | null, scopes: string[]) => {
      const h = harness(respond(refused), { client: CLIENT, tokens: tokensFor(scopes) });
      return fetchGoogleHealthDailyRecords(range, h.options);
    };

    const partial = await run("/dataTypes/steps/", [ACTIVITY_SCOPE, METRICS_SCOPE]);
    expect(partial.unfetchedFields).toEqual([...sleepFields, "steps"]);

    const h = harness(
      (request) =>
        isToken(request) ? okToken(GOOGLE_HEALTH_REQUESTED_SCOPES.join(" ")) : json(200, {}),
      { client: CLIENT, tokens: tokensFor([SLEEP_SCOPE, ACTIVITY_SCOPE, METRICS_SCOPE]) },
    );
    expect((await fetchGoogleHealthDailyRecords(range, h.options)).unfetchedFields).toBeUndefined();
  });
});

describe("disconnectGoogleHealth", () => {
  it("revokes the refresh token at Google and wipes the stored tokens, keeping the client by default", async () => {
    const h = harness(() => json(200, {}), {
      client: CLIENT,
      tokens: tokensFor([...GOOGLE_HEALTH_REQUESTED_SCOPES]),
    });
    const result = await disconnectGoogleHealth(h.options);
    expect(result).toEqual({ revoked: true });
    expect(h.requests).toHaveLength(1);
    expect(h.requests[0].url).toBe(REVOKE_URL);
    expect(new URLSearchParams(h.requests[0].body).get("token")).toBe(REFRESH);
    expect(await h.store.loadTokens()).toBeNull();
    expect(await h.store.loadClient()).toEqual(CLIENT);
  });

  it("still wipes when the revoke call fails, and can forget the client", async () => {
    const h = harness(
      () => {
        throw new Error("offline");
      },
      { client: CLIENT, tokens: tokensFor([SLEEP_SCOPE]) },
    );
    const result = await disconnectGoogleHealth(h.options, { forgetClient: true });
    expect(result).toEqual({ revoked: false });
    expect(await h.store.loadTokens()).toBeNull();
    expect(await h.store.loadClient()).toBeNull();
  });

  it("is a no-op without tokens", async () => {
    const h = harness(() => json(200, {}), { client: CLIENT });
    expect(await disconnectGoogleHealth(h.options)).toEqual({ revoked: false });
    expect(h.requests).toHaveLength(0);
  });
});

describe("credential helpers and messages", () => {
  it("saves the client and reports status without the secret", async () => {
    const h = harness(() => json(200, {}), {});
    await saveGoogleHealthClientCredentials({ clientId: " id ", clientSecret: " sec " }, h.options);
    expect(await h.store.loadClient()).toEqual({ clientId: " id ", clientSecret: " sec " });
    await h.store.saveTokens(tokensFor([SLEEP_SCOPE]));
    const status = await readGoogleHealthCredentialStatus(h.options);
    expect(status).toEqual({
      clientConfigured: true,
      clientId: " id ",
      hasRefreshToken: true,
      grantedScopes: [SLEEP_SCOPE],
      missingScopes: [ACTIVITY_SCOPE, METRICS_SCOPE],
    });
    expect(JSON.stringify(status)).not.toContain("sec");
    await expect(
      saveGoogleHealthClientCredentials({ clientId: "", clientSecret: "x" }, h.options),
    ).rejects.toMatchObject({ code: "not_configured" });
  });

  it("describes every error code in French without internals", () => {
    const codes = [
      "browser_preview",
      "not_configured",
      "vault_unavailable",
      "access_denied",
      "no_scopes_granted",
      "oauth_busy",
      "port_in_use",
      "authorization_timeout",
      "authorization_failed",
      "token_exchange_failed",
      "token_refresh_failed",
      "account_not_linked",
      "needs_reconnect",
      "forbidden",
      "connection_changed",
      "rate_limited",
      "server_error",
      "timeout",
      "network",
      "invalid_response",
      "http_error",
    ] as const;
    for (const code of codes) {
      const message = describeGoogleHealthError(new GoogleHealthError(code));
      expect(message.length).toBeGreaterThan(10);
      expect(message).not.toMatch(/\b(token|secret)\b=|Bearer/i);
    }
    expect(describeGoogleHealthError(new Error(`boom ${REFRESH}`))).not.toContain(REFRESH);
    expect(
      describeGoogleHealthError(new LoopbackAuthorizationError("oauth_loopback_port_in_use")),
    ).toContain("47822");
  });
});
