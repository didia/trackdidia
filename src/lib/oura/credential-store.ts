/**
 * Where the Oura client id/secret and the OAuth token set live. Same OS-vault pattern as the
 * calendar refresh token (`src/lib/calendar/vault.ts`, `src-tauri/src/vault.rs`), with two fixed
 * kinds (there is a single Oura connection):
 *
 * - `oura_client`: JSON `{ clientId, clientSecret }` entered in Settings.
 * - `oura_tokens`: JSON `{ accessToken, refreshToken, expiresAt, scope }`. Oura refresh tokens
 *   are single-use, so access and refresh token are always written together in ONE entry: a
 *   reader can never see a new access token paired with an already-consumed refresh token.
 *
 * Nothing here ever reaches SQLite, the settings row, logs or error messages.
 */
import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "../storage/factory";
import { OuraError } from "./errors";

export interface OuraClientCredentials {
  clientId: string;
  clientSecret: string;
}

export interface OuraTokenSet {
  accessToken: string;
  refreshToken: string;
  /** ISO UTC instant after which the access token must not be used. */
  expiresAt: string;
  scope: string;
}

/** Injectable by the sync orchestrator and the Settings screen (tests use an in-memory one). */
export interface OuraCredentialStore {
  loadClient(): Promise<OuraClientCredentials | null>;
  saveClient(client: OuraClientCredentials): Promise<void>;
  clearClient(): Promise<void>;
  loadTokens(): Promise<OuraTokenSet | null>;
  /** Must be atomic: access and refresh token replace the previous pair together. */
  saveTokens(tokens: OuraTokenSet): Promise<void>;
  clearTokens(): Promise<void>;
}

export type OuraVaultKind = "oura_client" | "oura_tokens";

const nonEmpty = (value: unknown): value is string => typeof value === "string" && value !== "";

export const parseOuraClientCredentials = (raw: string | null): OuraClientCredentials | null => {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<OuraClientCredentials> | null;
    if (!parsed || !nonEmpty(parsed.clientId) || !nonEmpty(parsed.clientSecret)) return null;
    return { clientId: parsed.clientId, clientSecret: parsed.clientSecret };
  } catch {
    return null;
  }
};

export const parseOuraTokenSet = (raw: string | null): OuraTokenSet | null => {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<OuraTokenSet> | null;
    if (
      !parsed ||
      !nonEmpty(parsed.accessToken) ||
      !nonEmpty(parsed.refreshToken) ||
      !nonEmpty(parsed.expiresAt) ||
      Number.isNaN(Date.parse(parsed.expiresAt))
    ) {
      return null;
    }
    return {
      accessToken: parsed.accessToken,
      refreshToken: parsed.refreshToken,
      expiresAt: parsed.expiresAt,
      scope: typeof parsed.scope === "string" ? parsed.scope : "",
    };
  } catch {
    return null;
  }
};

const vaultFailure = (): OuraError => new OuraError("vault_unavailable");

const load = async (kind: OuraVaultKind): Promise<string | null> => {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<string | null>("vault_load_secret", { kind, accountId: null });
  } catch {
    // A vault read failure is NOT "no credentials": callers must not treat it as disconnected.
    throw vaultFailure();
  }
};

const store = async (kind: OuraVaultKind, secret: string): Promise<void> => {
  if (!isTauriRuntime()) throw new OuraError("browser_preview");
  try {
    await invoke("vault_store_secret", { kind, secret, accountId: null });
  } catch {
    throw vaultFailure();
  }
};

const remove = async (kind: OuraVaultKind): Promise<void> => {
  if (!isTauriRuntime()) return;
  try {
    await invoke("vault_delete_secret", { kind, accountId: null });
  } catch {
    throw vaultFailure();
  }
};

/** Default store backed by the OS credential vault. */
export const createVaultOuraCredentialStore = (): OuraCredentialStore => ({
  loadClient: async () => parseOuraClientCredentials(await load("oura_client")),
  saveClient: (client) =>
    store(
      "oura_client",
      JSON.stringify({
        clientId: client.clientId.trim(),
        clientSecret: client.clientSecret.trim(),
      }),
    ),
  clearClient: () => remove("oura_client"),
  loadTokens: async () => parseOuraTokenSet(await load("oura_tokens")),
  saveTokens: (tokens) => store("oura_tokens", JSON.stringify(tokens)),
  clearTokens: () => remove("oura_tokens"),
});

/** In-memory store for tests and the browser-preview fallback (not durable). */
export const createMemoryOuraCredentialStore = (
  initial: { client?: OuraClientCredentials | null; tokens?: OuraTokenSet | null } = {},
): OuraCredentialStore => {
  let client = initial.client ?? null;
  let tokens = initial.tokens ?? null;
  return {
    loadClient: async () => (client ? { ...client } : null),
    saveClient: async (next) => {
      client = { ...next };
    },
    clearClient: async () => {
      client = null;
    },
    loadTokens: async () => (tokens ? { ...tokens } : null),
    saveTokens: async (next) => {
      tokens = { ...next };
    },
    clearTokens: async () => {
      tokens = null;
    },
  };
};
