/**
 * Reads the saved OAuth client ids (the e-mail, for RENPHO) so Settings can pre-fill them. Only the
 * id is returned: the client secret or password never leaves the credential vault (it is read into
 * this function's scope only to pick the id out of the same entry, and is not returned or kept).
 */
import type { HealthSource } from "../../domain/health";
import { readGoogleHealthCredentialStatus, type GoogleHealthOptions } from "../google-health";
import { createVaultOuraCredentialStore, type OuraCredentialStore } from "../oura";
import { createVaultRenphoCredentialStore, type RenphoCredentialStore } from "../renpho";

export type HealthClientIds = Record<HealthSource, string> & {
  /** The friend a secondary RENPHO account reads; `null` when the account reads itself. */
  renphoReadAccount: string | null;
};

export interface ReadHealthClientIdsOptions {
  ouraStore?: OuraCredentialStore;
  googleHealth?: GoogleHealthOptions;
  renphoStore?: RenphoCredentialStore;
}

export const readHealthClientIds = async (
  options: ReadHealthClientIdsOptions = {},
): Promise<HealthClientIds> => {
  const ouraStore = options.ouraStore ?? createVaultOuraCredentialStore();
  const renphoStore = options.renphoStore ?? createVaultRenphoCredentialStore();
  const [oura, google, renpho] = await Promise.all([
    ouraStore
      .loadClient()
      .then((client) => client?.clientId ?? "")
      .catch(() => ""),
    readGoogleHealthCredentialStatus(options.googleHealth)
      .then((status) => status.clientId)
      .catch(() => ""),
    renphoStore.loadClient().catch(() => null),
  ]);
  return {
    oura,
    google_health: google,
    renpho: renpho?.email ?? "",
    renphoReadAccount: renpho?.readAccount ?? null,
  };
};
