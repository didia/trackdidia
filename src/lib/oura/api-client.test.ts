import { describe, expect, it, vi } from "vitest";
import { createOuraApiClient, OURA_MAX_RATE_LIMIT_RETRIES } from "./api-client";
import { createMemoryOuraCredentialStore } from "./credential-store";
import { createOuraTokenManager } from "./token-manager";
import { createFakeHttp, jsonResponse, makeTokens, NOW, TEST_CLIENT } from "./oura-test-helpers";
import type { ProviderHttpRequest, ProviderHttpResponse } from "../provider-http";

const setup = (
  handler: (request: ProviderHttpRequest, index: number) => ProviderHttpResponse,
  sleep = vi.fn(async () => undefined),
) => {
  const store = createMemoryOuraCredentialStore({ client: TEST_CLIENT, tokens: makeTokens() });
  const fake = createFakeHttp(handler);
  const tokens = createOuraTokenManager({ store, http: fake.http, now: () => NOW });
  const api = createOuraApiClient({ http: fake.http, tokens, sleep });
  return { api, store, sleep, ...fake };
};

const isTokenCall = (request: ProviderHttpRequest) => request.url.endsWith("/oauth/token");
const RANGE = { startDate: "2026-03-01", endDate: "2026-03-10" };

describe("createOuraApiClient", () => {
  it("requests a collection with date params and a bearer token", async () => {
    const { api, requests } = setup(() =>
      jsonResponse(200, { data: [{ day: "2026-03-01" }], next_token: null }),
    );
    expect(await api.getCollection("daily_sleep", RANGE)).toEqual([{ day: "2026-03-01" }]);
    const url = new URL(requests[0].url);
    expect(url.origin + url.pathname).toBe(
      "https://api.ouraring.com/v2/usercollection/daily_sleep",
    );
    expect(url.searchParams.get("start_date")).toBe("2026-03-01");
    expect(url.searchParams.get("end_date")).toBe("2026-03-10");
    expect(url.searchParams.has("next_token")).toBe(false);
    expect(requests[0].headers.Authorization).toBe("Bearer access-old");
  });

  it("follows next_token across pages", async () => {
    const { api, requests } = setup((request) => {
      const token = new URL(request.url).searchParams.get("next_token");
      if (!token) return jsonResponse(200, { data: [{ n: 1 }], next_token: "page-2" });
      if (token === "page-2") return jsonResponse(200, { data: [{ n: 2 }], next_token: "page-3" });
      return jsonResponse(200, { data: [{ n: 3 }], next_token: null });
    });
    expect(await api.getCollection("sleep", RANGE)).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
    expect(requests).toHaveLength(3);
  });

  it("refreshes once on 401 and retries with the rotated token", async () => {
    const { api, requests, store } = setup((request) => {
      if (isTokenCall(request)) {
        return jsonResponse(200, {
          access_token: "access-new",
          refresh_token: "refresh-new",
          expires_in: 86_400,
        });
      }
      return request.headers.Authorization === "Bearer access-new"
        ? jsonResponse(200, { data: [{ ok: true }], next_token: null })
        : jsonResponse(401, { title: "Unauthorized" });
    });
    expect(await api.getCollection("daily_readiness", RANGE)).toEqual([{ ok: true }]);
    expect(requests.map((request) => request.url.includes("oauth/token"))).toEqual([
      false,
      true,
      false,
    ]);
    expect((await store.loadTokens())?.refreshToken).toBe("refresh-new");
  });

  it("reports needs_reconnect when the retried request is still 401", async () => {
    const { api, requests } = setup((request) =>
      isTokenCall(request)
        ? jsonResponse(200, { access_token: "access-new", refresh_token: "refresh-new" })
        : jsonResponse(401, {}),
    );
    await expect(api.getCollection("sleep", RANGE)).rejects.toMatchObject({
      code: "needs_reconnect",
    });
    // Exactly one refresh, never a loop.
    expect(requests.filter(isTokenCall)).toHaveLength(1);
  });

  it("waits for Retry-After on 429 and then succeeds", async () => {
    const { api, sleep } = setup((_request, index) =>
      index === 0
        ? jsonResponse(429, {}, { retryAfterSeconds: 7 })
        : jsonResponse(200, { data: [], next_token: null }),
    );
    expect(await api.getCollection("daily_activity", RANGE)).toEqual([]);
    expect(sleep).toHaveBeenCalledWith(7000);
  });

  it("gives up with rate_limited after bounded retries", async () => {
    const { api, requests, sleep } = setup(() => jsonResponse(429, {}, { retryAfterSeconds: 2 }));
    await expect(api.getCollection("sleep", RANGE)).rejects.toMatchObject({
      code: "rate_limited",
      retryAfterSeconds: 2,
    });
    expect(requests).toHaveLength(OURA_MAX_RATE_LIMIT_RETRIES + 1);
    expect(sleep).toHaveBeenCalledTimes(OURA_MAX_RATE_LIMIT_RETRIES);
  });

  it("does not block on a very long Retry-After", async () => {
    const { api, requests, sleep } = setup(() => jsonResponse(429, {}, { retryAfterSeconds: 600 }));
    await expect(api.getCollection("sleep", RANGE)).rejects.toMatchObject({
      code: "rate_limited",
      retryAfterSeconds: 600,
    });
    expect(requests).toHaveLength(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("maps 403 and other statuses to typed errors without the response body", async () => {
    const forbidden = setup(() => jsonResponse(403, { detail: "secret-detail-xyz" }));
    await expect(forbidden.api.getCollection("sleep", RANGE)).rejects.toMatchObject({
      code: "forbidden",
      message: "forbidden",
    });
    const broken = setup(() => jsonResponse(500, { detail: "secret-detail-xyz" }));
    await expect(broken.api.getCollection("sleep", RANGE)).rejects.toMatchObject({
      code: "api_error",
      status: 500,
    });
  });

  it("rejects payloads that are not a collection", async () => {
    for (const body of [{ nope: 1 }, [], null]) {
      const { api } = setup(() => jsonResponse(200, body));
      await expect(api.getCollection("sleep", RANGE)).rejects.toMatchObject({
        code: "invalid_response",
      });
    }
    const { api } = setup(() => ({ status: 200, body: "<html>" }));
    await expect(api.getCollection("sleep", RANGE)).rejects.toMatchObject({
      code: "invalid_response",
    });
  });

  it("stops paginating at the page cap", async () => {
    const { api } = setup(() => jsonResponse(200, { data: [], next_token: "again" }));
    await expect(api.getCollection("sleep", RANGE)).rejects.toMatchObject({
      code: "invalid_response",
    });
  });

  it("reads personal_info", async () => {
    const { api, requests } = setup(() =>
      jsonResponse(200, { id: "u1", email: "person@example.test" }),
    );
    expect(await api.getPersonalInfo()).toEqual({ id: "u1", email: "person@example.test" });
    expect(requests[0].url).toBe("https://api.ouraring.com/v2/usercollection/personal_info");
  });
});
