/**
 * Typed Oura failures. The message of every `OuraError` is its machine `code` only: provider
 * bodies, URLs, tokens and the client secret are never copied into an error, so an error can be
 * logged or stored as `lastError` safely. `describeOuraError` renders the UI string.
 */
import { LoopbackAuthorizationError } from "../oauth/loopback-authorization";

export type OuraErrorCode =
  /** The user has not saved an Oura client id / secret yet. */
  | "not_configured"
  /** No stored tokens: never connected, or the connection was dropped. */
  | "not_connected"
  /** The refresh token is dead (revoked/expired/already used) or the access was withdrawn. */
  | "needs_reconnect"
  /** Oura rejected the client id / secret. */
  | "invalid_client"
  /** The authorization-code exchange failed. */
  | "authorization_failed"
  /** The OS credential vault could not be read or written. */
  | "vault_unavailable"
  /** Oura was reconnected or disconnected while this operation was running. */
  | "connection_changed"
  /** A refresh succeeded at Oura but the rotated token could not be stored. */
  | "token_persist_failed"
  /** 403: subscription expired or scopes missing. */
  | "forbidden"
  | "rate_limited"
  | "timeout"
  | "network"
  | "api_error"
  | "invalid_response"
  /** Not running in the desktop shell. */
  | "browser_preview";

export class OuraError extends Error {
  readonly code: OuraErrorCode;
  readonly status?: number;
  readonly retryAfterSeconds?: number;

  constructor(code: OuraErrorCode, options: { status?: number; retryAfterSeconds?: number } = {}) {
    super(code);
    this.name = "OuraError";
    this.code = code;
    this.status = options.status;
    this.retryAfterSeconds = options.retryAfterSeconds;
  }
}

export const isOuraError = (error: unknown): error is OuraError => error instanceof OuraError;

/** Errors after which the only fix is the user reconnecting (or re-entering credentials). */
export const ouraErrorNeedsReconnect = (error: unknown): boolean =>
  error instanceof OuraError &&
  (error.code === "needs_reconnect" ||
    error.code === "not_connected" ||
    error.code === "token_persist_failed" ||
    error.code === "invalid_client");

const MESSAGES: Record<OuraErrorCode, string> = {
  not_configured: "Renseignez l'identifiant et le secret client Oura dans les réglages.",
  not_connected: "Oura n'est pas connecté.",
  needs_reconnect: "La connexion Oura a expiré ou a été révoquée. Reconnectez Oura.",
  invalid_client:
    "Oura a refusé l'identifiant ou le secret client. Vérifiez-les dans les réglages.",
  authorization_failed: "L'autorisation Oura a échoué. Réessayez.",
  vault_unavailable: "Le coffre d'identifiants du système est indisponible.",
  connection_changed: "La connexion Oura a changé pendant l'opération. Réessayez.",
  token_persist_failed: "Le nouveau jeton Oura n'a pas pu être enregistré. Reconnectez Oura.",
  forbidden:
    "Oura a refusé l'accès (abonnement expiré ou autorisations manquantes). Reconnectez Oura.",
  rate_limited: "Oura limite temporairement les requêtes. Réessayez dans quelques minutes.",
  timeout: "Oura n'a pas répondu à temps.",
  network: "Impossible de joindre Oura.",
  api_error: "Oura a renvoyé une erreur inattendue.",
  invalid_response: "Réponse Oura illisible.",
  browser_preview: "La connexion Oura n'est disponible que dans l'application de bureau.",
};

const LOOPBACK_MESSAGES: Partial<Record<string, string>> = {
  browser_preview: MESSAGES.browser_preview,
  oauth_loopback_busy: "Une autre autorisation est déjà en cours. Réessayez dans un instant.",
  oauth_loopback_port_in_use:
    "Le port local 47822 est utilisé par une autre application. Fermez-la puis réessayez.",
  oauth_loopback_timeout: "L'autorisation Oura n'a pas été terminée à temps.",
  access_denied: "L'autorisation Oura a été refusée.",
  oauth_state_mismatch: "La réponse d'autorisation Oura est invalide. Réessayez.",
};

/** UI-safe French message for any error raised by this module (never contains secrets). */
export const describeOuraError = (error: unknown): string => {
  if (error instanceof OuraError) return MESSAGES[error.code];
  if (error instanceof LoopbackAuthorizationError) {
    return LOOPBACK_MESSAGES[error.code] ?? MESSAGES.authorization_failed;
  }
  return MESSAGES.api_error;
};
