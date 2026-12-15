/** Google Health client (slice 4): OAuth, vault credentials, fetch and mappers. */
export {
  connectGoogleHealth,
  disconnectGoogleHealth,
  fetchGoogleHealthDailyRecords,
  readGoogleHealthCredentialStatus,
  saveGoogleHealthClientCredentials,
  type FetchGoogleHealthParams,
  type FetchGoogleHealthResult,
  type GoogleHealthConnectResult,
  type GoogleHealthCredentialStatus,
} from "./service";
export {
  describeGoogleHealthError,
  GoogleHealthError,
  isGoogleHealthError,
  type GoogleHealthErrorCode,
  type GoogleHealthWarning,
  type GoogleHealthWarningCode,
} from "./errors";
export type { GoogleHealthDeps, GoogleHealthOptions } from "./deps";
export {
  createMemoryGoogleHealthStore,
  googleHealthVaultStore,
  type GoogleHealthClientCredentials,
  type GoogleHealthCredentialStore,
  type GoogleHealthStoredTokens,
} from "./credentials";
export { GOOGLE_HEALTH_REQUESTED_SCOPES } from "./constants";
