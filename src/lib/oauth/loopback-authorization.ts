/**
 * Provider-agnostic OAuth authorization-code step over the native loopback listener
 * (`src-tauri/src/oauth_loopback.rs`). It generates state (and optionally a PKCE pair), starts the
 * listener, opens the system browser at the provider URL, waits for the redirect, validates
 * `state`, and hands back `{ code, redirectUri, codeVerifier? }`. Token exchange stays with the
 * caller.
 *
 * Providers that only accept pre-registered exact redirect URIs (Oura, Google Health) use
 * `fixedPort: OAUTH_FIXED_PORT` with `redirectHost: "localhost"`, i.e.
 * `OAUTH_LOCALHOST_REDIRECT_URI`. The default (random port on 127.0.0.1) matches Google's
 * installed-app flow used by Calendar sync.
 *
 * The shared in-memory guard (`oauth-loopback-guard.ts`) is the TypeScript mutex: by default the
 * helper acquires the lease for `owner` and releases it when the authorization settles. A caller
 * that must hold the lease for longer (for example through a commit) acquires it itself and
 * passes it as `lease`; the helper then neither acquires nor releases.
 */
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { isTauriRuntime } from "../storage/factory";
import {
  acquireOAuthLoopbackLease,
  type OAuthLoopbackLease,
  type OAuthLoopbackOwner,
} from "../oauth-loopback-guard";
import {
  createPkceChallenge,
  generateOAuthState,
  generatePkceVerifier,
  validateOAuthState,
} from "./pkce";

/** Port registered with providers that need an exact redirect URI. */
export const OAUTH_FIXED_PORT = 47822;
export const OAUTH_CALLBACK_PATH = "/oauth/callback";
export const OAUTH_LOCALHOST_REDIRECT_URI = `http://localhost:${OAUTH_FIXED_PORT}${OAUTH_CALLBACK_PATH}`;

export const OAUTH_LOOPBACK_DEFAULT_TIMEOUT_MS = 180_000;

export type OAuthRedirectHost = "localhost" | "127.0.0.1";

export type LoopbackAuthorizationErrorCode =
  /** Not running in the desktop shell (browser preview / memory fallback). */
  | "browser_preview"
  /** Another OAuth flow already holds the single loopback session. */
  | "oauth_loopback_busy"
  /** The fixed port is held by something else (another app or a second TrackDidia). */
  | "oauth_loopback_port_in_use"
  | "oauth_loopback_invalid_host"
  | "oauth_loopback_invalid_port"
  /** The user did not complete the browser step in time. */
  | "oauth_loopback_timeout"
  /** The provider returned `error=access_denied`. */
  | "access_denied"
  /** Any other provider `error=` (see `providerError`). */
  | "oauth_provider_error"
  /** The callback `state` did not match, or no `code` came back. */
  | "oauth_state_mismatch"
  /** Anything else (bind failure, browser could not be opened, native error). */
  | "oauth_loopback_failed";

export class LoopbackAuthorizationError extends Error {
  readonly code: LoopbackAuthorizationErrorCode;
  /** Provider `error` / `error_description` for `oauth_provider_error` and `access_denied`. */
  readonly providerError?: string;
  readonly providerErrorDescription?: string;

  constructor(
    code: LoopbackAuthorizationErrorCode,
    options: { providerError?: string; providerErrorDescription?: string } = {},
  ) {
    super(code);
    this.name = "LoopbackAuthorizationError";
    this.code = code;
    this.providerError = options.providerError;
    this.providerErrorDescription = options.providerErrorDescription;
  }
}

export interface LoopbackAuthorizeUrlContext {
  redirectUri: string;
  state: string;
  /** Present only when `usePkce` is on. The method is always `S256`. */
  codeChallenge?: string;
}

export interface LoopbackAuthorizationOptions {
  buildAuthorizeUrl: (context: LoopbackAuthorizeUrlContext) => string;
  /** Exact port to listen on (e.g. `OAUTH_FIXED_PORT`). Omit for a random free port. */
  fixedPort?: number;
  /** Host used in the redirect URI. Defaults to `127.0.0.1`. */
  redirectHost?: OAuthRedirectHost;
  /** Generate a PKCE verifier/challenge. Defaults to true; turn off for providers without PKCE. */
  usePkce?: boolean;
  /** Lease owner when the helper acquires the guard itself. Required: callers name themselves. */
  owner: OAuthLoopbackOwner;
  /** An already-held guard lease; the caller then releases it. */
  lease?: OAuthLoopbackLease;
  timeoutMs?: number;
}

export interface LoopbackAuthorizationResult {
  code: string;
  redirectUri: string;
  /** Present only when `usePkce` is on. */
  codeVerifier?: string;
}

