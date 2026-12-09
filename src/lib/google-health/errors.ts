import { LoopbackAuthorizationError } from "../oauth/loopback-authorization";

/**
 * Typed failures of the Google Health client. A `GoogleHealthError` carries only a code, an HTTP
 * status and a short provider error code (never a response body, token or client secret), so it
 * is safe to log, store as `lastError` and render.
 */
export type GoogleHealthErrorCode =
  /** Not running in the desktop shell. */
  | "browser_preview"
  /** No client id / secret saved yet (Settings). */
  | "not_configured"
  | "vault_unavailable"
  /** The user closed or denied the consent screen. */
  | "access_denied"
  /** Consent returned without any usable Google Health scope. */
  | "no_scopes_granted"
  | "oauth_busy"
  | "port_in_use"
  | "authorization_timeout"
  | "authorization_failed"
  | "token_exchange_failed"
  | "token_refresh_failed"
  /** The Google Account has no Google Health profile yet (`ACCOUNT_NOT_LINKED`). */
  | "account_not_linked"
  /** Refresh token revoked/expired (`invalid_grant`) or the API keeps rejecting the token. */
  | "needs_reconnect"
  | "forbidden"
  /** The connection was replaced or disconnected while a refresh/fetch was in flight. */
  | "connection_changed"
  | "rate_limited"
  | "server_error"
  | "timeout"
  | "network"
  | "invalid_response"
  | "http_error";

export class GoogleHealthError extends Error {
  readonly code: GoogleHealthErrorCode;
  readonly status?: number;
  /** Short provider error code (for example `invalid_grant`), when it is a plain token. */
  readonly providerError?: string;
  /** Server-requested wait (`Retry-After`), for `rate_limited` / `server_error`. */
  readonly retryAfterSeconds?: number;

  constructor(
    code: GoogleHealthErrorCode,
    options: { status?: number; providerError?: string; retryAfterSeconds?: number } = {},
  ) {
    super(code);
    this.name = "GoogleHealthError";
    this.code = code;
    this.status = options.status;
    this.providerError = options.providerError;
    this.retryAfterSeconds = options.retryAfterSeconds;
  }
}

export const isGoogleHealthError = (error: unknown): error is GoogleHealthError =>
  error instanceof GoogleHealthError;

const SAFE_PROVIDER_ERROR = /^[A-Za-z0-9_.-]{1,64}$/;

/** Keeps a provider error string only when it is a short plain identifier. */
export const sanitizeProviderError = (value: unknown): string | undefined =>
  typeof value === "string" && SAFE_PROVIDER_ERROR.test(value) ? value : undefined;

/** Maps a native/loopback authorization failure to a `GoogleHealthError`. */
export const fromLoopbackError = (error: LoopbackAuthorizationError): GoogleHealthError => {
  switch (error.code) {
    case "browser_preview":
      return new GoogleHealthError("browser_preview");
    case "access_denied":
      return new GoogleHealthError("access_denied");
    case "oauth_loopback_busy":
      return new GoogleHealthError("oauth_busy");
    case "oauth_loopback_port_in_use":
      return new GoogleHealthError("port_in_use");
    case "oauth_loopback_timeout":
      return new GoogleHealthError("authorization_timeout");
    default:
      return new GoogleHealthError("authorization_failed", {
        providerError: sanitizeProviderError(error.providerError),
      });
  }
};

/** Non-fatal conditions reported next to a successful connect or fetch. */
export type GoogleHealthWarningCode =
  | "partial_scopes"
  | "data_group_forbidden"
  | "no_usable_scopes";

export interface GoogleHealthWarning {
  code: GoogleHealthWarningCode;
  /** UI-safe French message. */
  message: string;
  /** For `partial_scopes`: the requested scopes the user did not grant. */
  missingScopes?: string[];
}

const SCOPE_LABELS: Record<string, string> = {
  "googlehealth.sleep.readonly": "sommeil",
  "googlehealth.activity_and_fitness.readonly": "activité (pas, calories)",
  "googlehealth.health_metrics_and_measurements.readonly": "fréquence cardiaque au repos et VFC",
};

