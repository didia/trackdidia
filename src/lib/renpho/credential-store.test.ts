import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.hoisted(() => vi.fn());
const runtime = vi.hoisted(() => ({ tauri: true }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("../storage/factory", () => ({ isTauriRuntime: () => runtime.tauri }));

import {
  createVaultRenphoCredentialStore,
  parseRenphoClient,
  parseRenphoSession,
} from "./credential-store";
import { OWN_ID, TEST_CLIENT } from "./renpho-test-helpers";

const SESSION = { token: "fake-token", userId: OWN_ID, friendId: null, expiresAt: null };

beforeEach(() => {
  invokeMock.mockReset();
  runtime.tauri = true;
});

describe("vault-backed RENPHO credential store", () => {
  it("keeps the account and the session in two entries of the OS vault", async () => {
    const store = createVaultRenphoCredentialStore();
    await store.saveClient(TEST_CLIENT);
    await store.saveSession(SESSION);
    await store.clearSession();
    await store.clearClient();
    expect(invokeMock.mock.calls.map(([command, args]) => [command, args.kind])).toEqual([
      ["vault_store_secret", "renpho_client"],
      ["vault_store_secret", "renpho_session"],
      ["vault_delete_secret", "renpho_session"],
      ["vault_delete_secret", "renpho_client"],
    ]);
    expect(JSON.parse(invokeMock.mock.calls[0][1].secret)).toEqual(TEST_CLIENT);
    expect(JSON.parse(invokeMock.mock.calls[1][1].secret)).toEqual(SESSION);
  });

  it("reads back what it stored and ignores missing or damaged entries", async () => {
    const store = createVaultRenphoCredentialStore();
    invokeMock.mockResolvedValueOnce(JSON.stringify(SESSION));
    expect(await store.loadSession()).toEqual(SESSION);
    invokeMock.mockResolvedValueOnce(null);
    expect(await store.loadClient()).toBeNull();
    expect(parseRenphoClient("{not json")).toBeNull();
    expect(parseRenphoClient('{"email":"a@example.com"}')).toBeNull();
    expect(parseRenphoSession('{"token":"t"}')).toBeNull();
  });

  it("reports a locked vault instead of 'no account', without the vault's own text", async () => {
    invokeMock.mockRejectedValue("locked: details");
    const error = await createVaultRenphoCredentialStore()
      .loadClient()
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "vault_unavailable", message: "vault_unavailable" });
  });

  it("stores nothing in the browser preview", async () => {
    runtime.tauri = false;
    const store = createVaultRenphoCredentialStore();
    await expect(store.saveClient(TEST_CLIENT)).rejects.toMatchObject({ code: "browser_preview" });
    expect(await store.loadClient()).toBeNull();
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
