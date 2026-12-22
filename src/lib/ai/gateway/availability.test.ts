import { defaultAppSettings } from "../../../domain/daily-entry";
import { aiUnavailableReason, isAiConfigured } from "./availability";
import { aiConfigFingerprint } from "./generate";

const settings = defaultAppSettings();

describe("AI readiness", () => {
  it.each([
    [false, "key", "ai_off"],
    [false, "", "ai_off"],
    [true, "  ", "missing_key"],
    [true, "key", null],
  ])("aiEnabled %s with key %j gives %s", (aiEnabled, aiApiKey, reason) => {
    const current = { ...settings, aiEnabled, aiApiKey };

    expect(aiUnavailableReason(current)).toBe(reason);
    expect(isAiConfigured(current)).toBe(reason === null);
  });
});

describe("AI config fingerprint", () => {
  it("serializes exactly as before, so stored coach answers stay valid", () => {
    const fingerprint = aiConfigFingerprint(
      {
        ...settings,
        aiModel: "vendor/model",
        aiBaseUrl: "https://openrouter.ai/api/v1/chat/completions/",
        aiSurfaceModels: { coach_pulse: "  " },
      },
      "coach_pulse",
    );

    expect(JSON.stringify(fingerprint)).toBe(
      '{"model":"vendor/model","baseUrl":"https://openrouter.ai/api/v1"}',
    );
  });
});
