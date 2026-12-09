/**
 * Credential storage for Google Health. Two OS-vault entries (same pattern as the calendar
 * credential vault, `src/lib/calendar/vault.ts`), both written through the native
 * `vault_*_secret` commands (`src-tauri/src/vault.rs`):
 *
 * - kind `google_health_client`: JSON `{ clientId, clientSecret }`, entered by the user in
 *   Settings (the user's own Google Cloud "Web application" client);
 * - kind `google_health_credentials`: JSON `{ refreshToken, scopes, tokenType, obtainedAt }`.
 *
 * Access tokens are never persisted (in-memory cache only). Neither entry is ever written to
 * SQLite, settings, logs or error messages.
 */
import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "../storage/factory";
import { GoogleHealthError } from "./errors";

export interface GoogleHealthClientCredentials {
  clientId: string;
  clientSecret: string;
}

export interface GoogleHealthStoredTokens {
  refreshToken: string;
  /** Scopes Google reported as granted at consent / last refresh. */
  scopes: string[];
  tokenType: string;
  obtainedAt: string;
}

export interface GoogleHealthCredentialStore {
  loadClient(): Promise<GoogleHealthClientCredentials | null>;
  saveClient(client: GoogleHealthClientCredentials): Promise<void>;
  clearClient(): Promise<void>;
  loadTokens(): Promise<GoogleHealthStoredTokens | null>;
  saveTokens(tokens: GoogleHealthStoredTokens): Promise<void>;
  clearTokens(): Promise<void>;
}

export type GoogleHealthVaultKind = "google_health_client" | "google_health_credentials";

const parseClient = (raw: string | null): GoogleHealthClientCredentials | null => {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<GoogleHealthClientCredentials> | null;
    if (
      !parsed ||
      typeof parsed.clientId !== "string" ||
      typeof parsed.clientSecret !== "string" ||
      !parsed.clientId.trim() ||
      !parsed.clientSecret.trim()
    ) {
      return null;
    }
    return { clientId: parsed.clientId.trim(), clientSecret: parsed.clientSecret.trim() };
  } catch {
    return null;
  }
};

const parseTokens = (raw: string | null): GoogleHealthStoredTokens | null => {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<GoogleHealthStoredTokens> | null;
    if (!parsed || typeof parsed.refreshToken !== "string" || !parsed.refreshToken) return null;
    return {
      refreshToken: parsed.refreshToken,
      scopes: Array.isArray(parsed.scopes)
        ? parsed.scopes.filter((scope): scope is string => typeof scope === "string")
        : [],
      tokenType: typeof parsed.tokenType === "string" ? parsed.tokenType : "Bearer",
      obtainedAt: typeof parsed.obtainedAt === "string" ? parsed.obtainedAt : "",
    };
  } catch {
    return null;
  }
};

const vaultStore = async (kind: GoogleHealthVaultKind, secret: string): Promise<void> => {
  if (!isTauriRuntime()) {
    throw new GoogleHealthError("browser_preview");
  }
  try {
    await invoke("vault_store_secret", { kind, secret });
  } catch {
    throw new GoogleHealthError("vault_unavailable");
  }
};

const vaultLoad = async (kind: GoogleHealthVaultKind): Promise<string | null> => {
  if (!isTauriRuntime()) {
    return null;
  }
  try {
    return await invoke<string | null>("vault_load_secret", { kind });
  } catch {
    throw new GoogleHealthError("vault_unavailable");
  }
};

const vaultDelete = async (kind: GoogleHealthVaultKind): Promise<void> => {
  if (!isTauriRuntime()) {
    return;
  }
  try {
    await invoke("vault_delete_secret", { kind });
  } catch {
    throw new GoogleHealthError("vault_unavailable");
  }
};

/** The OS-vault backed store (singleton: the in-memory token cache is keyed by store identity). */
export const googleHealthVaultStore: GoogleHealthCredentialStore = {
  loadClient: async () => parseClient(await vaultLoad("google_health_client")),
  saveClient: (client) =>
    vaultStore(
      "google_health_client",
      JSON.stringify({
        clientId: client.clientId.trim(),
        clientSecret: client.clientSecret.trim(),
      }),
    ),
  clearClient: () => vaultDelete("google_health_client"),
  loadTokens: async () => parseTokens(await vaultLoad("google_health_credentials")),
  saveTokens: (tokens) => vaultStore("google_health_credentials", JSON.stringify(tokens)),
  clearTokens: () => vaultDelete("google_health_credentials"),
};

/** In-memory store for tests and previews. */
export const createMemoryGoogleHealthStore = (
  initial: {
    client?: GoogleHealthClientCredentials | null;
    tokens?: GoogleHealthStoredTokens | null;
  } = {},
): GoogleHealthCredentialStore => {
  let client = initial.client ?? null;
  let tokens = initial.tokens ?? null;
  return {
    loadClient: async () => client,
    saveClient: async (value) => {
      client = { ...value };
    },
    clearClient: async () => {
      client = null;
    },
    loadTokens: async () => tokens,
    saveTokens: async (value) => {
      tokens = { ...value, scopes: [...value.scopes] };
    },
    clearTokens: async () => {
      tokens = null;
    },
  };
};
