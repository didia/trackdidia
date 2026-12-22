import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../../app/app-context";
import {
  notifyAssistantClientsChange,
  subscribeAssistantClientsChange,
} from "../../app/assistant-clients-change";
import {
  type AssistantSection,
  editableSections,
  SENSITIVE_SECTIONS,
} from "../../domain/assistant/rights";
import type { AssistantClient } from "../../domain/assistant/types";
import {
  createAssistantClient,
  MAX_CLIENT_NAME_LENGTH,
  rotateAssistantToken,
} from "../../lib/assistant/clients";
import { formatTimestamp } from "../../lib/format";
import { nowIso } from "../../lib/gtd/shared";
import { buildClaudeCodeCommand } from "../../lib/llm-bridge/connection";

const CREATABLE_PRESETS = ["interactive", "loop", "capture"] as const;
type CreatablePreset = (typeof CREATABLE_PRESETS)[number];

interface IssuedToken {
  clientName: string;
  token: string;
}

/** The clients of the local bridge: one token and one set of rights each. */
export const AssistantClientsPanel = () => {
  const { t } = useTranslation("settings");
  const { repository, settings, updateSettings } = useAppContext();
  const [clients, setClients] = useState<AssistantClient[]>([]);
  const [name, setName] = useState("");
  const [preset, setPreset] = useState<CreatablePreset>("interactive");
  const [issued, setIssued] = useState<IssuedToken | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [message, setMessage] = useState("");

  const reload = useCallback(async () => {
    setClients(await repository.listAssistantClients());
  }, [repository]);

  useEffect(() => {
    void reload();
    return subscribeAssistantClientsChange(() => void reload());
  }, [reload]);

  const attempt = async (work: () => Promise<void>) => {
    setMessage("");
    try {
      await work();
    } catch {
      setMessage(t("llmBridge.clients.error"));
    }
  };

  const create = () =>
    attempt(async () => {
      const created = await createAssistantClient(repository, { name, preset });
      setIssued({ clientName: created.client.name, token: created.token });
      setName("");
      notifyAssistantClientsChange();
    });

  const rotate = (client: AssistantClient) =>
    attempt(async () => {
      const token = await rotateAssistantToken(repository, client.id);
      setIssued({ clientName: client.name, token });
      notifyAssistantClientsChange();
    });

  const revoke = (client: AssistantClient) =>
    attempt(async () => {
      await repository.updateAssistantClient(client.id, { revokedAt: nowIso() });
      setRevoking(null);
      setIssued(null);
      notifyAssistantClientsChange();
    });

  const toggleSection = (client: AssistantClient, section: AssistantSection, on: boolean) =>
    attempt(async () => {
      // From the stored list, so a second click cannot write back what the first one removed.
      await repository.updateAssistantClient(client.id, (current) => {
        const others = current.readSections.filter((candidate) => candidate !== section);
        return { readSections: on ? [...others, section] : others };
      });
      // Rights are read again on every call: the listener does not need to restart.
      await reload();
    });

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setMessage(t("llmBridge.copied"));
    } catch {
      setMessage("");
    }
  };

  const ordered = [...clients].sort((a, b) => Number(!!a.revokedAt) - Number(!!b.revokedAt));

  return (
    <section aria-labelledby="assistant-clients-title">
      <h3 id="assistant-clients-title">{t("llmBridge.clients.title")}</h3>

      <label className="switch-row">
        <input
          type="checkbox"
          checked={settings.assistantPaused}
          onChange={(event) => {
            const assistantPaused = event.target.checked;
            void attempt(async () => {
              await updateSettings((current) => ({ ...current, assistantPaused }));
            });
          }}
        />
        <span>{t("llmBridge.clients.pause")}</span>
      </label>

      {message ? <p role="status">{message}</p> : null}

      {issued ? (
        <div className="banner">
          <p>{t("llmBridge.clients.issued", { name: issued.clientName })}</p>
          <input
            type="text"
            readOnly
            autoComplete="off"
            aria-label={t("llmBridge.token")}
            value={issued.token}
          />
          <div className="form-actions">
            <button className="button" type="button" onClick={() => void copy(issued.token)}>
              {t("llmBridge.copyToken")}
            </button>
            <button
              className="button"
              type="button"
              onClick={() =>
                void copy(buildClaudeCodeCommand(settings.llmBridgePort, issued.token))
              }
            >
              {t("llmBridge.copyCommand")}
            </button>
            <button className="button" type="button" onClick={() => setIssued(null)}>
              {t("llmBridge.clients.done")}
            </button>
          </div>
        </div>
      ) : null}

      {ordered.length === 0 ? <p className="muted">{t("llmBridge.clients.empty")}</p> : null}
      <ul>
        {ordered.map((client) => {
          const sections = editableSections(client.preset);
          const exposed =
            client.preset === "interactive" &&
            client.readSections.some((section) => SENSITIVE_SECTIONS.includes(section));
          return (
            <li key={client.id} aria-label={client.name}>
              <strong>{client.name}</strong>{" "}
              <span className="muted">
                {t(`llmBridge.clients.presets.${client.preset}`)} ·{" "}
                {client.revokedAt
                  ? t("llmBridge.clients.revoked")
                  : client.lastUsedAt
                    ? t("llmBridge.clients.lastUsed", { when: formatTimestamp(client.lastUsedAt) })
                    : t("llmBridge.clients.neverUsed")}
              </span>
              {client.revokedAt ? null : (
                <>
                  {client.preset === "legacy" ? (
                    <p className="muted" role="note">
                      {t("llmBridge.clients.legacyHint")}
                    </p>
                  ) : null}
                  {sections.length > 0 ? (
                    <details>
                      <summary>{t("llmBridge.clients.reads")}</summary>
                      {sections.map((section) => (
                        <label className="switch-row" key={section}>
                          <input
                            type="checkbox"
                            checked={client.readSections.includes(section)}
                            onChange={(event) =>
                              void toggleSection(client, section, event.target.checked)
                            }
                          />
                          <span>{t(`llmBridge.clients.sections.${section}`)}</span>
                        </label>
                      ))}
                      {exposed ? (
                        <p className="muted" role="note">
                          {t("llmBridge.clients.sensitiveWarning")}
                        </p>
                      ) : null}
                    </details>
                  ) : null}
                  <div className="form-actions">
                    <button className="button" type="button" onClick={() => void rotate(client)}>
                      {t("llmBridge.clients.newToken")}
                    </button>
                    {revoking === client.id ? (
                      <>
                        <button
                          className="button"
                          type="button"
                          onClick={() => void revoke(client)}
                        >
                          {t("llmBridge.clients.confirmRevoke")}
                        </button>
                        <button className="button" type="button" onClick={() => setRevoking(null)}>
                          {t("llmBridge.clients.cancel")}
                        </button>
                      </>
                    ) : (
                      <button
                        className="button"
                        type="button"
                        onClick={() => setRevoking(client.id)}
                      >
                        {t("llmBridge.clients.revoke")}
                      </button>
                    )}
                  </div>
                </>
              )}
            </li>
          );
        })}
      </ul>

      <div className="settings-form">
        <label>
          <span>{t("llmBridge.clients.name")}</span>
          <input
            type="text"
            maxLength={MAX_CLIENT_NAME_LENGTH}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label>
          <span>{t("llmBridge.clients.preset")}</span>
          <select
            value={preset}
            onChange={(event) => setPreset(event.target.value as CreatablePreset)}
          >
            {CREATABLE_PRESETS.map((value) => (
              <option key={value} value={value}>
                {t(`llmBridge.clients.presets.${value}`)}
              </option>
            ))}
          </select>
        </label>
        <div className="form-actions">
          <button
            className="button"
            type="button"
            disabled={!name.trim()}
            onClick={() => void create()}
          >
            {t("llmBridge.clients.add")}
          </button>
        </div>
      </div>
    </section>
  );
};
