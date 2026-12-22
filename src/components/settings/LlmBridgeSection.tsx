import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../../app/app-context";
import { isValidLlmBridgePort } from "../../domain/settings";
import { buildLlmBridgeEndpoint } from "../../lib/llm-bridge/connection";
import { SectionCard } from "../SectionCard";
import { AssistantClientsPanel } from "./AssistantClientsPanel";
import { useSectionSave } from "./useSectionSave";

export const LlmBridgeSection = () => {
  const { t } = useTranslation("settings");
  const { settings, updateSettings, browserPreview, llmBridgeStatus, retryLlmBridge } =
    useAppContext();
  const [enabledDraft, setEnabledDraft] = useState(settings.llmBridgeEnabled);
  const [portDraft, setPortDraft] = useState(String(settings.llmBridgePort));

  const save = useSectionSave(async () => {
    const port = Number(portDraft.trim());
    if (!isValidLlmBridgePort(port)) {
      throw new Error(t("llmBridge.portInvalid"));
    }
    await updateSettings((current) => ({
      ...current,
      llmBridgeEnabled: enabledDraft,
      llmBridgePort: port,
    }));
    // Saving unchanged settings must still re-attempt a failed start (e.g. the port was freed).
    if (llmBridgeStatus.state === "error") {
      retryLlmBridge();
    }
  });

  const statusLabel = (() => {
    switch (llmBridgeStatus.state) {
      case "running":
        return t("llmBridge.status.running", { port: llmBridgeStatus.port });
      case "error":
        return t("llmBridge.status.error", { message: llmBridgeStatus.message });
      case "starting":
        return t("llmBridge.status.starting");
      default:
        return t("llmBridge.status.off");
    }
  })();

  return (
    <SectionCard title={t("llmBridge.title")} subtitle={t("llmBridge.subtitle")}>
      {save.message ? <div className="banner">{save.message}</div> : null}
      {browserPreview ? <div className="banner">{t("llmBridge.browserPreview")}</div> : null}

      <div className="settings-form">
        <label className="switch-row">
          <input
            type="checkbox"
            checked={enabledDraft}
            disabled={browserPreview}
            onChange={(event) => setEnabledDraft(event.target.checked)}
          />
          <span>{t("llmBridge.enable")}</span>
        </label>

        <label>
          <span>{t("llmBridge.port")}</span>
          <input
            type="number"
            inputMode="numeric"
            min={1024}
            max={65535}
            value={portDraft}
            disabled={browserPreview}
            onChange={(event) => setPortDraft(event.target.value)}
          />
        </label>

        <p role="status">{statusLabel}</p>
        {llmBridgeStatus.state === "error" ? (
          <div className="form-actions">
            <button className="button" type="button" onClick={retryLlmBridge}>
              {t("llmBridge.retry")}
            </button>
          </div>
        ) : null}

        {settings.llmBridgeEnabled && !browserPreview ? (
          <label>
            <span>{t("llmBridge.endpoint")}</span>
            <input type="text" readOnly value={buildLlmBridgeEndpoint(settings.llmBridgePort)} />
          </label>
        ) : null}

        <p className="muted">{t("llmBridge.tokenLocalNotice")}</p>
        <p className="muted">{t("llmBridge.appMustRun")}</p>
      </div>

      <div className="form-actions">
        <button
          className="button button--primary"
          type="button"
          disabled={browserPreview || save.saving}
          onClick={() => void save.run(t("llmBridge.saved"), t("llmBridge.saveError"))}
        >
          {save.saving ? t("llmBridge.saving") : t("llmBridge.save")}
        </button>
      </div>

      {browserPreview ? null : <AssistantClientsPanel />}
    </SectionCard>
  );
};
