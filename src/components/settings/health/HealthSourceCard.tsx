import { useId, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../../../app/app-context";
import { SegmentedToggle } from "../../SegmentedToggle";
import type { HealthConnection } from "../../../domain/health";
import { formatDateTimeShort } from "../../../lib/date";
import {
  buildHealthConnectInput,
  buildRenphoConnectInput,
  collectHealthConnectNotes,
  connectHealthSource,
  describeHealthSync,
  disconnectHealthSource,
  getHealthCardState,
  setHealthSourceEnabled,
  type HealthProviders,
} from "../../../lib/health-sync";

type CardAction = "connect" | "toggle" | "sync" | "disconnect";

interface CardFeedback {
  tone: "success" | "error";
  message: string;
  /** Non-fatal notes (partial scopes, refused data groups). */
  notes: string[];
}

/** RENPHO: log in as the user, or as a secondary account that is their friend. */
type RenphoMode = "friend" | "own";

export interface HealthSourceCardProps {
  connection: HealthConnection;
  /** The client id (RENPHO: e-mail) saved in the vault, `""` when none. The secret is never read back. */
  savedClientId: string;
  /** RENPHO only: the friend the saved account reads, `null` when it reads itself. */
  savedReadAccount: string | null;
  providers?: HealthProviders;
  /** The other source is in its consent flow: both share one loopback port. */
  connectLocked: boolean;
  onConnectingChange: (connecting: boolean) => void;
  /** Reloads the connection rows (and the preview) after a change made here. */
  onChanged: () => Promise<void>;
}

export const HealthSourceCard = ({
  connection,
  savedClientId,
  savedReadAccount,
  providers,
  connectLocked,
  onConnectingChange,
  onChanged,
}: HealthSourceCardProps) => {
  const { t } = useTranslation("settings");
  const { repository, healthSyncState, triggerHealthSync, notifyHealthDataChanged } =
    useAppContext();
  const { source } = connection;
  const name = t(`health.sources.${source}.name`);
  const titleId = useId();
  const confirmTitleId = useId();
  // `null` = untouched: show the saved id.
  const [clientIdDraft, setClientIdDraft] = useState<string | null>(null);
  const [clientSecretDraft, setClientSecretDraft] = useState("");
  const [modeDraft, setModeDraft] = useState<RenphoMode | null>(null);
  const [readAccountDraft, setReadAccountDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState<CardAction | null>(null);
  const [feedback, setFeedback] = useState<CardFeedback | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [forgetClient, setForgetClient] = useState(false);

  const isRenpho = source === "renpho";
  const savedMode: RenphoMode =
    savedClientId !== "" && savedReadAccount === null ? "own" : "friend";
  const mode = modeDraft ?? savedMode;
  const readAccount = readAccountDraft ?? savedReadAccount ?? "";
  const clientId = clientIdDraft ?? savedClientId;
  const state = getHealthCardState(connection, savedClientId !== "");
  const disabled = busy !== null;
  /** Both cards have the same visible button texts: the source name disambiguates them. */
  const named = (label: string) => `${label} — ${name}`;

  const resetDrafts = () => {
    setClientIdDraft(null);
    setClientSecretDraft("");
    setModeDraft(null);
    setReadAccountDraft(null);
  };

  const runAction = async (action: CardAction, task: () => Promise<CardFeedback | null>) => {
    setBusy(action);
    setFeedback(null);
    try {
      setFeedback(await task());
    } catch {
      setFeedback({
        tone: "error",
        message: t(action === "toggle" ? "health.card.toggleError" : "health.card.actionError"),
        notes: [],
      });
    } finally {
      setBusy(null);
    }
  };

  const connect = async (event: FormEvent) => {
    event.preventDefault();
    if (disabled || connectLocked) return;
    if (isRenpho && mode === "friend" && !readAccount.trim()) {
      setFeedback({ tone: "error", message: t("health.renpho.readAccountMissing"), notes: [] });
      return;
    }
    const input = isRenpho
      ? buildRenphoConnectInput(
          {
            email: clientId,
            password: clientSecretDraft,
            readAccount: mode === "friend" ? readAccount : null,
          },
          { email: savedClientId, readAccount: savedReadAccount },
        )
      : buildHealthConnectInput(clientId, clientSecretDraft, savedClientId);
    // The secret is not kept on screen or in state once submitted.
    setClientSecretDraft("");
    onConnectingChange(true);
    await runAction("connect", async () => {
      setConfirming(false);
      const result = await connectHealthSource(source, input, { repository, providers });
      // Reload either way: the client id may have been saved before the consent failed.
      await onChanged();
      // A failed RENPHO connect may already have dropped another account's days.
      if (result.ok || isRenpho) notifyHealthDataChanged();
      if (!result.ok) return { tone: "error", message: result.message, notes: [] };
      resetDrafts();
      const account = result.connection.accountLabel;
      return {
        tone: "success",
        message: account
          ? t("health.card.connectSuccess", { account })
          : t("health.card.connectSuccessNoLabel"),
        notes: collectHealthConnectNotes(result, source),
      };
    });
    onConnectingChange(false);
  };

  const toggle = (enabled: boolean) =>
    runAction("toggle", async () => {
      await setHealthSourceEnabled(source, enabled, { repository });
      await onChanged();
      return null;
    });

  const syncNow = () =>
    runAction("sync", async () => {
      const summary = await triggerHealthSync({ force: true, sources: [source] });
      const result = describeHealthSync(summary, source);
      await onChanged();
      return {
        tone: result.outcome === "synced" ? "success" : "error",
        message:
          result.error ??
          t(`health.card.syncResult.${result.outcome}`, { count: result.recordCount }),
        notes: result.warnings,
      };
    });

  const disconnect = () =>
    runAction("disconnect", async () => {
      const result = await disconnectHealthSource(source, {
        repository,
        providers,
        forgetClient,
      });
      if (!result.ok) return { tone: "error", message: result.message, notes: [] };
      setConfirming(false);
      setForgetClient(false);
      resetDrafts();
      await onChanged();
      notifyHealthDataChanged();
      return { tone: "success", message: t("health.card.disconnected_ok"), notes: [] };
    });

  /** Not connected, but the client id/secret are still in the vault: remove them. */
  const forgetSavedClient = () =>
    runAction("disconnect", async () => {
      const result = await disconnectHealthSource(source, {
        repository,
        providers,
        forgetClient: true,
      });
      if (!result.ok) return { tone: "error", message: result.message, notes: [] };
      setConfirming(false);
      resetDrafts();
      await onChanged();
      return {
        tone: "success",
        message: t(isRenpho ? "health.renpho.forgetClient_ok" : "health.card.forgetClient_ok"),
        notes: [],
      };
    });

  return (
    <section className="field-card" aria-labelledby={titleId}>
      <h3 id={titleId} className="field-card__label">
        {name}
      </h3>
      <p className="field-card__helper">{t(`health.sources.${source}.description`)}</p>
      {source === "google_health" ? (
        <p className="field-card__helper">{t("health.unverifiedApp")}</p>
      ) : null}

      <div className="status-grid">
        <article className="status-card">
          <span>{t("health.card.status")}</span>
          <strong>{t(`health.card.state.${state}`)}</strong>
        </article>
        <article className="status-card">
          <span>{t("health.card.account")}</span>
          <strong>{(connection.connected && connection.accountLabel) || "—"}</strong>
        </article>
        <article className="status-card">
          <span>{t("health.card.connectedAt")}</span>
          <strong>
            {connection.connectedAt ? formatDateTimeShort(connection.connectedAt) : "—"}
          </strong>
        </article>
        <article className="status-card">
          <span>{t("health.card.lastSync")}</span>
          <strong>
            {connection.lastSyncAt
              ? formatDateTimeShort(connection.lastSyncAt)
              : t("health.card.never")}
          </strong>
          <span>{t(`health.card.syncStatus.${connection.lastSyncStatus}`)}</span>
        </article>
      </div>

      {connection.needsReconnect ? (
        <div className="banner">
          {t(
            isRenpho && savedMode === "own"
              ? "health.renpho.ownSessionEnded"
              : "health.card.needsReconnect",
          )}
        </div>
      ) : null}
      {connection.lastError ? (
        <div className="banner">
          {t("health.card.lastError")} : {connection.lastError}
        </div>
      ) : null}

      <form className="settings-form" onSubmit={(event) => void connect(event)}>
        {isRenpho ? (
          <fieldset className="renpho-mode" disabled={disabled}>
            <legend>{t("health.renpho.mode")}</legend>
            <SegmentedToggle<RenphoMode>
              options={[
                { value: "friend", label: t("health.renpho.modeFriend") },
                { value: "own", label: t("health.renpho.modeOwn") },
              ]}
              value={mode}
              onChange={setModeDraft}
            />
            <p className="field-card__helper">
              {t(mode === "friend" ? "health.renpho.friendHelp" : "health.renpho.ownHelp")}
            </p>
          </fieldset>
        ) : null}
        <label>
          <span>
            {t(
              isRenpho
                ? mode === "friend"
                  ? "health.renpho.emailFriend"
                  : "health.renpho.email"
                : "health.card.clientId",
            )}
          </span>
          <input
            type="text"
            autoComplete="off"
            spellCheck={false}
            value={clientId}
            disabled={disabled}
            onChange={(event) => setClientIdDraft(event.target.value)}
            placeholder={
              isRenpho
                ? undefined
                : t(
                    source === "oura"
                      ? "health.card.clientIdPlaceholderOura"
                      : "health.card.clientIdPlaceholderGoogle",
                  )
            }
          />
        </label>
        <label>
          <span>{t(isRenpho ? "health.renpho.password" : "health.card.clientSecret")}</span>
          <input
            type="password"
            autoComplete="off"
            value={clientSecretDraft}
            disabled={disabled}
            onChange={(event) => setClientSecretDraft(event.target.value)}
            placeholder={
              savedClientId
                ? t(isRenpho ? "health.renpho.passwordSaved" : "health.card.clientSecretSaved")
                : undefined
            }
          />
        </label>
        {isRenpho && mode === "friend" ? (
          <label>
            <span>{t("health.renpho.readAccount")}</span>
            <input
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={readAccount}
              disabled={disabled}
              onChange={(event) => setReadAccountDraft(event.target.value)}
            />
          </label>
        ) : null}
        <p className="field-card__helper">
          {isRenpho
            ? `${t("health.renpho.passwordHint")} ${t("health.renpho.historyHint")}`
            : `${t("health.card.clientSecretHint")} ${t("health.card.connectHint")}`}
        </p>
        <div className="form-actions">
          <button
            className="button button--primary"
            type="submit"
            disabled={disabled || connectLocked}
            aria-label={named(
              busy === "connect"
                ? t("health.card.connecting")
                : t(connection.connected ? "health.card.reconnect" : "health.card.connect"),
            )}
          >
            {busy === "connect"
              ? t("health.card.connecting")
              : t(connection.connected ? "health.card.reconnect" : "health.card.connect")}
          </button>
        </div>
      </form>

      {connection.connected ? (
        <>
          <label className="switch-row">
            <input
              type="checkbox"
              checked={connection.enabled}
              disabled={disabled}
              aria-label={named(t("health.card.enable"))}
              onChange={(event) => void toggle(event.target.checked)}
            />
            <span>{t("health.card.enable")}</span>
          </label>
          {connection.enabled ? null : (
            <p className="field-card__helper">{t("health.card.disabledNote")}</p>
          )}
          <div className="form-actions">
            <button
              className="button"
              type="button"
              disabled={
                disabled ||
                !connection.enabled ||
                connection.needsReconnect ||
                healthSyncState.status === "running"
              }
              aria-label={named(
                busy === "sync" ? t("health.card.syncing") : t("health.card.syncNow"),
              )}
              onClick={() => void syncNow()}
            >
              {busy === "sync" ? t("health.card.syncing") : t("health.card.syncNow")}
            </button>
            <button
              className="button"
              type="button"
              disabled={disabled || confirming}
              aria-label={named(t("health.card.disconnect"))}
              onClick={() => setConfirming(true)}
            >
              {t("health.card.disconnect")}
            </button>
          </div>
        </>
      ) : null}

      {!connection.connected && savedClientId !== "" ? (
        <div className="form-actions">
          <button
            className="button"
            type="button"
            disabled={disabled || confirming}
            aria-label={named(
              t(isRenpho ? "health.renpho.forgetSavedClient" : "health.card.forgetSavedClient"),
            )}
            onClick={() => setConfirming(true)}
          >
            {t(isRenpho ? "health.renpho.forgetSavedClient" : "health.card.forgetSavedClient")}
          </button>
        </div>
      ) : null}

      {!connection.connected && savedClientId !== "" && confirming ? (
        <fieldset className="banner" aria-labelledby={confirmTitleId}>
          <strong id={confirmTitleId}>
            {named(
              t(isRenpho ? "health.renpho.forgetConfirmTitle" : "health.card.forgetConfirmTitle"),
            )}
          </strong>
          <p>{t(isRenpho ? "health.renpho.forgetConfirmBody" : "health.card.forgetConfirmBody")}</p>
          <div className="form-actions">
            <button
              className="button button--primary"
              type="button"
              disabled={disabled}
              onClick={() => void forgetSavedClient()}
            >
              {t("health.card.forgetConfirm")}
            </button>
            <button
              className="button"
              type="button"
              disabled={disabled}
              onClick={() => setConfirming(false)}
            >
              {t("health.card.cancel")}
            </button>
          </div>
        </fieldset>
      ) : null}

      {connection.connected && confirming ? (
        <fieldset className="banner" aria-labelledby={confirmTitleId}>
          <strong id={confirmTitleId}>{named(t("health.card.confirmTitle"))}</strong>
          <p>
            {isRenpho
              ? t("health.renpho.confirmBody")
              : t("health.card.confirmBody", { source: name })}
          </p>
          <label className="switch-row">
            <input
              type="checkbox"
              checked={forgetClient}
              disabled={disabled}
              onChange={(event) => setForgetClient(event.target.checked)}
            />
            <span>{t(isRenpho ? "health.renpho.forgetClient" : "health.card.forgetClient")}</span>
          </label>
          <div className="form-actions">
            <button
              className="button button--primary"
              type="button"
              disabled={disabled}
              onClick={() => void disconnect()}
            >
              {busy === "disconnect" ? t("health.card.disconnecting") : t("health.card.confirm")}
            </button>
            <button
              className="button"
              type="button"
              disabled={disabled}
              onClick={() => {
                setConfirming(false);
                setForgetClient(false);
              }}
            >
              {t("health.card.cancel")}
            </button>
          </div>
        </fieldset>
      ) : null}

      {feedback ? (
        <div className="banner" role={feedback.tone === "error" ? "alert" : "status"}>
          <p>{feedback.message}</p>
          {feedback.notes.length > 0 ? (
            <>
              <p>{t("health.card.warningsTitle")}</p>
              <ul>
                {feedback.notes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  );
};
