import { invoke } from "@tauri-apps/api/core";
import { logDebug } from "../../debug";
import { isTauriRuntime } from "../../storage/factory";
import type { ChatContentPart } from "../openrouter-client";
import { type AiCliProviderId, AiProviderError, toAiProviderError } from "./errors";
import { pauseAiProvider, resumeAiProvider } from "./pause";

/** The tools start a whole program and answer more slowly than a direct request. */
export const AI_CLI_TIMEOUT_MS = 120_000;

export interface AiCliStatus {
  installed: boolean;
  version: string | null;
  /** Signed in with a personal subscription. */
  signedIn: boolean;
  /** Signed in with something that is not used: a paid API login or an organization's plan. */
  unsupportedSignIn: boolean;
}

interface AiCliReply {
  text: string;
  model: string;
  tokensPrompt: number;
  tokensCompletion: number;
}

type AiCliPart =
  | { type: "text"; text: string }
  | { type: "image"; mediaType: string; data: string };

const DATA_URL = /^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/s;

export const toCliParts = (
  provider: AiCliProviderId,
  user: string | ChatContentPart[],
): AiCliPart[] => {
  if (typeof user === "string") return [{ type: "text", text: user }];
  return user.map((part) => {
    if (part.type === "text") return { type: "text", text: part.text };
    // Only an inline image can be handed over: the tools fetch nothing.
    const image = DATA_URL.exec(part.image_url.url);
    if (!image) throw new AiProviderError(provider, "invalid_request");
    return { type: "image", mediaType: image[1], data: image[2] };
  });
};

/** Asks the tool whether it is installed and signed in. No model is called. */
export const getAiCliStatus = (provider: AiCliProviderId): Promise<AiCliStatus> =>
  invoke<AiCliStatus>("ai_cli_status", { provider });

/** The models the signed-in Codex offers. Claude's short list lives in the app. No model is called. */
export const getAiCliModels = (provider: AiCliProviderId): Promise<string[]> =>
  invoke<string[]>("ai_cli_models", { provider });

/** One request to the signed-in tool. `model` is empty for Codex's default. */
export const callAiCli = async (
  provider: AiCliProviderId,
  model: string,
  system: string,
  user: string | ChatContentPart[],
): Promise<AiCliReply> => {
  try {
    if (!isTauriRuntime()) throw new AiProviderError(provider, "not_installed");
    const reply = await invoke<AiCliReply>("ai_cli_run", {
      request: {
        provider,
        model,
        system,
        user: toCliParts(provider, user),
        timeoutMs: AI_CLI_TIMEOUT_MS,
      },
    });
    resumeAiProvider(provider);
    return reply;
  } catch (error) {
    const failure = toAiProviderError(provider, error);
    if (failure.code === "limit_reached") pauseAiProvider(provider, failure.resetsAt);
    logDebug("warn", "ai.cli", "Subscription call failed", { provider, code: failure.code });
    throw failure;
  }
};
