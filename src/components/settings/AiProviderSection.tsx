import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { CLAUDE_MODELS } from "../../domain/settings";
import type { AiProviderId, AppSettings } from "../../domain/types";
import { type AiCliStatus, generateText, getAiCliStatus } from "../../lib/ai/gateway";
import { isTauriRuntime } from "../../lib/storage/factory";

/** ChatGPT joins this list with its own slice (specs/todo/ai-provider-switching.md). */
const CHOICES = ["openrouter", "claude"] as const satisfies readonly AiProviderId[];

type ClaudeState =
  | "desktopOnly"
  | "checking"
  | "checkFailed"
  | "notInstalled"
  | "signedOut"
  | "unsupportedSignIn"
  | "ready";

const claudeStateOf = (status: AiCliStatus): ClaudeState => {
  if (!status.installed) return "notInstalled";
  if (status.signedIn) return "ready";
  return status.unsupportedSignIn ? "unsupportedSignIn" : "signedOut";
};

interface AiProviderSectionProps {
  /** Saved settings: what a request would use now. */
  settings: AppSettings;
  provider: AiProviderId;
  claudeModel: string;
  /** Why the last choice could not be saved. */
  saveError: string;
  onProviderChange: (provider: AiProviderId) => void;
  onClaudeModelChange: (model: string) => void;
}

/** Who answers AI requests. Each choice is saved as soon as it is made. */
export const AiProviderSection = ({
  settings,
  provider,
  claudeModel,
  saveError,
  onProviderChange,
  onClaudeModelChange,
}: AiProviderSectionProps) => {
  const { t } = useTranslation("settings");
  const desktop = isTauriRuntime();
  const [claudeState, setClaudeState] = useState<ClaudeState>(desktop ? "checking" : "desktopOnly");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ provider: AiProviderId; text: string } | null>(
    null,
  );

  const checkClaude = useCallback(async () => {
    if (!desktop) return;
    setClaudeState("checking");
    try {
      setClaudeState(claudeStateOf(await getAiCliStatus("claude")));
    } catch {
      setClaudeState("checkFailed");
    }
  }, [desktop]);

  useEffect(() => {
    void checkClaude();
  }, [checkClaude]);

  const openrouterState: "ready" | "missingKey" = settings.aiApiKey.trim() ? "ready" : "missingKey";
  const states = { openrouter: openrouterState, claude: claudeState };
  const ready = provider === "claude" ? claudeState === "ready" : openrouterState === "ready";

  // Only a saved choice is tested: a request uses what is saved.
  // A model draft of a provider that is not chosen is hidden and does not count.
  const saved =
    provider === settings.aiProvider &&
    (provider !== "claude" || claudeModel === settings.aiClaudeModel);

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
        <>
          <label className="stacked-field">
            <span>{t("provider.claude.model")}</span>
            <select
              value={claudeModel}
              onChange={(event) => onClaudeModelChange(event.target.value)}
            >
              {[...new Set([...CLAUDE_MODELS, claudeModel])].map((model) => (
                <option key={model} value={model}>
                  {model}
                </option>
              ))}
            </select>
          </label>
          {claudeState === "notInstalled" ||
          claudeState === "signedOut" ||
          claudeState === "unsupportedSignIn" ? (
            <p className="field-card__helper">{t(`provider.claude.help.${claudeState}`)}</p>
          ) : null}
        </>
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
            disabled={claudeState === "checking"}
            onClick={() => void checkClaude()}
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
