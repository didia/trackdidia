/** The Claude subscription path: what reaches the native runner and what comes back. */
import { defaultAppSettings, normalizeAppSettings } from "../../../domain/settings";
import type { AppSettings } from "../../../domain/types";
import {
  aiConfigFingerprint,
  aiModelLabel,
  aiPauseNotice,
  aiUnavailableReason,
  generateText,
  isAiConfigured,
  resumeAllAiProviders,
  stripCodeFence,
  toAiProviderError,
} from "./index";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}));
const isTauriRuntime = vi.fn(() => true);
vi.mock("../../storage/factory", () => ({ isTauriRuntime: () => isTauriRuntime() }));
const chatCompletion = vi.fn();
vi.mock("../openrouter-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../openrouter-client")>()),
  chatCompletion: (...args: unknown[]) => chatCompletion(...args),
}));

const claude: AppSettings = { ...defaultAppSettings(), aiEnabled: true, aiProvider: "claude" };

const request = (settings: AppSettings = claude) => ({
  settings,
  surface: "coach_pulse" as const,
  system: "Instruction inventee",
  user: "Contenu invente",
  temperature: 0.4,
  maxTokens: 100,
});

const reply = (text = '{"ok":true}') => ({
  text,
  model: "claude-opus-5-6",
  tokensPrompt: 12,
  tokensCompletion: 500,
});

const failWith = async (code: string) => {
  invoke.mockRejectedValueOnce(code);
  return generateText(request()).then(
    () => {
      throw new Error("expected a failure");
    },
    (error: Error) => error,
  );
};

beforeEach(() => {
  invoke.mockReset();
  invoke.mockResolvedValue(reply());
  chatCompletion.mockReset();
  isTauriRuntime.mockReturnValue(true);
  resumeAllAiProviders();
});

