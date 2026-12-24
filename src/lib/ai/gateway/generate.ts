import type { AiProviderId, AiSurface, AppSettings } from "../../../domain/types";
import { type ChatContentPart, chatCompletion, normalizeAiBaseUrl } from "../openrouter-client";
import { callAiCli } from "./cli";
import type { AiCliProviderId } from "./errors";

/** `time_allocation` persists nothing, so it is not an `AiSurface` and has no surface model. */
export type AiRequestSurface = AiSurface | "time_allocation";

export interface AiTextRequest {
  settings: AppSettings;
  surface: AiRequestSurface;
  system: string;
  user: string | ChatContentPart[];
  /** OpenRouter only. */
  temperature: number;
  /** OpenRouter only: the tools have no equivalent option. */
  maxTokens: number;
}

export interface AiTextResult {
  text: string;
  /** As stored with a saved answer: `claude:<id>`, `chatgpt:<id>`, or OpenRouter's plain id. */
  model: string;
  usage: { tokensPrompt: number; tokensCompletion: number };
  finishReasons: string[];
  /** The `maxTokens` the provider was held to, or null when it takes none. */
  tokenCap: number | null;
}

export const resolveAiModel = (settings: AppSettings, surface: AiRequestSurface): string =>
  (surface !== "time_allocation" && settings.aiSurfaceModels[surface]?.trim()) || settings.aiModel;

/** The same settings asking another provider, for one request. Nothing is saved. */
export const withAiProvider = (settings: AppSettings, provider?: AiProviderId): AppSettings =>
  provider ? { ...settings, aiProvider: provider } : settings;

const cliModel = (settings: AppSettings, provider: AiCliProviderId): string =>
  provider === "claude" ? settings.aiClaudeModel : settings.aiChatgptModel;

/** The model name to store with an answer that the chosen provider was asked for. */
export const aiModelLabel = (settings: AppSettings, surface: AiRequestSurface): string =>
  settings.aiProvider === "claude" || settings.aiProvider === "chatgpt"
    ? `${settings.aiProvider}:${cliModel(settings, settings.aiProvider) || "default"}`
    : resolveAiModel(settings, surface);

/** What makes a stored answer stale when the provider settings change. Key order is hashed. */
export const aiConfigFingerprint = (
  settings: AppSettings,
  surface: AiRequestSurface,
): Record<string, string> =>
  settings.aiProvider === "claude" || settings.aiProvider === "chatgpt"
    ? { provider: settings.aiProvider, model: cliModel(settings, settings.aiProvider) }
    : // Unchanged since before the switch existed, so upgrading alone causes no new call.
      {
        model: resolveAiModel(settings, surface),
        baseUrl: normalizeAiBaseUrl(settings.aiBaseUrl),
      };

const CODE_FENCE = /^\s*```[\w-]*[ \t]*\r?\n([\s\S]*?)\r?\n?[ \t]*```\s*$/;

/** Models sometimes wrap the whole JSON answer in a Markdown code block. */
export const stripCodeFence = (text: string): string => CODE_FENCE.exec(text)?.[1].trim() ?? text;

const viaOpenRouter = async (request: AiTextRequest): Promise<AiTextResult> => {
  const { settings } = request;
  const model = resolveAiModel(settings, request.surface);
  const result = await chatCompletion({
    baseUrl: settings.aiBaseUrl,
    apiKey: settings.aiApiKey,
    model,
    temperature: request.temperature,
    maxTokens: request.maxTokens,
    responseFormat: { type: "json_object" },
    messages: [
      { role: "system", content: request.system },
      { role: "user", content: request.user },
    ],
    timeoutMs: settings.aiTimeoutMs,
    transport: "fetch",
    retry: true,
  });
  return { ...result, model, tokenCap: request.maxTokens };
};

const viaCli = async (provider: AiCliProviderId, request: AiTextRequest): Promise<AiTextResult> => {
  const reply = await callAiCli(
    provider,
    cliModel(request.settings, provider),
    request.system,
    request.user,
  );
  return {
    text: reply.text,
    model: `${provider}:${reply.model}`,
    usage: { tokensPrompt: reply.tokensPrompt, tokensCompletion: reply.tokensCompletion },
    finishReasons: [],
    tokenCap: null,
  };
};

/**
 * The single way the app asks a model for a JSON answer. The provider comes from the settings the
 * caller passes, so a switch made during a request, or before its repair attempt, does not move it.
 */
export const generateText = async (request: AiTextRequest): Promise<AiTextResult> => {
  const { aiProvider } = request.settings;
  const result =
    aiProvider === "claude" || aiProvider === "chatgpt"
      ? await viaCli(aiProvider, request)
      : await viaOpenRouter(request);
  return { ...result, text: stripCodeFence(result.text) };
};
