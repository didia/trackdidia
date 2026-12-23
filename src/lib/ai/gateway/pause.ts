import { t } from "../../../i18n";
import type { AiProviderId, AppSettings } from "../../../domain/types";
import { AI_PROVIDER_NAMES, formatResetTime } from "./errors";

/** Used when the tool gives no reset time. */
const FALLBACK_PAUSE_MS = 60 * 60 * 1000;

// Kept in memory: after a restart, one refused call starts the pause again.
const pausedUntil = new Map<AiProviderId, number>();

export const pauseAiProvider = (
  provider: AiProviderId,
  resetsAt: number | null,
  now = Date.now(),
): void => {
  pausedUntil.set(
    provider,
    resetsAt !== null && resetsAt > now ? resetsAt : now + FALLBACK_PAUSE_MS,
  );
};

export const resumeAiProvider = (provider: AiProviderId): void => {
  pausedUntil.delete(provider);
};

export const resumeAllAiProviders = (): void => {
  pausedUntil.clear();
};

/**
 * Why a call the user did not ask for must wait, or null. A click still calls: only automatic paths
 * ask this.
 */
export const aiPauseNotice = (settings: AppSettings, now = Date.now()): string | null => {
  const until = pausedUntil.get(settings.aiProvider);
  if (until === undefined || until <= now) return null;
  return t("providerErrors.paused", {
    ns: "coach",
    name: AI_PROVIDER_NAMES[settings.aiProvider],
    time: formatResetTime(until),
  });
};
