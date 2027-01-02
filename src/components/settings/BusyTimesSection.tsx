import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../../app/app-context";
import { connectBusyTimes, disconnectBusyTimes, refreshBusyTimes } from "../../lib/busy/connection";
import { resolveCalendarSyncOAuthClientId } from "../../lib/calendar/google-calendar-oauth";
import { formatTimestamp } from "../../lib/format";
import { logDebug } from "../../lib/debug";
import { SectionCard } from "../SectionCard";

const ERRORS = [
  "missing_client_id",
  "missing_client_secret",
  "missing_refresh_token",
  "access_denied",
  "oauth_loopback_busy",
  "oauth_state_mismatch",
  "reconnect_required",
  "request_failed",
  "unreadable_calendar",
  "connect_failed",
  "disconnect_failed",
] as const;
const errorKey = (code: string) => ERRORS.find((known) => known === code) ?? "connect_failed";

/** "Heures occupées": an optional Google connection that reads when you are taken, never what for. */
export const BusyTimesSection = () => {
  const { t } = useTranslation("settings");
  const { repository, settings, updateSettings, browserPreview, deviceProfile } = useAppContext();
  const busyTimes = settings.busyTimes;
  const [clientId, setClientId] = useState(busyTimes.clientId);
  const [clientSecret, setClientSecret] = useState("");
  const [calendars, setCalendars] = useState(busyTimes.calendarIds.join("\n"));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // The calendar sync's client id serves here too: it is the same Google project.
  // Filled once: what you clear or type afterwards stays.
  useEffect(() => {
    let cancelled = false;
    repository
      .getCalendarSyncSettings()
      .then((sync) => {
        const known = resolveCalendarSyncOAuthClientId(sync.oauthClientId);
        if (!cancelled && known) setClientId((current) => current || known);
      })
      .catch((failure) =>
        logDebug("warn", "settings.busy", "Failed to read the client id", failure),
      );
    return () => {
      cancelled = true;
    };
  }, [repository]);

  if (browserPreview || deviceProfile !== "personal") return null;

  const run = async (action: () => Promise<{ ok: boolean; error?: string } | void>) => {
    setBusy(true);
    setError("");
    try {
      const result = await action();
      if (result && !result.ok) setError(result.error ?? "connect_failed");
      // The connection writes through the repository: read the settings again for this screen.
      await updateSettings((current) => current);
    } catch (failure) {
      logDebug("warn", "settings.busy", "Busy times action failed", failure);
      setError("connect_failed");
    } finally {
      setBusy(false);
    }
  };

  const saveCalendars = async () => {
    const calendarIds = [...new Set(calendars.split("\n").map((line) => line.trim()))].filter(
      Boolean,
    );
    if (JSON.stringify(calendarIds) === JSON.stringify(busyTimes.calendarIds)) return;
    await updateSettings((current) => ({
      ...current,
      busyTimes: { ...current.busyTimes, calendarIds, fetchedAt: "" },
    }));
  };

  const failure = error || busyTimes.error;

  return (
    <SectionCard title={t("busy.title")} subtitle={t("busy.subtitle")}>
      <div className="settings-form">
        <label className="stacked-field">
          <span>{t("busy.clientId")}</span>
          <input
            type="text"
            value={clientId}
            disabled={busyTimes.state === "connected"}
            onChange={(event) => setClientId(event.target.value)}
          />
        </label>
        {busyTimes.state !== "connected" ? (
          <>
            <label className="stacked-field">
              <span>{t("busy.clientSecret")}</span>
              <input
                type="password"
                autoComplete="off"
                value={clientSecret}
                disabled={busy}
                placeholder={
                  busyTimes.state === "reconnect_required" ? t("busy.clientSecretSaved") : undefined
                }
                onChange={(event) => setClientSecret(event.target.value)}
              />
            </label>
            <p className="field-card__helper">{t("busy.clientSecretHint")}</p>
          </>
        ) : null}
        <label className="stacked-field">
          <span>{t("busy.calendars")}</span>
          <textarea
            rows={2}
            value={calendars}
            onChange={(event) => setCalendars(event.target.value)}
            onBlur={() =>
              void saveCalendars().catch((failure) => {
                logDebug("warn", "settings.busy", "Failed to save the calendars", failure);
                setError("connect_failed");
              })
            }
          />
        </label>
        <p className="field-card__helper">{t("busy.calendarsHint")}</p>
      </div>
      {failure ? (
        <div className="banner" role="alert">
          {t(`busy.errors.${errorKey(failure)}`)}
        </div>
      ) : null}
      <p className="field-card__helper">
        {busyTimes.state !== "connected"
          ? t("busy.notConnected")
          : busyTimes.fetchedAt
            ? t("busy.readAt", { when: formatTimestamp(busyTimes.fetchedAt) })
            : t("busy.neverRead")}
      </p>
      <div className="form-actions">
        {busyTimes.state === "connected" ? (
          <button
            type="button"
            className="button button--primary"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await saveCalendars();
                await refreshBusyTimes(repository);
              })
            }
          >
            {t("busy.refresh")}
          </button>
        ) : (
          <button
            type="button"
            className="button button--primary"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                // The secret is not kept on screen or in state once submitted.
                setClientSecret("");
                await saveCalendars();
                return connectBusyTimes(repository, { clientId: clientId.trim(), clientSecret });
              })
            }
          >
            {t(busyTimes.state === "off" ? "busy.connect" : "busy.reconnect")}
          </button>
        )}
        {busyTimes.state !== "off" ? (
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => void run(() => disconnectBusyTimes(repository))}
          >
            {t("busy.disconnect")}
          </button>
        ) : null}
      </div>
    </SectionCard>
  );
};
