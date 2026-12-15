import { afterEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("../storage/factory", () => ({ isTauriRuntime: () => true }));

import { createOuraHttpClient, OURA_REQUEST_TIMEOUT_MS, OURA_USER_AGENT } from "./transport";

afterEach(() => invokeMock.mockReset());

describe("Oura HTTP transport", () => {
  it("uses the allowlisted command with a User-Agent and a timeout, keeping Retry-After", async () => {
    invokeMock.mockResolvedValue({ status: 429, body: "", retryAfterSeconds: 9 });
    const response = await createOuraHttpClient().request({
      method: "GET",
      url: "https://api.ouraring.com/v2/usercollection/sleep",
      headers: { Authorization: "Bearer t" },
    });
    expect(response.retryAfterSeconds).toBe(9);
    expect(invokeMock).toHaveBeenCalledWith("provider_http_request", {
      request: {
        method: "GET",
        url: "https://api.ouraring.com/v2/usercollection/sleep",
        headers: {
          "User-Agent": OURA_USER_AGENT,
          Accept: "application/json",
          Authorization: "Bearer t",
        },
        timeoutMs: OURA_REQUEST_TIMEOUT_MS,
      },
    });
  });

  it("maps timeouts and network failures to typed errors without leaking the request", async () => {
    const request = {
      method: "POST",
      url: "https://api.ouraring.com/oauth/token",
      headers: {},
      body: "client_secret=hunter2",
    };
    invokeMock.mockRejectedValueOnce("HTTP request failed: operation timed out");
    await expect(createOuraHttpClient().request(request)).rejects.toMatchObject({
      code: "timeout",
      message: "timeout",
    });
    invokeMock.mockRejectedValueOnce(
      "HTTP request failed: connection refused client_secret=hunter2",
    );
    const failure = await createOuraHttpClient()
      .request(request)
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: "network", message: "network" });
  });
});
