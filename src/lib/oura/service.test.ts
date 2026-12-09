import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

import { LoopbackAuthorizationError } from "../oauth/loopback-authorization";
import type { ProviderHttpRequest } from "../provider-http";
import { createMemoryOuraCredentialStore } from "./credential-store";
import { describeOuraError, OuraError, type OuraErrorCode } from "./errors";
import { connectOura, disconnectOura, fetchOuraDailyRecords } from "./service";
import {
  createFakeHttp,
  jsonResponse,
  makeTokens,
  NOW,
  SECRET_MARKERS,
  TEST_CLIENT,
} from "./oura-test-helpers";

const route = (request: ProviderHttpRequest): string =>
  new URL(request.url).pathname.split("/").pop() ?? "";

const healthyServer = () =>
  createFakeHttp((request) => {
    switch (route(request)) {
      case "daily_sleep":
        return jsonResponse(200, { data: [{ day: "2026-03-09", score: 80 }], next_token: null });
      case "sleep":
        return jsonResponse(200, {
          data: [
            {
              id: "s1",
              day: "2026-03-09",
              type: "long_sleep",
              bedtime_start: "2026-03-08T23:00:00+01:00",
              bedtime_end: "2026-03-09T07:00:00+01:00",
              total_sleep_duration: 27_000,
            },
          ],
          next_token: null,
        });
      case "daily_readiness":
        return jsonResponse(200, { data: [{ day: "2026-03-09", score: 70 }], next_token: null });
      case "daily_activity":
        return jsonResponse(200, {
          data: [
            { day: "2026-03-09", steps: 5000, active_calories: 300, total_calories: 2300 },
            { day: "2026-03-11", steps: 1, active_calories: 1, total_calories: 1 },
          ],
          next_token: null,
        });
      default:
        return jsonResponse(404, {});
    }
  });

describe("fetchOuraDailyRecords", () => {
  it("maps the four endpoints, stamps fetchedAt from the injected clock and filters the range", async () => {
    const store = createMemoryOuraCredentialStore({ client: TEST_CLIENT, tokens: makeTokens() });
    const { http, requests } = healthyServer();
    const result = await fetchOuraDailyRecords({
      from: "2026-03-08",
      to: "2026-03-10",
      store,
      http,
      now: () => NOW,
    });
    expect(result.needsReconnect).toBeUndefined();
    expect(result.records).toHaveLength(1);
    expect(result.records[0]).toMatchObject({
      source: "oura",
      date: "2026-03-09",
      sleepMinutes: 450,
      sleepScore: 80,
      readinessScore: 70,
      steps: 5000,
      fetchedAt: NOW.toISOString(),
    });
    // end_date is asked one day later; the out-of-range day is dropped locally.
    expect(new URL(requests[0].url).searchParams.get("end_date")).toBe("2026-03-11");
    expect(requests.map(route)).toEqual([
      "daily_sleep",
      "sleep",
      "daily_readiness",
      "daily_activity",
    ]);
  });

  it("returns needsReconnect when the refresh token is dead", async () => {
    const store = createMemoryOuraCredentialStore({
      client: TEST_CLIENT,
      tokens: makeTokens({ expiresAt: new Date(NOW.getTime() - 1000).toISOString() }),
    });
    const { http } = createFakeHttp(() => jsonResponse(400, { error: "invalid_grant" }));
    expect(
      await fetchOuraDailyRecords({
        from: "2026-03-08",
        to: "2026-03-10",
        store,
        http,
        now: () => NOW,
      }),
    ).toEqual({ records: [], needsReconnect: true });
  });

  it("returns needsReconnect without a network call when there are no tokens", async () => {
    const store = createMemoryOuraCredentialStore({ client: TEST_CLIENT });
    const { http, requests } = createFakeHttp(() => jsonResponse(500, {}));
    expect(
      await fetchOuraDailyRecords({ from: "2026-03-08", to: "2026-03-10", store, http }),
    ).toEqual({ records: [], needsReconnect: true });
    expect(requests).toHaveLength(0);
  });

  it("throws typed errors for non-reconnect failures", async () => {
    const store = createMemoryOuraCredentialStore({ client: TEST_CLIENT, tokens: makeTokens() });
    const limited = createFakeHttp(() => jsonResponse(429, {}, { retryAfterSeconds: 120 }));
    await expect(
      fetchOuraDailyRecords({ from: "2026-03-08", to: "2026-03-10", store, http: limited.http }),
    ).rejects.toMatchObject({ code: "rate_limited" });
    const noClient = createMemoryOuraCredentialStore({
      tokens: makeTokens({ expiresAt: new Date(0).toISOString() }),
    });
    await expect(
      fetchOuraDailyRecords({
        from: "2026-03-08",
        to: "2026-03-10",
        store: noClient,
        http: limited.http,
      }),
    ).rejects.toMatchObject({ code: "not_configured" });
  });

  it("never exposes the secret or tokens in a failure", async () => {
    const store = createMemoryOuraCredentialStore({
      client: TEST_CLIENT,
      tokens: makeTokens({ expiresAt: new Date(0).toISOString() }),
    });
    // The provider echoes secrets back in its error body: they must not reach the error.
    const { http } = createFakeHttp(() =>
      jsonResponse(500, { detail: `${TEST_CLIENT.clientSecret} access-old refresh-old` }),
    );
    const failure = await fetchOuraDailyRecords({
      from: "2026-03-08",
      to: "2026-03-10",
      store,
      http,
      now: () => NOW,
    }).catch((error: unknown) => error);
    const text = JSON.stringify([
      String(failure),
      (failure as Error).stack,
      describeOuraError(failure),
    ]);
    for (const marker of SECRET_MARKERS) expect(text).not.toContain(marker);
  });
});

