/**
 * Reads the saved OAuth client ids so Settings can pre-fill them. Only the id is returned: the
 * client secret never leaves the credential vault (it is read into this function's scope only to
 * pick the id out of the same entry, and is not returned or kept).
 */
import type { HealthSource } from "../../domain/health";
import { readGoogleHealthCredentialStatus, type GoogleHealthOptions } from "../google-health";
import { createVaultOuraCredentialStore, type OuraCredentialStore } from "../oura";

export type HealthClientIds = Record<HealthSource, string>;

export interface ReadHealthClientIdsOptions {
  ouraStore?: OuraCredentialStore;
  googleHealth?: GoogleHealthOptions;
}

export const readHealthClientIds = async (
  options: ReadHealthClientIdsOptions = {},
): Promise<HealthClientIds> => {
  const ouraStore = options.ouraStore ?? createVaultOuraCredentialStore();
  const [oura, google] = await Promise.all([
    ouraStore
      .loadClient()
      .then((client) => client?.clientId ?? "")
      .catch(() => ""),
    readGoogleHealthCredentialStatus(options.googleHealth)
      .then((status) => status.clientId)
      .catch(() => ""),
  ]);
  return { oura, google_health: google };
};
