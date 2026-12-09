import { beforeEach, describe, expect, it, vi } from "vitest";
import { __oauthLoopbackGuardForTests, acquireOAuthLoopbackLease } from "../oauth-loopback-guard";

const isTauriRuntimeMock = vi.fn(() => true);
const invokeMock = vi.fn();
const openUrlMock = vi.fn();

vi.mock("../storage/factory", () => ({ isTauriRuntime: () => isTauriRuntimeMock() }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: (...args: unknown[]) => openUrlMock(...args),
}));

import {
  LoopbackAuthorizationError,
  OAUTH_CALLBACK_PATH,
  OAUTH_FIXED_PORT,
  OAUTH_LOCALHOST_REDIRECT_URI,
  mapNativeLoopbackError,
  runLoopbackAuthorization,
} from "./loopback-authorization";

const REDIRECT = OAUTH_LOCALHOST_REDIRECT_URI;

/** Native fake: echoes the expected state back unless the test overrides the callback. */
const nativeFake = (
  options: {
    redirectUri?: string;
    callback?: (state: string) => Record<string, unknown>;
    startError?: unknown;
    waitError?: unknown;
  } = {},
) => {
  let state = "";
  invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    if (command === "oauth_loopback_start") {
      if (options.startError) {
        throw options.startError;
      }
      state = String(args?.expectedState);
      return {
        sessionId: 7,
        port: OAUTH_FIXED_PORT,
        redirectUri: options.redirectUri ?? REDIRECT,
      };
    }
    if (command === "oauth_loopback_cancel") {
      return undefined;
    }
    if (options.waitError) {
      throw options.waitError;
    }
    return options.callback ? options.callback(state) : { code: "the-code", state };
  });
};

const baseOptions = {
  owner: "oura" as const,
  fixedPort: OAUTH_FIXED_PORT,
  redirectHost: "localhost" as const,
};

const rejection = async (promise: Promise<unknown>): Promise<LoopbackAuthorizationError> => {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(LoopbackAuthorizationError);
    return error as LoopbackAuthorizationError;
  }
  throw new Error("expected rejection");
};

