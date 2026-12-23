import { useCallback, useEffect, useState } from "react";
import type { AiProviderId, AppSettings } from "../domain/types";
import { type AiCliProviderId, type AiCliStatus, getAiCliStatus } from "../lib/ai/gateway";
import { isTauriRuntime } from "../lib/storage/factory";

export const AI_PROVIDER_CHOICES = [
  "openrouter",
  "claude",
  "chatgpt",
] as const satisfies readonly AiProviderId[];

export type AiCliState =
  | "desktopOnly"
  | "checking"
  | "checkFailed"
  | "notInstalled"
  | "signedOut"
  | "unsupportedSignIn"
  | "ready";

export type AiProviderState = AiCliState | "missingKey";

const cliStateOf = (status: AiCliStatus): AiCliState => {
  if (!status.installed) return "notInstalled";
  if (status.signedIn) return "ready";
  return status.unsupportedSignIn ? "unsupportedSignIn" : "signedOut";
};

/**
 * Whether each provider can be chosen. While `active`, the subscription tools are asked whether
 * they are installed and signed in, which calls no model.
 */
export const useAiProviderStates = (settings: AppSettings, active = true) => {
  const desktop = isTauriRuntime();
  const unchecked: AiCliState = desktop ? "checking" : "desktopOnly";
  const [cliStates, setCliStates] = useState<Record<AiCliProviderId, AiCliState>>({
    claude: unchecked,
    chatgpt: unchecked,
  });

  const checkCli = useCallback(
    async (id: AiCliProviderId) => {
      if (!desktop) return;
      const set = (state: AiCliState) => setCliStates((current) => ({ ...current, [id]: state }));
      set("checking");
      try {
        set(cliStateOf(await getAiCliStatus(id)));
      } catch {
        set("checkFailed");
      }
    },
    [desktop],
  );

  const recheck = useCallback(() => {
    void checkCli("claude");
    void checkCli("chatgpt");
  }, [checkCli]);

  useEffect(() => {
    if (active) recheck();
  }, [active, recheck]);

  const openrouter: AiProviderState = settings.aiApiKey.trim() ? "ready" : "missingKey";
  const states: Record<AiProviderId, AiProviderState> = { openrouter, ...cliStates };

  return { desktop, cliStates, states, recheck };
};
