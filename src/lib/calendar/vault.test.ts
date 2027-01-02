import { beforeEach, expect, it, vi } from "vitest";
const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("../storage/factory", () => ({ isTauriRuntime: () => true }));
import { loadCalendarVaultSecret } from "./vault";

beforeEach(() => invokeMock.mockReset());

it("distinguishes missing credentials from a vault read failure", async () => {
  invokeMock.mockResolvedValueOnce(null);
  expect(await loadCalendarVaultSecret("calendar_credentials")).toBeNull();
  invokeMock.mockRejectedValueOnce("Vault load failed: native detail");
  await expect(loadCalendarVaultSecret("calendar_credentials")).rejects.toThrow(
    /^vault_unavailable$/,
  );
});
