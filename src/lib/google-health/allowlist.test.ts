import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { ProviderHttpRequest, ProviderHttpResponse } from "../provider-http";
import {
  GOOGLE_HEALTH_API_BASE,
  GOOGLE_HEALTH_AUTH_URL,
  GOOGLE_HEALTH_REQUESTED_SCOPES,
  GOOGLE_HEALTH_REVOKE_URL,
  GOOGLE_HEALTH_TOKEN_URL,
} from "./constants";
import {
  connectGoogleHealth,
  createMemoryGoogleHealthStore,
  disconnectGoogleHealth,
  fetchGoogleHealthDailyRecords,
  type GoogleHealthOptions,
} from "./index";

/**
 * Contract: every host the Google Health client calls through `provider_http_request` must be in
 * the native allowlist (`src-tauri/src/provider_http.rs`). The injected HTTP mocks of the other
 * tests bypass that gate, which once let a missing host ship; this test cannot be bypassed.
 */
const nativeAllowlist = (): string[] => {
  // Vitest runs from the repository root (see `npm run test`).
  const source = readFileSync(resolve(process.cwd(), "src-tauri/src/provider_http.rs"), "utf8");
  const block = /const ALLOWED_HOSTS: &\[&str\] = &\[([\s\S]*?)\];/.exec(source)?.[1] ?? "";
  return [...block.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
};

const host = (url: string): string => new URL(url).hostname;

describe("Google Health hosts vs the native provider_http allowlist", () => {
  it("parses a non-empty allowlist", () => {
    expect(nativeAllowlist()).toContain("api.ouraring.com");
  });

  it("allowlists the host of every endpoint constant", () => {
    const allowed = nativeAllowlist();
    for (const url of [
      GOOGLE_HEALTH_API_BASE,
      GOOGLE_HEALTH_AUTH_URL,
      GOOGLE_HEALTH_TOKEN_URL,
      GOOGLE_HEALTH_REVOKE_URL,
    ]) {
      expect(allowed, url).toContain(host(url));
    }
  });

  it("allowlists every host actually requested by connect, fetch and disconnect", async () => {
    const requested = new Set<string>();
    const scope = GOOGLE_HEALTH_REQUESTED_SCOPES.join(" ");
    const options: GoogleHealthOptions = {
      store: createMemoryGoogleHealthStore({ client: { clientId: "cid", clientSecret: "sec" } }),
      http: {
        request: async (request: ProviderHttpRequest): Promise<ProviderHttpResponse> => {
          requested.add(host(request.url));
          return {
            status: 200,
            body: JSON.stringify({
              access_token: "SYNTH-ACCESS",
              refresh_token: "SYNTH-REFRESH",
              expires_in: 3600,
              token_type: "Bearer",
              scope,
              healthUserId: "1",
            }),
          };
        },
      },
      now: () => new Date("2026-03-10T12:00:00.000Z"),
      sleep: async () => undefined,
      authorize: async () => ({
        code: "code",
        redirectUri: "http://localhost:47822/oauth/callback",
        codeVerifier: "verifier",
      }),
    };
    await connectGoogleHealth(options);
    await fetchGoogleHealthDailyRecords({ from: "2026-03-01", to: "2026-03-02" }, options);
    await disconnectGoogleHealth(options);

    const allowed = nativeAllowlist();
    expect([...requested].sort()).toEqual(
      ["health.googleapis.com", "oauth2.googleapis.com"].sort(),
    );
    for (const requestedHost of requested) {
      expect(allowed).toContain(requestedHost);
    }
  });
});
