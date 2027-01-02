/**
 * RENPHO secrets, in the OS credential vault like the other health providers:
 *
 * - `renpho_client`: `{ email, password, readAccount }` typed in Settings. Kept so that reconnecting
 *   is one click. It is only ever used when the user presses connect: a login ends the account's
 *   other session, so the sync never logs in by itself.
 * - `renpho_session`: the session from that login, reused until RENPHO ends it.
 */
import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "../storage/factory";
import { RenphoError } from "./errors";

export interface RenphoClientCredentials {
  email: string;
  password: string;
  /**
   * `null`: read the account that logs in. Otherwise the e-mail or name of the friend whose weight
   * to read, the login being a secondary account.
   */
  readAccount: string | null;
}

export interface RenphoSession {
  token: string;
  /** The account that logged in. */
  userId: string;
  /** The friend to read, or `null` for the account itself. */
  friendId: string | null;
  /** ISO instant, or `null` when the token does not say. */
  expiresAt: string | null;
}

export interface RenphoCredentialStore {
  loadClient(): Promise<RenphoClientCredentials | null>;
  saveClient(client: RenphoClientCredentials): Promise<void>;
  clearClient(): Promise<void>;
  loadSession(): Promise<RenphoSession | null>;
  saveSession(session: RenphoSession): Promise<void>;
  clearSession(): Promise<void>;
}

type RenphoVaultKind = "renpho_client" | "renpho_session";

const nonEmpty = (value: unknown): value is string => typeof value === "string" && value !== "";

const parse = <T>(raw: string | null, read: (value: Partial<T>) => T | null): T | null => {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<T> | null;
    return value ? read(value) : null;
  } catch {
    return null;
  }
};

export const parseRenphoClient = (raw: string | null): RenphoClientCredentials | null =>
  parse<RenphoClientCredentials>(raw, ({ email, password, readAccount }) =>
    nonEmpty(email) && nonEmpty(password)
      ? { email, password, readAccount: nonEmpty(readAccount) ? readAccount : null }
      : null,
  );

export const parseRenphoSession = (raw: string | null): RenphoSession | null =>
  parse<RenphoSession>(raw, ({ token, userId, friendId, expiresAt }) =>
    nonEmpty(token) && nonEmpty(userId)
      ? {
          token,
          userId,
          friendId: nonEmpty(friendId) ? friendId : null,
          expiresAt: nonEmpty(expiresAt) ? expiresAt : null,
        }
      : null,
  );

const vault = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch {
    // A vault failure is not "no credentials": callers must not read it as disconnected.
    throw new RenphoError("vault_unavailable");
  }
};

const load = async (kind: RenphoVaultKind): Promise<string | null> =>
  isTauriRuntime() ? vault(() => invoke<string | null>("vault_load_secret", { kind })) : null;

const save = async (kind: RenphoVaultKind, value: unknown): Promise<void> => {
  if (!isTauriRuntime()) throw new RenphoError("browser_preview");
  await vault(() => invoke("vault_store_secret", { kind, secret: JSON.stringify(value) }));
};

const remove = async (kind: RenphoVaultKind): Promise<void> => {
  if (isTauriRuntime()) await vault(() => invoke("vault_delete_secret", { kind }));
};

export const createVaultRenphoCredentialStore = (): RenphoCredentialStore => ({
  loadClient: async () => parseRenphoClient(await load("renpho_client")),
  saveClient: (client) => save("renpho_client", client),
  clearClient: () => remove("renpho_client"),
  loadSession: async () => parseRenphoSession(await load("renpho_session")),
  saveSession: (session) => save("renpho_session", session),
  clearSession: () => remove("renpho_session"),
});

/** For tests. */
export const createMemoryRenphoCredentialStore = (
  initial: { client?: RenphoClientCredentials | null; session?: RenphoSession | null } = {},
): RenphoCredentialStore => {
  let client = initial.client ?? null;
  let session = initial.session ?? null;
  return {
    loadClient: async () => client,
    saveClient: async (next) => {
      client = { ...next };
    },
    clearClient: async () => {
      client = null;
    },
    loadSession: async () => session,
    saveSession: async (next) => {
      session = { ...next };
    },
    clearSession: async () => {
      session = null;
    },
  };
};