describe("connectOura", () => {
  const authorizeOk = vi.fn(async (options: { buildAuthorizeUrl: (c: never) => string }) => {
    void options;
    return {
      code: "auth-code",
      redirectUri: "http://localhost:47822/oauth/callback",
      codeVerifier: "verifier",
    };
  });

  it("runs the localhost-redirect flow, stores tokens and labels the account", async () => {
    const store = createMemoryOuraCredentialStore({ client: TEST_CLIENT });
    const { http, requests } = createFakeHttp((request) =>
      request.url.endsWith("/oauth/token")
        ? jsonResponse(200, { access_token: "acc", refresh_token: "ref", expires_in: 86_400 })
        : jsonResponse(200, { id: "u1", email: "person@example.test" }),
    );
    const authorize = vi.fn(async (options: Record<string, unknown>) => {
      const build = options.buildAuthorizeUrl as (c: {
        redirectUri: string;
        state: string;
        codeChallenge?: string;
      }) => string;
      const url = new URL(build({ redirectUri: "x", state: "st", codeChallenge: "ch" }));
      expect(url.searchParams.get("redirect_uri")).toBe("http://localhost:47822/oauth/callback");
      expect(url.searchParams.get("client_id")).toBe(TEST_CLIENT.clientId);
      return {
        code: "auth-code",
        redirectUri: "http://localhost:47822/oauth/callback",
        codeVerifier: "v",
      };
    });

    const info = await connectOura({ store, http, now: () => NOW, authorize: authorize as never });

    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: "oura",
        fixedPort: 47822,
        redirectHost: "localhost",
        usePkce: true,
      }),
    );
    expect(info).toEqual({
      source: "oura",
      connected: true,
      accountLabel: "p***@example.test",
      connectedAt: NOW.toISOString(),
      needsReconnect: false,
      lastError: null,
    });
    expect(await store.loadTokens()).toMatchObject({ accessToken: "acc", refreshToken: "ref" });
    const exchange = new URLSearchParams(requests[0].body);
    expect(exchange.get("code")).toBe("auth-code");
    expect(exchange.get("code_verifier")).toBe("v");
    expect(exchange.get("client_secret")).toBe(TEST_CLIENT.clientSecret);
  });

  it("still connects when the account label cannot be read", async () => {
    const store = createMemoryOuraCredentialStore({ client: TEST_CLIENT });
    const { http } = createFakeHttp((request) =>
      request.url.endsWith("/oauth/token")
        ? jsonResponse(200, { access_token: "acc", refresh_token: "ref" })
        : jsonResponse(401, {}),
    );
    const info = await connectOura({
      store,
      http,
      now: () => NOW,
      authorize: authorizeOk as never,
    });
    expect(info.accountLabel).toBe("Oura");
    expect(info.connected).toBe(true);
  });

  it("requires client credentials and propagates authorization failures", async () => {
    const { http } = createFakeHttp(() => jsonResponse(500, {}));
    await expect(
      connectOura({
        store: createMemoryOuraCredentialStore(),
        http,
        authorize: authorizeOk as never,
      }),
    ).rejects.toMatchObject({ code: "not_configured" });
    const denied = vi.fn(async () => {
      throw new LoopbackAuthorizationError("access_denied");
    });
    const store = createMemoryOuraCredentialStore({ client: TEST_CLIENT });
    const failure = await connectOura({ store, http, authorize: denied as never }).catch(
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(LoopbackAuthorizationError);
    expect(describeOuraError(failure)).toContain("refusée");
    expect(await store.loadTokens()).toBeNull();
  });
});

