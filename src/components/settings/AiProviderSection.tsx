import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { CLAUDE_MODELS } from "../../domain/settings";
import type { AiProviderId, AppSettings } from "../../domain/types";
import {
  type AiCliProviderId,
  type AiCliStatus,
  generateText,
  getAiCliModels,
  getAiCliStatus,
} from "../../lib/ai/gateway";
import { isTauriRuntime } from "../../lib/storage/factory";

const CHOICES = ["openrouter", "claude", "chatgpt"] as const satisfies readonly AiProviderId[];

type CliState =
  | "desktopOnly"
  | "checking"
  | "checkFailed"
  | "notInstalled"
  | "signedOut"
  | "unsupportedSignIn"
  | "ready";

const cliStateOf = (status: AiCliStatus): CliState => {
  if (!status.installed) return "notInstalled";
  if (status.signedIn) return "ready";
  return status.unsupportedSignIn ? "unsupportedSignIn" : "signedOut";
};

interface AiProviderSectionProps {
  /** Saved settings: what a request would use now. */
  settings: AppSettings;
  provider: AiProviderId;
  claudeModel: string;
  /** Empty for Codex's own default. */
  chatgptModel: string;
  /** Why the last choice could not be saved. */
  saveError: string;
  onProviderChange: (provider: AiProviderId) => void;
  onClaudeModelChange: (model: string) => void;
  onChatgptModelChange: (model: string) => void;
}

/** Who answers AI requests. Each choice is saved as soon as it is made. */
export const AiProviderSection = ({
  settings,
  provider,
  claudeModel,
  chatgptModel,
  saveError,
  onProviderChange,
  onClaudeModelChange,
  onChatgptModelChange,
}: AiProviderSectionProps) => {
  const { t } = useTranslation("settings");
  const desktop = isTauriRuntime();
  const unchecked: CliState = desktop ? "checking" : "desktopOnly";
  const [cliStates, setCliStates] = useState<Record<AiCliProviderId, CliState>>({
    claude: unchecked,
    chatgpt: unchecked,
  });
  /** Codex's catalog, or null when it could not be read. */
  const [chatgptModels, setChatgptModels] = useState<string[] | null>([]);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ provider: AiProviderId; text: string } | null>(
    null,
  );

  const checkCli = useCallback(
    async (id: AiCliProviderId) => {
      if (!desktop) return;
      const set = (state: CliState) => setCliStates((current) => ({ ...current, [id]: state }));
      set("checking");
      try {
        set(cliStateOf(await getAiCliStatus(id)));
      } catch {
        set("checkFailed");
      }
    },
    [desktop],
  );

  const checkBoth = useCallback(() => {
    void checkCli("claude");
    void checkCli("chatgpt");
  }, [checkCli]);

  useEffect(() => {
    checkBoth();
  }, [checkBoth]);

  const listModels = provider === "chatgpt" && cliStates.chatgpt === "ready";
  useEffect(() => {
    // A list belongs to the account that gave it: a new check or sign-in starts from none.
    setChatgptModels([]);
    if (!listModels) return;
    let stale = false;
    getAiCliModels("chatgpt").then(
      (models) => !stale && setChatgptModels(models),
      () => !stale && setChatgptModels(null),
    );
    return () => {
      stale = true;
    };
  }, [listModels]);

  const openrouterState: "ready" | "missingKey" = settings.aiApiKey.trim() ? "ready" : "missingKey";
  const states = { openrouter: openrouterState, ...cliStates };
  const ready = states[provider] === "ready";
  const help =
    provider === "openrouter"
      ? null
      : (["notInstalled", "signedOut", "unsupportedSignIn"] as const).find(
          (state) => state === cliStates[provider],
        );

  // Only a saved choice is tested: a request uses what is saved. A model draft of a provider that is
  // not chosen is hidden and does not count.
  const saved =
    provider === settings.aiProvider &&
    (provider !== "claude" || claudeModel === settings.aiClaudeModel) &&
    (provider !== "chatgpt" || chatgptModel === settings.aiChatgptModel);

  const test = async () => {
    setTesting(true);
    setTestResult(null);
    const startedAt = Date.now();
    try {
      const result = await generateText({
        settings,
        surface: "time_allocation",
        system: 'Reponds uniquement avec ce JSON : {"ok": true}',
        user: "Test de connexion de TrackDidia.",
        temperature: 0,
        maxTokens: settings.aiMaxTokens,
      });
      if (!result.text) throw new Error(t("provider.testEmpty"));
      setTestResult({
        provider,
        text: t("provider.testOk", {
          model: result.model,
          seconds: Math.max(1, Math.round((Date.now() - startedAt) / 1000)),
        }),
      });
    } catch (error) {
      setTestResult({
        provider,
        text: error instanceof Error ? error.message : t("provider.testFailed"),
      });
    } finally {
      setTesting(false);
    }
  };

  return (
    <fieldset className="form-section">
      <legend>{t("provider.legend")}</legend>
      {CHOICES.map((choice) => (
        <div key={choice}>
          <label className="switch-row">
            <input
              type="radio"
              name="ai-provider"
              value={choice}
              checked={provider === choice}
              onChange={() => onProviderChange(choice)}
              aria-describedby={`ai-provider-${choice}`}
            />
            <span>{t(`provider.${choice}.name`)}</span>
          </label>
          <p className="field-card__helper" id={`ai-provider-${choice}`}>
            <strong>{t(`provider.state.${states[choice]}`)}</strong> ·{" "}
            {t(`provider.${choice}.destination`)}
          </p>
        </div>
      ))}

      {provider === "claude" ? (
        <label className="stacked-field">
          <span>{t("provider.claude.model")}</span>
          <select value={claudeModel} onChange={(event) => onClaudeModelChange(event.target.value)}>
            {[...new Set([...CLAUDE_MODELS, claudeModel])].map((model) => (
              <option key={model} value={model}>
                {model}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {provider === "chatgpt" ? (
        <>
          <label className="stacked-field">
            <span>{t("provider.chatgpt.model")}</span>
            <select
              aria-describedby="ai-chatgpt-models"
              value={chatgptModel}
              onChange={(event) => onChatgptModelChange(event.target.value)}
            >
              <option value="">{t("provider.chatgpt.defaultModel")}</option>
              {[...new Set([...(chatgptModels ?? []), chatgptModel])]
                .filter(Boolean)
                .map((model) => (
                  <option key={model} value={model}>
                    {model}
                  </option>
                ))}
            </select>
          </label>
          {/* Always there, so that a failure arriving later is announced. */}
          <output className="field-card__helper" id="ai-chatgpt-models">
            {chatgptModels === null ? t("provider.chatgpt.modelsUnavailable") : ""}
          </output>
        </>
      ) : null}
      {provider !== "openrouter" && help ? (
        <p className="field-card__helper">{t(`provider.${provider}.help.${help}`)}</p>
      ) : null}

      {saveError ? (
        <p className="field-error" role="alert">
          {saveError}
        </p>
      ) : null}

      <div className="form-actions">
        <button
          className="button"
          type="button"
          disabled={testing || !ready || !saved}
          onClick={() => void test()}
        >
          {testing ? t("provider.testing") : t("provider.test")}
        </button>
        {desktop ? (
          <button
            className="button button--ghost"
            type="button"
            disabled={Object.values(cliStates).includes("checking")}
            onClick={checkBoth}
          >
            {t("provider.recheck")}
          </button>
        ) : null}
      </div>
      {testResult && testResult.provider === provider ? (
        <output className="field-card__helper">{testResult.text}</output>
      ) : null}
    </fieldset>
  );
};