interface NativeStartResult {
  /** Unique per native start; `wait` and `cancel` are bound to it. Internal to this helper. */
  sessionId: number;
  port: number;
  redirectUri: string;
}

interface NativeCallback {
  code?: string | null;
  state?: string | null;
  error?: string | null;
  errorDescription?: string | null;
}

const errorText = (error: unknown): string =>
  typeof error === "string" ? error : error instanceof Error ? error.message : "";

/** Maps a rejected native command (a string error code from the Rust host) to a typed error. */
export const mapNativeLoopbackError = (error: unknown): LoopbackAuthorizationError => {
  if (error instanceof LoopbackAuthorizationError) {
    return error;
  }
  const text = errorText(error);
  const known: LoopbackAuthorizationErrorCode[] = [
    "oauth_loopback_port_in_use",
    "oauth_loopback_invalid_host",
    "oauth_loopback_invalid_port",
    "oauth_loopback_timeout",
  ];
  const match = known.find((code) => text.startsWith(code));
  return new LoopbackAuthorizationError(match ?? "oauth_loopback_failed");
};

const validatePort = (port: number | undefined): void => {
  if (port === undefined) {
    return;
  }
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new LoopbackAuthorizationError("oauth_loopback_invalid_port");
  }
};

export const runLoopbackAuthorization = async (
  options: LoopbackAuthorizationOptions,
): Promise<LoopbackAuthorizationResult> => {
  if (!isTauriRuntime()) {
    throw new LoopbackAuthorizationError("browser_preview");
  }
  validatePort(options.fixedPort);

  // Acquire synchronously, before any await.
  let ownedLease: OAuthLoopbackLease | null = null;
  if (!options.lease) {
    const acquired = acquireOAuthLoopbackLease(options.owner);
    if (!acquired.ok) {
      throw new LoopbackAuthorizationError("oauth_loopback_busy");
    }
    ownedLease = acquired.lease;
  }

  try {
    const usePkce = options.usePkce ?? true;
    const state = generateOAuthState();
    const codeVerifier = usePkce ? generatePkceVerifier() : undefined;
    const codeChallenge = codeVerifier ? await createPkceChallenge(codeVerifier) : undefined;

    let redirectUri: string;
    let callback: NativeCallback;
    let sessionId: number | null = null;
    try {
      const started = await invoke<NativeStartResult>("oauth_loopback_start", {
        expectedState: state,
        // Omitted when unset so the native defaults (random port, 127.0.0.1) apply.
        ...(options.fixedPort !== undefined ? { fixedPort: options.fixedPort } : {}),
        ...(options.redirectHost !== undefined ? { redirectHost: options.redirectHost } : {}),
      });
      sessionId = started.sessionId;
      redirectUri = started.redirectUri;
      await openUrl(options.buildAuthorizeUrl({ redirectUri, state, codeChallenge }));
      callback = await invoke<NativeCallback>("oauth_loopback_wait", {
        sessionId,
        timeoutMs: options.timeoutMs ?? OAUTH_LOOPBACK_DEFAULT_TIMEOUT_MS,
      });
    } catch (error) {
      if (sessionId !== null) {
        // The native listener may still hold the (fixed) port: cancel THIS session and wait for it
        // to release the socket before the lease is released, so an immediate retry cannot hit
        // `oauth_loopback_port_in_use` against our own listener. Native cancel is a no-op for a
        // session that already ended or was replaced.
        await invoke("oauth_loopback_cancel", { sessionId }).catch(() => undefined);
      }
      throw mapNativeLoopbackError(error);
    }

    // Verify `state` before interpreting anything else: a response for another attempt (for
    // example a late provider denial from an earlier tab) must never be reported as this
    // attempt's outcome. The native listener already only returns current-state callbacks; this
    // is the defence in depth.
    if (!validateOAuthState(state, callback.state)) {
      throw new LoopbackAuthorizationError("oauth_state_mismatch");
    }
    if (callback.error) {
      if (callback.error === "access_denied") {
        throw new LoopbackAuthorizationError("access_denied", {
          providerError: callback.error,
          providerErrorDescription: callback.errorDescription ?? undefined,
        });
      }
      throw new LoopbackAuthorizationError("oauth_provider_error", {
        providerError: callback.error,
        providerErrorDescription: callback.errorDescription ?? undefined,
      });
    }
    if (!callback.code) {
      throw new LoopbackAuthorizationError("oauth_state_mismatch");
    }
    return codeVerifier
      ? { code: callback.code, redirectUri, codeVerifier }
      : { code: callback.code, redirectUri };
  } finally {
    ownedLease?.release();
  }
};
