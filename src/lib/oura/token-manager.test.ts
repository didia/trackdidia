import { describe, expect, it } from "vitest";
import { createMemoryOuraCredentialStore, type OuraCredentialStore } from "./credential-store";
import { OuraError } from "./errors";
import { createOuraTokenManager } from "./token-manager";
import { createFakeHttp, jsonResponse, makeTokens, NOW, TEST_CLIENT } from "./oura-test-helpers";

const expired = () => makeTokens({ expiresAt: new Date(NOW.getTime() - 1000).toISOString() });

/** A token endpoint that hands out refresh-1, refresh-2... and rejects reuse like Oura does. */
const createRotatingServer = () => {
  let current = "refresh-old";
  let issued = 0;
  return createFakeHttp(async (request) => {
    const params = new URLSearchParams(request.body ?? "");
    await Promise.resolve();
    if (params.get("refresh_token") !== current) {
      return jsonResponse(400, { error: "invalid_grant" });
    }
    issued += 1;
    current = `refresh-${issued}`;
    return jsonResponse(200, {
      access_token: `access-${issued}`,
      refresh_token: current,
      expires_in: 86_400,
      token_type: "bearer",
    });
  });
};

describe("createOuraTokenManager", () => {
  it("returns a still-valid stored token without any network call", async () => {
    const store = createMemoryOuraCredentialStore({ client: TEST_CLIENT, tokens: makeTokens() });
    const { http, requests } = createFakeHttp(() => jsonResponse(500, {}));
    const manager = createOuraTokenManager({ store, http, now: () => NOW });
    expect(await manager.getAccessToken()).toBe("access-old");
    expect(requests).toHaveLength(0);
  });

  it("refreshes an expired token, sends the secret in the form body and stores the rotation", async () => {
    const store = createMemoryOuraCredentialStore({ client: TEST_CLIENT, tokens: expired() });
    const { http, requests } = createRotatingServer();
    const manager = createOuraTokenManager({ store, http, now: () => NOW });

    expect(await manager.getAccessToken()).toBe("access-1");

    const body = new URLSearchParams(requests[0].body);
    expect(requests[0].url).toBe("https://api.ouraring.com/oauth/token");
    expect(body.get("grant_type")).toBe("refresh_token");
    expect(body.get("refresh_token")).toBe("refresh-old");
    expect(body.get("client_id")).toBe(TEST_CLIENT.clientId);
    expect(body.get("client_secret")).toBe(TEST_CLIENT.clientSecret);
    expect(await store.loadTokens()).toMatchObject({
      accessToken: "access-1",
      refreshToken: "refresh-1",
      expiresAt: new Date(NOW.getTime() + 86_400_000).toISOString(),
    });
  });

  it("serializes concurrent refreshes so the single-use refresh token is spent once", async () => {
    const store = createMemoryOuraCredentialStore({ client: TEST_CLIENT, tokens: expired() });
    const server = createRotatingServer();
    // Two independent managers (as two sync paths would create) share the module-level queue.
    const a = createOuraTokenManager({ store, http: server.http, now: () => NOW });
    const b = createOuraTokenManager({ store, http: server.http, now: () => NOW });

    const results = await Promise.all([
      a.getAccessToken(),
      b.getAccessToken(),
      a.refreshAfterRejection("access-old"),
      b.refreshAfterRejection("access-old"),
    ]);

    expect(server.requests).toHaveLength(1);
    expect(new Set(results)).toEqual(new Set(["access-1"]));
    expect((await store.loadTokens())?.refreshToken).toBe("refresh-1");
  });

  it("does not hand out the new access token until the rotated pair is persisted", async () => {
    const inner = createMemoryOuraCredentialStore({ client: TEST_CLIENT, tokens: expired() });
    const order: string[] = [];
    const store: OuraCredentialStore = {
      ...inner,
      saveTokens: async (tokens) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        order.push(`saved:${tokens.refreshToken}`);
        await inner.saveTokens(tokens);
      },
    };
    const { http } = createRotatingServer();
    const manager = createOuraTokenManager({ store, http, now: () => NOW });
    const token = await manager.getAccessToken();
    order.push(`returned:${token}`);
    expect(order).toEqual(["saved:refresh-1", "returned:access-1"]);
  });

  it("drops the connection when the rotated token cannot be stored", async () => {
    const inner = createMemoryOuraCredentialStore({ client: TEST_CLIENT, tokens: expired() });
    const store: OuraCredentialStore = {
      ...inner,
      saveTokens: async () => {
        throw new OuraError("vault_unavailable");
      },
    };
    const { http } = createRotatingServer();
    const manager = createOuraTokenManager({ store, http, now: () => NOW });
    await expect(manager.getAccessToken()).rejects.toMatchObject({ code: "token_persist_failed" });
    // The burned refresh token is gone, so the next call does not try (and fail) to reuse it.
    expect(await inner.loadTokens()).toBeNull();
  });

  it("keeps the stored tokens on a refresh 4xx that is not invalid_grant", async () => {
    const store = createMemoryOuraCredentialStore({ client: TEST_CLIENT, tokens: expired() });
    const { http } = createFakeHttp(() => ({ status: 403, body: "<html>blocked</html>" }));
    const manager = createOuraTokenManager({ store, http, now: () => NOW });
    await expect(manager.getAccessToken()).rejects.toMatchObject({ code: "api_error" });
    expect(await store.loadTokens()).toMatchObject({ refreshToken: "refresh-old" });
  });

  it("clears the tokens and reports needs_reconnect on invalid_grant, without looping", async () => {
    const store = createMemoryOuraCredentialStore({ client: TEST_CLIENT, tokens: expired() });
    const { http, requests } = createFakeHttp(() => jsonResponse(400, { error: "invalid_grant" }));
    const manager = createOuraTokenManager({ store, http, now: () => NOW });

    await expect(manager.getAccessToken()).rejects.toMatchObject({ code: "needs_reconnect" });
    expect(await store.loadTokens()).toBeNull();
    await expect(manager.getAccessToken()).rejects.toMatchObject({ code: "not_connected" });
    expect(requests).toHaveLength(1);
  });

  it("keeps the tokens when Oura rejects the client secret", async () => {
    const store = createMemoryOuraCredentialStore({ client: TEST_CLIENT, tokens: expired() });
    const { http } = createFakeHttp(() => jsonResponse(401, { error: "invalid_client" }));
    const manager = createOuraTokenManager({ store, http, now: () => NOW });
    await expect(manager.getAccessToken()).rejects.toMatchObject({ code: "invalid_client" });
    expect(await store.loadTokens()).not.toBeNull();
  });

  it("keeps the tokens on a transient server failure", async () => {
    const store = createMemoryOuraCredentialStore({ client: TEST_CLIENT, tokens: expired() });
    const { http } = createFakeHttp(() => jsonResponse(503, { detail: "down" }));
    const manager = createOuraTokenManager({ store, http, now: () => NOW });
    await expect(manager.getAccessToken()).rejects.toMatchObject({ code: "api_error" });
    expect(await store.loadTokens()).not.toBeNull();
  });

  it("requires connected tokens and configured client credentials", async () => {
    const { http } = createFakeHttp(() => jsonResponse(500, {}));
    const noTokens = createOuraTokenManager({
      store: createMemoryOuraCredentialStore({ client: TEST_CLIENT }),
      http,
      now: () => NOW,
    });
    await expect(noTokens.getAccessToken()).rejects.toMatchObject({ code: "not_connected" });
    const noClient = createOuraTokenManager({
      store: createMemoryOuraCredentialStore({ tokens: expired() }),
      http,
      now: () => NOW,
    });
    await expect(noClient.getAccessToken()).rejects.toMatchObject({ code: "not_configured" });
  });

  it("rejects a token response without a rotated refresh token", async () => {
    const store = createMemoryOuraCredentialStore({ client: TEST_CLIENT, tokens: expired() });
    const { http } = createFakeHttp(() => jsonResponse(200, { access_token: "only-access" }));
    const manager = createOuraTokenManager({ store, http, now: () => NOW });
    await expect(manager.getAccessToken()).rejects.toMatchObject({ code: "invalid_response" });
  });
});
