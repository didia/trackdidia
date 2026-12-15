import { describe, expect, it } from "vitest";
import {
  buildOuraAuthorizeUrl,
  exchangeOuraAuthorizationCode,
  OURA_SCOPE_PARAM,
  refreshOuraTokens,
  revokeOuraAccessToken,
} from "./oauth";
import { createFakeHttp, jsonResponse, NOW, TEST_CLIENT } from "./oura-test-helpers";

describe("buildOuraAuthorizeUrl", () => {
  it("builds the authorization-code URL with the exact localhost redirect and PKCE", () => {
    const url = new URL(
      buildOuraAuthorizeUrl({
        clientId: "cid",
        redirectUri: "http://localhost:47822/oauth/callback",
        state: "st",
        codeChallenge: "chal",
      }),
    );
    expect(url.origin + url.pathname).toBe("https://cloud.ouraring.com/oauth/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: "cid",
      redirect_uri: "http://localhost:47822/oauth/callback",
      scope: "email personal daily",
      state: "st",
      code_challenge: "chal",
      code_challenge_method: "S256",
    });
    expect(OURA_SCOPE_PARAM).not.toContain("heartrate");
  });
});

describe("token requests", () => {
  it("exchanges a code with the secret in the form body", async () => {
    const { http, requests } = createFakeHttp(() =>
      jsonResponse(200, {
        access_token: "a",
        refresh_token: "r",
        expires_in: 100,
        token_type: "bearer",
      }),
    );
    const tokens = await exchangeOuraAuthorizationCode(
      http,
      {
        ...TEST_CLIENT,
        code: "c",
        redirectUri: "http://localhost:47822/oauth/callback",
        codeVerifier: "v",
      },
      NOW,
    );
    expect(tokens).toEqual({
      accessToken: "a",
      refreshToken: "r",
      expiresAt: new Date(NOW.getTime() + 100_000).toISOString(),
      scope: "email personal daily",
    });
    expect(requests[0].method).toBe("POST");
    expect(requests[0].headers["Content-Type"]).toBe("application/x-www-form-urlencoded");
    expect(Object.fromEntries(new URLSearchParams(requests[0].body))).toEqual({
      grant_type: "authorization_code",
      code: "c",
      redirect_uri: "http://localhost:47822/oauth/callback",
      client_id: TEST_CLIENT.clientId,
      client_secret: TEST_CLIENT.clientSecret,
      code_verifier: "v",
    });
  });

  it("maps failures to typed errors that never contain the secret, code or body", async () => {
    const cases: Array<[number, unknown, string]> = [
      [400, { error: "invalid_grant" }, "authorization_failed"],
      [401, { error: "invalid_client" }, "invalid_client"],
      [429, {}, "rate_limited"],
      [503, {}, "api_error"],
      [400, { error: "invalid_request" }, "authorization_failed"],
    ];
    for (const [status, body, code] of cases) {
      const { http } = createFakeHttp(() => jsonResponse(status, body));
      const failure = await exchangeOuraAuthorizationCode(
        http,
        { ...TEST_CLIENT, code: "one-time-code-123", redirectUri: "r" },
        NOW,
      ).catch((error: unknown) => error);
      expect(failure).toMatchObject({ code });
      const text = JSON.stringify([String(failure), (failure as Error).stack ?? ""]);
      expect(text).not.toContain(TEST_CLIENT.clientSecret);
      expect(text).not.toContain("one-time-code-123");
    }
  });

  it("treats invalid_grant on refresh as needs_reconnect", async () => {
    const { http } = createFakeHttp(() => jsonResponse(400, { error: "invalid_grant" }));
    await expect(
      refreshOuraTokens(http, { ...TEST_CLIENT, refreshToken: "r", scope: "daily" }, NOW),
    ).rejects.toMatchObject({ code: "needs_reconnect" });
  });

  it.each([400, 401, 403, 408])(
    "does not treat a %i without invalid_grant as a dead refresh token",
    async (status) => {
      const { http } = createFakeHttp(() => jsonResponse(status, { error: "invalid_request" }));
      await expect(
        refreshOuraTokens(http, { ...TEST_CLIENT, refreshToken: "r", scope: "daily" }, NOW),
      ).rejects.toMatchObject({ code: "api_error", status });
    },
  );

  it("keeps the previous scope when a refresh response omits it", async () => {
    const { http } = createFakeHttp(() =>
      jsonResponse(200, { access_token: "a", refresh_token: "r2" }),
    );
    const tokens = await refreshOuraTokens(
      http,
      { ...TEST_CLIENT, refreshToken: "r", scope: "daily" },
      NOW,
    );
    expect(tokens.scope).toBe("daily");
  });
});

describe("revokeOuraAccessToken", () => {
  it("calls the revoke endpoint and never throws", async () => {
    const ok = createFakeHttp(() => ({ status: 200, body: "" }));
    expect(await revokeOuraAccessToken(ok.http, "tok")).toBe(true);
    expect(ok.requests[0].url).toBe("https://api.ouraring.com/oauth/revoke?access_token=tok");
    const failing = createFakeHttp(() => {
      throw new Error("offline");
    });
    expect(await revokeOuraAccessToken(failing.http, "tok")).toBe(false);
  });
});