describe("runLoopbackAuthorization", () => {
  beforeEach(() => {
    __oauthLoopbackGuardForTests.reset();
    isTauriRuntimeMock.mockReset().mockReturnValue(true);
    invokeMock.mockReset();
    openUrlMock.mockReset();
  });

  it("exports the registered redirect constants", () => {
    expect(OAUTH_FIXED_PORT).toBe(47822);
    expect(OAUTH_CALLBACK_PATH).toBe("/oauth/callback");
    expect(OAUTH_LOCALHOST_REDIRECT_URI).toBe("http://localhost:47822/oauth/callback");
  });

  it("fails with a typed error outside the desktop shell and touches nothing native", async () => {
    isTauriRuntimeMock.mockReturnValue(false);
    const error = await rejection(
      runLoopbackAuthorization({ ...baseOptions, buildAuthorizeUrl: () => "https://x" }),
    );
    expect(error.code).toBe("browser_preview");
    expect(invokeMock).not.toHaveBeenCalled();
    expect(openUrlMock).not.toHaveBeenCalled();
    expect(__oauthLoopbackGuardForTests.current()).toBeNull();
  });

  it("runs with PKCE by default and returns code, redirect URI and verifier", async () => {
    nativeFake();
    const buildAuthorizeUrl = vi.fn(
      (ctx: { redirectUri: string; state: string; codeChallenge?: string }) =>
        `https://provider.example/auth?state=${ctx.state}&cc=${ctx.codeChallenge}`,
    );
    const result = await runLoopbackAuthorization({ ...baseOptions, buildAuthorizeUrl });

    expect(invokeMock).toHaveBeenCalledWith("oauth_loopback_start", {
      expectedState: expect.any(String),
      fixedPort: OAUTH_FIXED_PORT,
      redirectHost: "localhost",
    });
    expect(invokeMock).toHaveBeenCalledWith("oauth_loopback_wait", {
      sessionId: 7,
      timeoutMs: 180_000,
    });
    const ctx = buildAuthorizeUrl.mock.calls[0][0];
    expect(ctx.redirectUri).toBe(REDIRECT);
    expect(ctx.codeChallenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(openUrlMock).toHaveBeenCalledWith(
      `https://provider.example/auth?state=${ctx.state}&cc=${ctx.codeChallenge}`,
    );
    expect(result.code).toBe("the-code");
    expect(result.redirectUri).toBe(REDIRECT);
    expect(result.codeVerifier).toMatch(/^[A-Za-z0-9_-]{64}$/);
    expect(__oauthLoopbackGuardForTests.current()).toBeNull();
  });

  it("omits the PKCE challenge and verifier when usePkce is false", async () => {
    nativeFake();
    const buildAuthorizeUrl = vi.fn(
      (_ctx: { redirectUri: string; state: string; codeChallenge?: string }) =>
        "https://provider.example/auth",
    );
    const result = await runLoopbackAuthorization({
      ...baseOptions,
      usePkce: false,
      buildAuthorizeUrl,
    });
    expect(buildAuthorizeUrl.mock.calls[0][0].codeChallenge).toBeUndefined();
    expect(result).toEqual({ code: "the-code", redirectUri: REDIRECT });
    expect("codeVerifier" in result).toBe(false);
  });

  it("uses native defaults when no port or host is requested", async () => {
    nativeFake({ redirectUri: "http://127.0.0.1:5555/oauth/callback" });
    const result = await runLoopbackAuthorization({
      owner: "calendar_sync",
      buildAuthorizeUrl: () => "https://x",
    });
    expect(invokeMock).toHaveBeenCalledWith("oauth_loopback_start", {
      expectedState: expect.any(String),
    });
    expect(result.redirectUri).toBe("http://127.0.0.1:5555/oauth/callback");
  });

  it("rejects a state mismatch and a missing code", async () => {
    nativeFake({ callback: () => ({ code: "c", state: "forged" }) });
    expect(
      (await rejection(runLoopbackAuthorization({ ...baseOptions, buildAuthorizeUrl: () => "u" })))
        .code,
    ).toBe("oauth_state_mismatch");

    nativeFake({ callback: (state) => ({ state }) });
    expect(
      (await rejection(runLoopbackAuthorization({ ...baseOptions, buildAuthorizeUrl: () => "u" })))
        .code,
    ).toBe("oauth_state_mismatch");
    expect(__oauthLoopbackGuardForTests.current()).toBeNull();
  });

  it("verifies state before interpreting a provider error (stale denial is not this attempt's)", async () => {
    nativeFake({
      callback: () => ({ error: "access_denied", errorDescription: "old tab", state: "previous" }),
    });
    expect(
      (await rejection(runLoopbackAuthorization({ ...baseOptions, buildAuthorizeUrl: () => "u" })))
        .code,
    ).toBe("oauth_state_mismatch");

    nativeFake({ callback: () => ({ error: "access_denied" }) });
    expect(
      (await rejection(runLoopbackAuthorization({ ...baseOptions, buildAuthorizeUrl: () => "u" })))
        .code,
    ).toBe("oauth_state_mismatch");

    // A denial that carries the current state is still reported as the user's denial.
    nativeFake({ callback: (state) => ({ error: "access_denied", state }) });
    expect(
      (await rejection(runLoopbackAuthorization({ ...baseOptions, buildAuthorizeUrl: () => "u" })))
        .code,
    ).toBe("access_denied");
  });

  it("maps provider errors, keeping access_denied distinct", async () => {
    nativeFake({
      callback: (state) => ({ error: "access_denied", errorDescription: "no", state }),
    });
    const denied = await rejection(
      runLoopbackAuthorization({ ...baseOptions, buildAuthorizeUrl: () => "u" }),
    );
    expect(denied.code).toBe("access_denied");
    expect(denied.providerErrorDescription).toBe("no");

    nativeFake({ callback: (state) => ({ error: "invalid_scope", state }) });
    const other = await rejection(
      runLoopbackAuthorization({ ...baseOptions, buildAuthorizeUrl: () => "u" }),
    );
    expect(other.code).toBe("oauth_provider_error");
    expect(other.providerError).toBe("invalid_scope");
  });

  it("maps a port-in-use bind failure to a typed error and releases the lease", async () => {
    nativeFake({ startError: "oauth_loopback_port_in_use" });
    const error = await rejection(
      runLoopbackAuthorization({ ...baseOptions, buildAuthorizeUrl: () => "u" }),
    );
    expect(error.code).toBe("oauth_loopback_port_in_use");
    expect(openUrlMock).not.toHaveBeenCalled();
    expect(__oauthLoopbackGuardForTests.current()).toBeNull();
  });

  it("maps native error strings", () => {
    expect(mapNativeLoopbackError("oauth_loopback_port_in_use").code).toBe(
      "oauth_loopback_port_in_use",
    );
    expect(mapNativeLoopbackError("oauth_loopback_invalid_host").code).toBe(
      "oauth_loopback_invalid_host",
    );
    expect(mapNativeLoopbackError("oauth_loopback_timeout").code).toBe("oauth_loopback_timeout");
    expect(mapNativeLoopbackError("oauth_loopback_bind_failed: 127.0.0.1: denied").code).toBe(
      "oauth_loopback_failed",
    );
    expect(mapNativeLoopbackError(new Error("boom")).code).toBe("oauth_loopback_failed");
  });

  it("maps a wait timeout and a browser that cannot be opened", async () => {
    nativeFake({ waitError: "oauth_loopback_timeout" });
    expect(
      (await rejection(runLoopbackAuthorization({ ...baseOptions, buildAuthorizeUrl: () => "u" })))
        .code,
    ).toBe("oauth_loopback_timeout");

    nativeFake();
    openUrlMock.mockRejectedValueOnce(new Error("no browser"));
    expect(
      (await rejection(runLoopbackAuthorization({ ...baseOptions, buildAuthorizeUrl: () => "u" })))
        .code,
    ).toBe("oauth_loopback_failed");
    expect(__oauthLoopbackGuardForTests.current()).toBeNull();
  });

  it("cancels the native session (awaited) before releasing the lease when the browser cannot be opened", async () => {
    nativeFake();
    openUrlMock.mockRejectedValueOnce(new Error("no browser"));
    let leaseHeldDuringCancel: string | null = null;
    const baseImpl = invokeMock.getMockImplementation();
    invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === "oauth_loopback_cancel") {
        await new Promise((resolve) => setTimeout(resolve, 20));
        leaseHeldDuringCancel = __oauthLoopbackGuardForTests.current();
        return undefined;
      }
      return baseImpl?.(command, args);
    });
    const error = await rejection(
      runLoopbackAuthorization({ ...baseOptions, buildAuthorizeUrl: () => "u" }),
    );
    expect(error.code).toBe("oauth_loopback_failed");
    expect(invokeMock).toHaveBeenCalledWith("oauth_loopback_cancel", { sessionId: 7 });
    expect(leaseHeldDuringCancel).toBe("oura");
    expect(__oauthLoopbackGuardForTests.current()).toBeNull();
    // Nothing is waiting on the native side once the launch failed.
    expect(invokeMock).not.toHaveBeenCalledWith("oauth_loopback_wait", expect.anything());
  });

  it("allows an immediate restart after a timeout or a failed browser launch", async () => {
    // Native fake that models the fixed port: it is only free again after cancel/timeout.
    let portHeld = false;
    let state = "";
    let failLaunch = false;
    invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === "oauth_loopback_start") {
        if (portHeld) throw "oauth_loopback_port_in_use";
        portHeld = true;
        state = String(args?.expectedState);
        return { sessionId: 1, port: OAUTH_FIXED_PORT, redirectUri: REDIRECT };
      }
      if (command === "oauth_loopback_cancel") {
        await new Promise((resolve) => setTimeout(resolve, 10));
        portHeld = false;
        return undefined;
      }
      // wait
      if (failLaunch) throw new Error("not reached");
      portHeld = false;
      throw "oauth_loopback_timeout";
    });
    const run = () =>
      runLoopbackAuthorization({ ...baseOptions, buildAuthorizeUrl: () => "u" }).catch(
        (error: LoopbackAuthorizationError) => error,
      );

    const timedOut = await run();
    expect((timedOut as LoopbackAuthorizationError).code).toBe("oauth_loopback_timeout");
    const afterTimeout = await run();
    expect((afterTimeout as LoopbackAuthorizationError).code).toBe("oauth_loopback_timeout");

    failLaunch = true;
    openUrlMock.mockRejectedValueOnce(new Error("no browser"));
    const launchFailed = await run();
    expect((launchFailed as LoopbackAuthorizationError).code).toBe("oauth_loopback_failed");
    // The port was released by the awaited cancel, so the immediate restart binds.
    openUrlMock.mockResolvedValue(undefined);
    failLaunch = false;
    const restarted = await run();
    expect((restarted as LoopbackAuthorizationError).code).toBe("oauth_loopback_timeout");
    expect(state).not.toBe("");
  });

  it("rejects an invalid fixed port before touching native code", async () => {
    for (const fixedPort of [0, -1, 65_536, 1.5]) {
      const error = await rejection(
        runLoopbackAuthorization({ ...baseOptions, fixedPort, buildAuthorizeUrl: () => "u" }),
      );
      expect(error.code).toBe("oauth_loopback_invalid_port");
    }
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("is rejected as busy when another flow holds the guard", async () => {
    nativeFake();
    const held = acquireOAuthLoopbackLease("calendar_sync");
    expect(held.ok).toBe(true);
    const error = await rejection(
      runLoopbackAuthorization({ ...baseOptions, buildAuthorizeUrl: () => "u" }),
    );
    expect(error.code).toBe("oauth_loopback_busy");
    expect(invokeMock).not.toHaveBeenCalled();
    // The other owner's lease is untouched.
    expect(__oauthLoopbackGuardForTests.current()).toBe("calendar_sync");
  });

  it("holds the guard while pending so a second concurrent run is busy", async () => {
    let release: (value: unknown) => void = () => undefined;
    let state = "";
    invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === "oauth_loopback_start") {
        state = String(args?.expectedState);
        return { sessionId: 7, port: OAUTH_FIXED_PORT, redirectUri: REDIRECT };
      }
      await new Promise((resolve) => {
        release = resolve;
      });
      return { code: "c", state };
    });
    const first = runLoopbackAuthorization({ ...baseOptions, buildAuthorizeUrl: () => "u" });
    const second = await rejection(
      runLoopbackAuthorization({
        ...baseOptions,
        owner: "google_health",
        buildAuthorizeUrl: () => "u",
      }),
    );
    expect(second.code).toBe("oauth_loopback_busy");
    expect(__oauthLoopbackGuardForTests.current()).toBe("oura");
    await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(2));
    release(undefined);
    await expect(first).resolves.toMatchObject({ code: "c" });
    expect(__oauthLoopbackGuardForTests.current()).toBeNull();
  });

  it("neither acquires nor releases a lease the caller already holds", async () => {
    nativeFake();
    const held = acquireOAuthLoopbackLease("oura");
    if (!held.ok) throw new Error("lease");
    await runLoopbackAuthorization({
      ...baseOptions,
      lease: held.lease,
      buildAuthorizeUrl: () => "u",
    });
    expect(__oauthLoopbackGuardForTests.current()).toBe("oura");
    held.lease.release();
    expect(__oauthLoopbackGuardForTests.current()).toBeNull();
  });
});
