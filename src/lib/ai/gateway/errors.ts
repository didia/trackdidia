import { t } from "../../../i18n";
import type { AiProviderId } from "../../../domain/types";

export type AiCliProviderId = Exclude<AiProviderId, "openrouter">;

/** The codes of `AiCliError` in `src-tauri/src/ai_cli.rs`, without their `ai_cli_` prefix. */
const CODES = [
  "not_installed",
  "signed_out",
  "limit_reached",
  "model_unavailable",
  "unsafe",
  "timeout",
  "invalid_request",
  "output_too_large",
  "invalid_output",
  "failed",
] as const;

export type AiProviderErrorCode = (typeof CODES)[number];

export const AI_PROVIDER_NAMES: Record<AiProviderId, string> = {
  openrouter: "OpenRouter",
  claude: "Claude",
  chatgpt: "ChatGPT",
};

export const AI_CLI_LOGIN_COMMANDS: Record<AiCliProviderId, string> = {
  claude: "claude auth login",
  chatgpt: "codex login",
};

/**
 * A failed subscription call. The message is fixed French text chosen from the code, so it is safe
 * to show and to store: it never carries anything the tool or the model wrote.
 */
export class AiProviderError extends Error {
  constructor(
    readonly provider: AiCliProviderId,
    readonly code: AiProviderErrorCode,
    /** When a plan limit resets, in milliseconds, if the tool said. */
    readonly resetsAt: number | null = null,
  ) {
    const name = AI_PROVIDER_NAMES[provider];
    const message = t(`providerErrors.${code}`, {
      ns: "coach",
      name,
      command: AI_CLI_LOGIN_COMMANDS[provider],
    });
    const reset =
      resetsAt === null
        ? ""
        : ` ${t("providerErrors.resetsAt", { ns: "coach", time: formatResetTime(resetsAt) })}`;
    super(`${message}${reset}`);
    this.name = "AiProviderError";
  }
}

export const formatResetTime = (at: number): string =>
  new Intl.DateTimeFormat("fr-CA", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(at));

/** The subscription refused because of its plan limit: the call is worth making again later. */
export const isAiPlanLimit = (error: unknown): boolean =>
  error instanceof AiProviderError && error.code === "limit_reached";

/** Reads the string a native command rejects with, `ai_cli_<code>[:<epoch seconds>]`. */
export const toAiProviderError = (provider: AiCliProviderId, error: unknown): AiProviderError => {
  if (error instanceof AiProviderError) return error;
  const match = typeof error === "string" ? /^ai_cli_([a-z_]+)(?::(\d+))?$/.exec(error) : null;
  const code = CODES.find((known) => known === match?.[1]) ?? "failed";
  const resetsAt = match?.[2] ? Number(match[2]) * 1000 : null;
  return new AiProviderError(provider, code, resetsAt);
};
