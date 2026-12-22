import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../../app/app-context";
import { isValidLlmBridgePort } from "../../domain/settings";
import type { FinanceAccount } from "../../domain/finance";
import type { TaskContext } from "../../domain/types";
import { buildLlmBridgeEndpoint } from "../../lib/llm-bridge/connection";
import { SectionCard } from "../SectionCard";
import { AssistantClientsPanel } from "./AssistantClientsPanel";
import { useSectionSave } from "./useSectionSave";

export const LlmBridgeSection = () => {
  const { t } = useTranslation("settings");
  const {
    repository,
    settings,
    deviceProfile,
    updateSettings,
    browserPreview,
    llmBridgeStatus,
    retryLlmBridge,
  } = useAppContext();
  const [enabledDraft, setEnabledDraft] = useState(settings.llmBridgeEnabled);
  // Also turned on from the Présence section: a stale draft would turn it off on the next save.
  useEffect(() => setEnabledDraft(settings.llmBridgeEnabled), [settings.llmBridgeEnabled]);
  const [portDraft, setPortDraft] = useState(String(settings.llmBridgePort));
  const [excludedDraft, setExcludedDraft] = useState(settings.llmBridgeExcludedContextIds);
  const [contexts, setContexts] = useState<TaskContext[]>([]);
  const [hiddenDraft, setHiddenDraft] = useState(settings.assistantHiddenFinanceAccountIds);
  const [accounts, setAccounts] = useState<FinanceAccount[]>([]);

  useEffect(() => {
    if (!settings.financeEnabled || deviceProfile === "work") return;
    let cancelled = false;
    void repository
      // Closed ones too: their balances and history are still read.
      .listFinanceAccounts({ includeClosed: true })
      .then((rows) => {
        if (!cancelled) setAccounts(rows);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [repository, settings.financeEnabled, deviceProfile]);

  useEffect(() => {
    let cancelled = false;
    void repository
      .listContexts()
      .then((rows) => {
        if (!cancelled) setContexts(rows);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [repository]);

  const save = useSectionSave(async () => {
    const port = Number(portDraft.trim());
    if (!isValidLlmBridgePort(port)) {
      throw new Error(t("llmBridge.portInvalid"));
    }
    await updateSettings((current) => ({
      ...current,
      llmBridgeEnabled: enabledDraft,
      llmBridgePort: port,
      llmBridgeExcludedContextIds: excludedDraft,
      assistantHiddenFinanceAccountIds: hiddenDraft,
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

        {contexts.length > 0 ? (
          <fieldset>
            <legend>{t("llmBridge.excluded.title")}</legend>
            <p className="muted">{t("llmBridge.excluded.help")}</p>
            {deviceProfile === "work" &&
            excludedDraft.length === 0 &&
            contexts.some((context) => context.name.trim().toLowerCase() === "personal") ? (
              <p className="banner">{t("llmBridge.excluded.workHint")}</p>
            ) : null}
            {contexts.map((context) => (
              <label className="switch-row" key={context.id}>
                <input
                  type="checkbox"
                  checked={excludedDraft.includes(context.id)}
                  onChange={(event) =>
                    setExcludedDraft((current) =>
                      event.target.checked
                        ? [...current, context.id]
                        : current.filter((id) => id !== context.id),
                    )
                  }
                />
                <span>{context.name}</span>
              </label>
            ))}
          </fieldset>
        ) : null}

        {settings.financeEnabled && accounts.length > 0 ? (
          <fieldset>
            <legend>{t("llmBridge.hiddenAccounts.title")}</legend>
            <p className="muted">{t("llmBridge.hiddenAccounts.help")}</p>
            {accounts.map((account) => (
              <label className="switch-row" key={account.id}>
                <input
                  type="checkbox"
                  checked={hiddenDraft.includes(account.id)}
                  onChange={(event) =>
                    setHiddenDraft((current) =>
                      event.target.checked
                        ? [...current, account.id]
                        : current.filter((id) => id !== account.id),
                    )
                  }
                />
                <span>{account.name}</span>
              </label>
            ))}
          </fieldset>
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
