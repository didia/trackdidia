import { createTauriHttpClient, type ProviderHttpClient } from "../provider-http";
import { runLoopbackAuthorization } from "../oauth/loopback-authorization";
import { GOOGLE_HEALTH_REQUEST_TIMEOUT_MS } from "./constants";
import { googleHealthVaultStore, type GoogleHealthCredentialStore } from "./credentials";

/** Injectable collaborators; every field has a production default. */
export interface GoogleHealthDeps {
  /** All provider HTTP goes through the Rust `provider_http_request` command by default. */
  http: ProviderHttpClient;
  store: GoogleHealthCredentialStore;
  now: () => Date;
  /** Backoff sleeper (tests inject an instant one). */
  sleep: (ms: number) => Promise<void>;
  authorize: typeof runLoopbackAuthorization;
  requestTimeoutMs: number;
}

export type GoogleHealthOptions = Partial<GoogleHealthDeps>;

let defaultHttp: ProviderHttpClient | null = null;

export const resolveGoogleHealthDeps = (options: GoogleHealthOptions = {}): GoogleHealthDeps => {
  defaultHttp ??= createTauriHttpClient();
  return {
    http: options.http ?? defaultHttp,
    store: options.store ?? googleHealthVaultStore,
    now: options.now ?? (() => new Date()),
    sleep: options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    authorize: options.authorize ?? runLoopbackAuthorization,
    requestTimeoutMs: options.requestTimeoutMs ?? GOOGLE_HEALTH_REQUEST_TIMEOUT_MS,
  };
};