describe("Claude subscription", () => {
  it("sends the model and the prompt to the native runner, and nothing to OpenRouter", async () => {
    const result = await generateText(request({ ...claude, aiApiKey: "unused-key" }));

    expect(invoke.mock.calls).toEqual([
      [
        "ai_cli_run",
        {
          request: {
            provider: "claude",
            model: "claude-opus-5-6",
            system: "Instruction inventee",
            user: [{ type: "text", text: "Contenu invente" }],
            timeoutMs: 120_000,
          },
        },
      ],
    ]);
    expect(chatCompletion).not.toHaveBeenCalled();
    expect(result).toEqual({
      text: '{"ok":true}',
      model: "claude:claude-opus-5-6",
      usage: { tokensPrompt: 12, tokensCompletion: 500 },
      finishReasons: [],
      tokenCap: null,
    });
  });

  it("hands over an inline image and refuses a remote one", async () => {
    await generateText({
      ...request(),
      user: [
        { type: "text", text: "Facture inventee" },
        { type: "image_url", image_url: { url: "data:image/png;base64,QUJD" } },
      ],
    });
    expect(invoke.mock.calls[0][1].request.user).toEqual([
      { type: "text", text: "Facture inventee" },
      { type: "image", mediaType: "image/png", data: "QUJD" },
    ]);

    invoke.mockClear();
    await expect(
      generateText({
        ...request(),
        user: [{ type: "image_url", image_url: { url: "https://example.invalid/a.png" } }],
      }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each([
    ["ai_cli_not_installed", "not_installed", "n'est pas installé"],
    ["ai_cli_signed_out", "signed_out", "claude auth login"],
    ["ai_cli_limit_reached", "limit_reached", "limite de l'abonnement"],
    ["ai_cli_model_unavailable", "model_unavailable", "Choisis-en un autre"],
    ["ai_cli_unsafe", "unsafe", "n'est pas prise en charge"],
    ["ai_cli_timeout", "timeout", "à temps"],
    ["ai_cli_invalid_request", "invalid_request", "trop volumineuse"],
    ["ai_cli_output_too_large", "output_too_large", "trop longue"],
    ["ai_cli_invalid_output", "invalid_output", "illisible"],
    ["ai_cli_failed", "failed", "a échoué"],
    ["something the runner never says", "failed", "a échoué"],
  ])("explains %s", async (raw, code, words) => {
    const error = await failWith(raw);
    expect(error).toMatchObject({ name: "AiProviderError", code, provider: "claude" });
    expect(error.message).toContain(words);
    expect(error.message).not.toContain("something the runner");
  });

  it("reads the reset time of a plan limit", () => {
    const error = toAiProviderError("claude", "ai_cli_limit_reached:1900000000");
    expect(error.resetsAt).toBe(1_900_000_000_000);
    expect(error.message).toContain("Réinitialisation");
  });

  it("pauses after a plan limit until a call works again", async () => {
    expect(aiPauseNotice(claude)).toBeNull();
    await failWith("ai_cli_limit_reached");

    expect(aiPauseNotice(claude)).toContain("Limite Claude atteinte");
    expect(aiPauseNotice(claude, Date.now() + 61 * 60 * 1000)).toBeNull();
    // The other provider is not held back.
    expect(aiPauseNotice({ ...claude, aiProvider: "openrouter" })).toBeNull();

    // The gateway itself still calls: only automatic paths ask about the pause.
    await generateText(request());
    expect(aiPauseNotice(claude)).toBeNull();
  });

  it("pauses until the reset time the tool gave", async () => {
    const reset = Math.floor(Date.now() / 1000) + 3 * 60 * 60;
    await failWith(`ai_cli_limit_reached:${reset}`);

    expect(aiPauseNotice(claude, reset * 1000 - 1000)).not.toBeNull();
    expect(aiPauseNotice(claude, reset * 1000)).toBeNull();
  });

  it("does not pause on other failures", async () => {
    await failWith("ai_cli_timeout");
    expect(aiPauseNotice(claude)).toBeNull();
  });
});

describe("ChatGPT subscription", () => {
  const chatgpt: AppSettings = { ...claude, aiProvider: "chatgpt" };

  it("asks Codex for its own default with an image, and stores which provider answered", async () => {
    invoke.mockResolvedValue({ ...reply(), model: "default" });

    const result = await generateText({
      ...request(chatgpt),
      user: [{ type: "image_url", image_url: { url: "data:image/jpeg;base64,QUJD" } }],
    });

    expect(invoke.mock.calls[0][1].request).toMatchObject({
      provider: "chatgpt",
      model: "",
      user: [{ type: "image", mediaType: "image/jpeg", data: "QUJD" }],
    });
    expect(result.model).toBe("chatgpt:default");
    expect(chatCompletion).not.toHaveBeenCalled();
    expect(aiModelLabel(chatgpt, "coach_pulse")).toBe("chatgpt:default");
    expect(aiConfigFingerprint(chatgpt, "coach_pulse")).toEqual({
      provider: "chatgpt",
      model: "",
    });
  });

  it("explains a sign-out with Codex's command and pauses only ChatGPT", async () => {
    invoke.mockRejectedValueOnce("ai_cli_signed_out");
    await expect(generateText(request(chatgpt))).rejects.toThrow("codex login");

    invoke.mockRejectedValueOnce("ai_cli_limit_reached");
    await expect(generateText(request(chatgpt))).rejects.toThrow("abonnement ChatGPT");
    expect(aiPauseNotice(chatgpt)).toContain("Limite ChatGPT atteinte");
    expect(aiPauseNotice(claude)).toBeNull();
  });
});

describe("readiness and saved answers", () => {
  it("needs the desktop app for Claude, and no API key", () => {
    expect(isAiConfigured(claude)).toBe(true);
    expect(aiUnavailableReason({ ...claude, aiEnabled: false })).toBe("ai_off");
    expect(aiUnavailableReason({ ...claude, aiProvider: "openrouter" })).toBe("missing_key");

    isTauriRuntime.mockReturnValue(false);
    expect(aiUnavailableReason(claude)).toBe("desktop_only");
  });

  it("names the provider with the model, and keeps OpenRouter's fingerprint as it was", () => {
    const openrouter = { ...claude, aiProvider: "openrouter" as const };
    expect(aiModelLabel(claude, "coach_pulse")).toBe("claude:claude-opus-5-6");
    expect(aiModelLabel(openrouter, "coach_pulse")).toBe(openrouter.aiModel);
    expect(Object.entries(aiConfigFingerprint(openrouter, "coach_pulse"))).toEqual([
      ["model", openrouter.aiModel],
      ["baseUrl", openrouter.aiBaseUrl],
    ]);
    expect(aiConfigFingerprint(claude, "coach_pulse")).toEqual({
      provider: "claude",
      model: "claude-opus-5-6",
    });
  });

  it("removes a code block around an answer, and nothing else", () => {
    expect(stripCodeFence('```json\n{"a":1}\n```')).toBe('{"a":1}');
    expect(stripCodeFence('```\n{"a":1}\n```  ')).toBe('{"a":1}');
    expect(stripCodeFence('{"a":"```"}')).toBe('{"a":"```"}');
    expect(stripCodeFence('Voici :\n```json\n{"a":1}\n```')).toBe('Voici :\n```json\n{"a":1}\n```');
  });

  it("falls back to OpenRouter and the default Claude model for unknown values", () => {
    const stored = { aiProvider: "other", aiClaudeModel: "  " } as unknown as AppSettings;
    expect(normalizeAppSettings(stored)).toMatchObject({
      aiProvider: "openrouter",
      aiClaudeModel: "claude-opus-5-6",
      aiChatgptModel: "",
    });
  });
});
