import type { AppSettings } from "../../../domain/types";
import { isTauriRuntime } from "../../storage/factory";

export type AiUnavailableReason = "ai_off" | "missing_key" | "desktop_only";

/**
 * The only rule for "can a model be called". Payload scope and feature opt-ins come on top. Whether
 * a subscription tool is installed and signed in is only known by calling it.
 */
export const aiUnavailableReason = (settings: AppSettings): AiUnavailableReason | null => {
  if (!settings.aiEnabled) return "ai_off";
  if (settings.aiProvider === "claude" || settings.aiProvider === "chatgpt") {
    return isTauriRuntime() ? null : "desktop_only";
  }
  return settings.aiApiKey.trim() ? null : "missing_key";
};

export const isAiConfigured = (settings: AppSettings): boolean =>
  aiUnavailableReason(settings) === null;

/** Keys in the `coach` locale that explain why the AI buttons are disabled. */
export const AI_DISABLED_COPY = {
  ai_off: "disabled.aiOff",
  missing_key: "disabled.missingKey",
  desktop_only: "disabled.desktopOnly",
} as const;
