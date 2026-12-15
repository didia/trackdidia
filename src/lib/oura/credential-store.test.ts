import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("../storage/factory", () => ({ isTauriRuntime: () => true }));

import {
  createVaultOuraCredentialStore,
  parseOuraClientCredentials,
  parseOuraTokenSet,
} from "./credential-store";
import { makeTokens, TEST_CLIENT } from "./oura-test-helpers";

beforeEach(() => invokeMock.mockReset());

describe("vault-backed Oura credential store", () => {
  it("stores the client and the token pair as single vault entries of fixed kinds", async () => {
    invokeMock.mockResolvedValue(undefined);
    const store = createVaultOuraCredentialStore();
    await store.saveClient({ clientId: " id ", clientSecret: " secret " });
    await store.saveTokens(makeTokens());
    await store.clearTokens();
    await store.clearClient();
    expect(invokeMock.mock.calls.map(([command, args]) => [command, args.kind])).toEqual([
      ["vault_store_secret", "oura_client"],
      ["vault_store_secret", "oura_tokens"],
      ["vault_delete_secret", "oura_tokens"],
      ["vault_delete_secret", "oura_client"],
    ]);
    expect(JSON.parse(invokeMock.mock.calls[0][1].secret)).toEqual({
      clientId: "id",
      clientSecret: "secret",
    });
    expect(JSON.parse(invokeMock.mock.calls[1][1].secret)).toEqual(makeTokens());
  });

  it("round-trips stored values and returns null for missing or corrupt entries", async () => {
    const store = createVaultOuraCredentialStore();
    invokeMock.mockResolvedValueOnce(JSON.stringify(TEST_CLIENT));
    expect(await store.loadClient()).toEqual(TEST_CLIENT);
    invokeMock.mockResolvedValueOnce(null);
    expect(await store.loadTokens()).toBeNull();
    invokeMock.mockResolvedValueOnce("{not json");
    expect(await store.loadTokens()).toBeNull();
    expect(parseOuraClientCredentials('{"clientId":"x"}')).toBeNull();
    expect(
      parseOuraTokenSet('{"accessToken":"a","refreshToken":"r","expiresAt":"nope"}'),
    ).toBeNull();
  });

  it("surfaces a vault failure as vault_unavailable instead of 'not connected'", async () => {
    const store = createVaultOuraCredentialStore();
    // Only vault commands fail; any other invoke (not ours) is left alone.
    invokeMock.mockImplementation((command?: string) =>
      command?.startsWith("vault_")
        ? Promise.reject("Vault load failed: locked")
        : Promise.resolve(undefined),
    );
    await expect(store.loadTokens()).rejects.toMatchObject({
      code: "vault_unavailable",
      message: "vault_unavailable",
    });
    await expect(store.saveTokens(makeTokens())).rejects.toMatchObject({
      code: "vault_unavailable",
    });
  });
});