const labelForScope = (scope: string): string => {
  const key = scope.replace("https://www.googleapis.com/auth/", "");
  return SCOPE_LABELS[key] ?? key;
};

export const partialScopesWarning = (missingScopes: string[]): GoogleHealthWarning => ({
  code: "partial_scopes",
  missingScopes,
  message: `Autorisations Google Health incomplètes : ${missingScopes
    .map(labelForScope)
    .join(
      ", ",
    )} non accordé(s). Ces données ne seront pas importées ; reconnectez Google Health pour les autoriser.`,
});

export const noUsableScopesWarning = (): GoogleHealthWarning => ({
  code: "no_usable_scopes",
  message:
    "Aucune autorisation Google Health n'est active. Reconnectez Google Health et laissez au moins une case cochée.",
});

export const forbiddenGroupWarning = (group: string): GoogleHealthWarning => ({
  code: "data_group_forbidden",
  message: `Google Health a refusé l'accès aux données « ${group} » ; elles sont ignorées.`,
});

const MESSAGES: Record<GoogleHealthErrorCode, string> = {
  browser_preview: "Google Health n'est disponible que dans l'application de bureau.",
  not_configured:
    "Renseignez l'identifiant client et le secret client Google avant de connecter Google Health.",
  vault_unavailable:
    "Le trousseau du système est inaccessible : impossible de stocker les identifiants Google Health.",
  access_denied: "Autorisation Google Health refusée ou fermée avant la fin.",
  no_scopes_granted:
    "Aucune autorisation Google Health n'a été accordée. Recommencez et laissez au moins une case cochée.",
  oauth_busy: "Une autre connexion est déjà en cours. Terminez-la puis réessayez.",
  port_in_use:
    "Le port local 47822 est occupé par une autre application. Fermez-la puis réessayez.",
  authorization_timeout:
    "Délai dépassé : la page d'autorisation Google n'a pas été validée à temps.",
  authorization_failed: "La connexion à Google Health a échoué. Réessayez.",
  token_exchange_failed:
    "Google a refusé l'échange du code d'autorisation. Vérifiez l'identifiant et le secret client puis réessayez.",
  account_not_linked:
    "Ce compte Google n'est pas encore lié à Google Health. Ouvrez l'application mobile Google Health, connectez-vous avec ce compte Google (ou migrez votre compte Fitbit), puis revenez connecter Google Health.",
  token_refresh_failed:
    "Google a refusé le renouvellement de l'accès. Vérifiez l'identifiant et le secret client dans les réglages.",
  needs_reconnect: "L'accès à Google Health a expiré ou a été révoqué. Reconnectez Google Health.",
  forbidden:
    "Google Health a refusé l'accès (autorisation manquante ou compte Fitbit hérité). Reconnectez Google Health avec un compte Google.",
  connection_changed:
    "La connexion Google Health a changé pendant la synchronisation. Relancez la synchronisation.",
  rate_limited:
    "Google Health limite temporairement les requêtes. Réessayez dans quelques minutes.",
  server_error: "Google Health est temporairement indisponible. Réessayez plus tard.",
  timeout: "Google Health n'a pas répondu à temps. Réessayez.",
  network: "Impossible de joindre Google Health. Vérifiez la connexion.",
  invalid_response: "Réponse inattendue de Google Health.",
  http_error: "Google Health a renvoyé une erreur inattendue.",
};

/** UI-safe (French) message for any thrown value; never includes tokens, secrets or bodies. */
export const describeGoogleHealthError = (error: unknown): string => {
  if (isGoogleHealthError(error)) {
    const base = MESSAGES[error.code];
    return error.code === "http_error" && error.status ? `${base} (HTTP ${error.status})` : base;
  }
  if (error instanceof LoopbackAuthorizationError) {
    return MESSAGES[fromLoopbackError(error).code];
  }
  return MESSAGES.authorization_failed;
};