describe("disconnectOura", () => {
  it("revokes best-effort, wipes tokens and keeps the client unless asked", async () => {
    const store = createMemoryOuraCredentialStore({ client: TEST_CLIENT, tokens: makeTokens() });
    const { http, requests } = createFakeHttp(() => ({ status: 200, body: "" }));
    expect(await disconnectOura({ store, http })).toEqual({ revoked: true });
    expect(requests[0].url).toContain("/oauth/revoke?access_token=access-old");
    expect(await store.loadTokens()).toBeNull();
    expect(await store.loadClient()).toEqual(TEST_CLIENT);

    await disconnectOura({ store, http, forgetClientCredentials: true });
    expect(await store.loadClient()).toBeNull();
  });

  it("wipes the vault even when revocation fails", async () => {
    const store = createMemoryOuraCredentialStore({ client: TEST_CLIENT, tokens: makeTokens() });
    const { http } = createFakeHttp(() => {
      throw new Error("offline");
    });
    expect(await disconnectOura({ store, http })).toEqual({ revoked: false });
    expect(await store.loadTokens()).toBeNull();
  });
});

describe("describeOuraError", () => {
  it("has a French message for every error code and a safe default", () => {
    const codes: OuraErrorCode[] = [
      "not_configured",
      "not_connected",
      "needs_reconnect",
      "invalid_client",
      "authorization_failed",
      "vault_unavailable",
      "token_persist_failed",
      "connection_changed",
      "forbidden",
      "rate_limited",
      "timeout",
      "network",
      "api_error",
      "invalid_response",
      "browser_preview",
    ];
    for (const code of codes) {
      const message = describeOuraError(new OuraError(code));
      expect(message.length).toBeGreaterThan(10);
      expect(message).not.toContain(code);
    }
    expect(describeOuraError("a thrown string")).toBe(
      describeOuraError(new OuraError("api_error")),
    );
  });
});

/** A promise the test resolves by hand, to hold one provider call in flight. */
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

