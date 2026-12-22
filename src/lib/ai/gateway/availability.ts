import type { AppSettings } from "../../../domain/types";

export type AiUnavailableReason = "ai_off" | "missing_key";

/** The only rule for "can a model be called". Payload scope and feature opt-ins come on top. */
export const aiUnavailableReason = (settings: AppSettings): AiUnavailableReason | null => {
  if (!settings.aiEnabled) return "ai_off";
  return settings.aiApiKey.trim() ? null : "missing_key";
};

export const isAiConfigured = (settings: AppSettings): boolean =>
  aiUnavailableReason(settings) === null;

/** Keys in the `coach` locale that explain why the AI buttons are disabled. */
export const AI_DISABLED_COPY = {
  ai_off: "disabled.aiOff",
  missing_key: "disabled.missingKey",
} as const;
