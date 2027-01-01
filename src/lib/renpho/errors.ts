/**
 * Typed RENPHO failures. As for Oura, an error's message is its machine code only: no response body,
 * e-mail, password or token ever reaches an error, a log or `lastError`.
 */
export type RenphoErrorCode =
  | "not_configured"
  | "not_connected"
  /** Expired, or replaced by another login on the same account. */
  | "session_ended"
  | "invalid_credentials"
  /** Secondary-account mode: nobody in the friend list matches the account to read. */
  | "friend_not_found"
  | "friend_ambiguous"
  /** Secondary-account mode: paging stopped going back before the wanted days were all read. */
  | "history_stalled"
  /** The server no longer accepts this payload format. */
  | "protocol_changed"
  | "vault_unavailable"
  | "connection_changed"
  | "rate_limited"
  | "timeout"
  | "network"
  | "api_error"
  | "invalid_response"
  | "browser_preview";

export class RenphoError extends Error {
  constructor(readonly code: RenphoErrorCode) {
    super(code);
    this.name = "RenphoError";
  }
}

export const isRenphoError = (error: unknown): error is RenphoError => error instanceof RenphoError;

export const renphoErrorNeedsReconnect = (error: unknown): boolean =>
  isRenphoError(error) && (error.code === "session_ended" || error.code === "not_connected");

const MESSAGES: Record<RenphoErrorCode, string> = {
  not_configured: "Entre l'e-mail et le mot de passe de ton compte RENPHO.",
  not_connected: "RENPHO n'est pas connecté.",
  session_ended: "La session RENPHO a pris fin. Reconnecte RENPHO.",
  invalid_credentials:
    "RENPHO a refusé l'e-mail ou le mot de passe. Un compte créé avec Google ou Apple n'a pas de mot de passe et ne peut pas se connecter ici.",
  friend_not_found:
    "Le compte à lire n'est pas dans les amis de ce compte RENPHO. Vérifie que l'invitation a été acceptée, et l'e-mail ou le nom saisi.",
  friend_ambiguous: "Plusieurs amis RENPHO portent ce nom. Entre plutôt l'e-mail du compte à lire.",
  history_stalled:
    "RENPHO n'a pas renvoyé les pesées plus anciennes. L'import est incomplet : rien n'a été enregistré.",
  protocol_changed:
    "RENPHO n'accepte plus ce format de requête. Cette connexion n'est pas officielle : TrackDidia doit être mis à jour.",
  vault_unavailable: "Le coffre d'identifiants du système est indisponible.",
  connection_changed: "La connexion RENPHO a changé pendant l'opération. Réessaie.",
  rate_limited: "RENPHO limite temporairement les requêtes. Réessaie dans quelques minutes.",
  timeout: "RENPHO n'a pas répondu à temps.",
  network: "Impossible de joindre RENPHO.",
  api_error: "RENPHO a renvoyé une erreur inattendue.",
  invalid_response: "Réponse RENPHO illisible.",
  browser_preview: "La connexion RENPHO n'est disponible que dans l'application de bureau.",
};

/** UI-safe French message for any thrown value. */
export const describeRenphoError = (error: unknown): string =>
  MESSAGES[isRenphoError(error) ? error.code : "api_error"];