describe("connection epoch (connect / disconnect against an in-flight refresh)", () => {
  const range = { from: "2026-03-08", to: "2026-03-10" };
  const expired = () => makeTokens({ expiresAt: new Date(NOW.getTime() - 1000).toISOString() });
  const authorize = (async () => ({
    code: "auth-code",
    redirectUri: "http://localhost:47822/oauth/callback",
    codeVerifier: "v",
  })) as never;
  const rotated = jsonResponse(200, {
    access_token: "access-rotated",
    refresh_token: "refresh-rotated",
    expires_in: 86_400,
  });
  const reconnected = jsonResponse(200, {
    access_token: "access-new",
    refresh_token: "refresh-new",
    expires_in: 86_400,
  });

  /** The refresh call hangs until released; the code exchange answers at once. */
  const heldRefreshServer = () => {
    const refresh = deferred<ReturnType<typeof jsonResponse>>();
    const started = deferred<void>();
    const server = createFakeHttp((request) => {
      if (!request.url.endsWith("/oauth/token")) return jsonResponse(200, { data: [] });
      if (new URLSearchParams(request.body).get("grant_type") === "refresh_token") {
        started.resolve();
        return refresh.promise;
      }
      return reconnected;
    });
    return { ...server, refresh, refreshStarted: started.promise };
  };

  it.each([
    ["is rejected with invalid_grant", jsonResponse(400, { error: "invalid_grant" })],
    ["succeeds", rotated],
  ])("keeps the reconnected tokens when the stale refresh %s", async (_label, answer) => {
    const store = createMemoryOuraCredentialStore({ client: TEST_CLIENT, tokens: expired() });
    const server = heldRefreshServer();
    const deps = { store, http: server.http, now: () => NOW };
    const fetch = fetchOuraDailyRecords({ ...range, ...deps }).catch((error: unknown) => error);
    await server.refreshStarted;

    const connect = connectOura({ ...deps, authorize });
    // Let the code exchange finish: the commit now waits behind the refresh.
    await new Promise((done) => setTimeout(done, 0));
    server.refresh.resolve(answer);
    await connect;
    // Assert only once the stale refresh has run its tail.
    await fetch;

    expect(await store.loadTokens()).toMatchObject({
      accessToken: "access-new",
      refreshToken: "refresh-new",
    });
  });

  it("revokes the rotated pair and sends nothing more when disconnected mid-refresh", async () => {
    const store = createMemoryOuraCredentialStore({ client: TEST_CLIENT, tokens: expired() });
    const server = heldRefreshServer();
    const deps = { store, http: server.http, now: () => NOW };
    const fetch = fetchOuraDailyRecords({ ...range, ...deps }).catch((error: unknown) => error);
    await server.refreshStarted;

    const disconnect = disconnectOura(deps);
    server.refresh.resolve(rotated);

    expect(await disconnect).toEqual({ revoked: true });
    expect(await fetch).toMatchObject({ code: "connection_changed" });
    expect(await store.loadTokens()).toBeNull();
    const urls = server.requests.map((request) => request.url);
    expect(urls.filter((url) => url.includes("/revoke"))).toEqual([
      "https://api.ouraring.com/oauth/revoke?access_token=access-rotated",
    ]);
    expect(urls.filter((url) => url.includes("/usercollection/"))).toEqual([]);
  });

  it("discards a fetch disconnected between two data requests", async () => {
    const store = createMemoryOuraCredentialStore({ client: TEST_CLIENT, tokens: makeTokens() });
    const first = deferred<ReturnType<typeof jsonResponse>>();
    const started = deferred<void>();
    const { http, requests } = createFakeHttp((request) => {
      if (request.url.includes("/revoke")) return { status: 200, body: "" };
      started.resolve();
      return first.promise;
    });
    const fetch = fetchOuraDailyRecords({ ...range, store, http, now: () => NOW }).catch(
      (error: unknown) => error,
    );
    await started.promise;
    await disconnectOura({ store, http });
    first.resolve(jsonResponse(200, { data: [] }));

    expect(await fetch).toMatchObject({ code: "connection_changed" });
    expect(requests.filter((r) => r.url.includes("/usercollection/"))).toHaveLength(1);
  });

  it("saves nothing, and revokes the new grant, when disconnected while connect waits", async () => {
    const store = createMemoryOuraCredentialStore({ client: TEST_CLIENT });
    const browser = deferred<void>();
    const opened = deferred<void>();
    const { http, requests } = createFakeHttp((request) =>
      request.url.endsWith("/oauth/token") ? reconnected : { status: 200, body: "" },
    );
    const connect = connectOura({
      store,
      http,
      now: () => NOW,
      authorize: (async () => {
        opened.resolve();
        await browser.promise;
        return { code: "c", redirectUri: "http://localhost:47822/oauth/callback" };
      }) as never,
    }).catch((error: unknown) => error);
    await opened.promise;
    await disconnectOura({ store, http });
    browser.resolve();

    expect(await connect).toMatchObject({ code: "connection_changed" });
    expect(await store.loadTokens()).toBeNull();
    expect(requests.at(-1)?.url).toContain("/oauth/revoke?access_token=access-new");
  });
});
