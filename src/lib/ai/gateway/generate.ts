import type { AiSurface, AppSettings } from "../../../domain/types";
import { type ChatContentPart, chatCompletion, normalizeAiBaseUrl } from "../openrouter-client";

/** `time_allocation` persists nothing, so it is not an `AiSurface` and has no surface model. */
export type AiRequestSurface = AiSurface | "time_allocation";

export interface AiTextRequest {
  settings: AppSettings;
  surface: AiRequestSurface;
  system: string;
  user: string | ChatContentPart[];
  temperature: number;
  maxTokens: number;
}

export interface AiTextResult {
  text: string;
  model: string;
  usage: { tokensPrompt: number; tokensCompletion: number };
  finishReasons: string[];
}

export const resolveAiModel = (settings: AppSettings, surface: AiRequestSurface): string =>
  (surface !== "time_allocation" && settings.aiSurfaceModels[surface]?.trim()) || settings.aiModel;

/** What makes a stored answer stale when the provider settings change. Key order is hashed. */
export const aiConfigFingerprint = (
  settings: AppSettings,
  surface: AiRequestSurface,
): Record<string, string> => ({
  model: resolveAiModel(settings, surface),
  baseUrl: normalizeAiBaseUrl(settings.aiBaseUrl),
});

/** The single way the app asks a model for a JSON answer. */
export const generateText = async (request: AiTextRequest): Promise<AiTextResult> => {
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
  return { ...result, model };
};
