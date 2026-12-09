/** Shared fakes for the Oura tests. All values are synthetic: no real token, secret or health data. */
import type {
  ProviderHttpClient,
  ProviderHttpRequest,
  ProviderHttpResponse,
} from "../provider-http";
import type { OuraClientCredentials, OuraTokenSet } from "./credential-store";

export const TEST_CLIENT: OuraClientCredentials = {
  clientId: "test-client-id",
  clientSecret: "test-client-secret-DO-NOT-LEAK",
};

export const NOW = new Date("2026-03-10T08:00:00.000Z");

export const makeTokens = (overrides: Partial<OuraTokenSet> = {}): OuraTokenSet => ({
  accessToken: "access-old",
  refreshToken: "refresh-old",
  expiresAt: new Date(NOW.getTime() + 3_600_000).toISOString(),
  scope: "email personal daily",
  ...overrides,
});

export const jsonResponse = (
  status: number,
  body: unknown,
  extra: Partial<ProviderHttpResponse> = {},
): ProviderHttpResponse => ({ status, body: JSON.stringify(body), ...extra });

export type FakeHandler = (
  request: ProviderHttpRequest,
  index: number,
) => ProviderHttpResponse | Promise<ProviderHttpResponse>;

/** A recording HTTP client whose behaviour is a single handler function. */
export const createFakeHttp = (handler: FakeHandler) => {
  const requests: ProviderHttpRequest[] = [];
  const http: ProviderHttpClient = {
    async request(request) {
      requests.push(request);
      return handler(request, requests.length - 1);
    },
  };
  return { http, requests };
};

export const SECRET_MARKERS = [TEST_CLIENT.clientSecret, "access-old", "refresh-old"];
