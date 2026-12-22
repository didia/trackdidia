import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../../app/app-context";
import { logDebug } from "../../lib/debug";
import {
  type EveningLoopStatus,
  installEveningLoop,
  readEveningLoop,
  uninstallEveningLoop,
} from "../../lib/evening-loop";
import { formatTimestamp } from "../../lib/format";
import { SectionCard } from "../SectionCard";

const RESULTS = [
  "ok",
  "already_done",
  "too_late",
  "app_unreachable",
  "wrong_token",
  "no_token",
  "claude_missing",
  "claude_failed",
  "timeout",
  "incomplete",
  "refused",
  "failed",
] as const;

const ERRORS = ["node_missing", "claude_missing", "keychain_failed", "launchd_failed"] as const;

export const resultKey = (status: string): (typeof RESULTS)[number] =>
  RESULTS.find((known) => known === status) ?? "failed";

/** Installs or removes the job that prepares the evening on its own. */
export const EveningLoopSection = () => {
  const { t } = useTranslation("settings");
  const { repository, settings, updateSettings } = useAppContext();
  const [status, setStatus] = useState<EveningLoopStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const loops = settings.assistantLoopsEnabled;

  useEffect(() => {
    let cancelled = false;
    void readEveningLoop()
      .then((next) => {
        if (!cancelled) setStatus(next);
      })
      .catch((failure) => logDebug("warn", "settings.loop", "Failed to read the job", failure));
    return () => {
      cancelled = true;
    };
    // Read again when the routines are turned off, which removes the job.
  }, [loops]);

  if (!status?.supported) return null;

  const attempt = async (work: () => Promise<EveningLoopStatus>) => {
    setBusy(true);
    setError(null);
    try {
      setStatus(await work());
    } catch (failure) {
      const reason = failure instanceof Error ? failure.message : String(failure);
      setError(ERRORS.find((known) => reason.includes(known)) ?? "other");
      logDebug("warn", "settings.loop", "The job was not changed", failure);
    } finally {
      setBusy(false);
    }
  };

  const install = () =>
    attempt(() =>
      installEveningLoop(repository, {
        name: t("loop.clientName"),
        time: settings.assistantEveningTime,
        weeklyTime: settings.assistantWeeklyTime,
        port: settings.llmBridgePort,
      }),
    );

  // Without the tray, opening the closed app at run time would show its window.
  const ready = loops && settings.llmBridgeEnabled && settings.runInTray;
  const outdated =
    status.installed &&
    (status.stale ||
      status.time !== settings.assistantEveningTime ||
      status.weeklyTime !== settings.assistantWeeklyTime ||
      status.port !== settings.llmBridgePort);

  return (
    <SectionCard title={t("loop.title")} subtitle={t("loop.subtitle")}>
      {error ? (
        <div className="banner" role="alert">
          {t(`loop.error.${error as (typeof ERRORS)[number] | "other"}`)}
        </div>
      ) : null}
      <div className="settings-form">
        <label>
          <span>{t("loop.time")}</span>
          <input
            type="time"
            value={settings.assistantEveningTime}
            onChange={(event) => {
              const assistantEveningTime = event.target.value;
              if (!assistantEveningTime) return;
              void updateSettings((current) => ({ ...current, assistantEveningTime }));
            }}
          />
        </label>
        <label>
          <span>{t("loop.weeklyTime")}</span>
          <input
            type="time"
            value={settings.assistantWeeklyTime}
            onChange={(event) => {
              const assistantWeeklyTime = event.target.value;
              if (!assistantWeeklyTime) return;
              void updateSettings((current) => ({ ...current, assistantWeeklyTime }));
            }}
          />
        </label>
      </div>
      <p>
        {status.installed
          ? t("loop.installed", { time: status.time })
          : t(ready ? "loop.notInstalled" : "loop.needs")}
      </p>
      {outdated ? <p className="muted-copy">{t("loop.outdated")}</p> : null}
      {status.last ? (
        <p className="muted-copy">
          {t("loop.last", {
            when: formatTimestamp(status.last.at),
            result: t(`loop.result.${resultKey(status.last.status)}`),
          })}
        </p>
      ) : null}
      <div className="form-actions">
        <button
          type="button"
          className="button button--primary"
          disabled={busy || !ready}
          onClick={() => void install()}
        >
          {t(status.installed ? "loop.reinstall" : "loop.install")}
        </button>
        {status.installed ? (
          <button
            type="button"
            className="button button--ghost"
            disabled={busy}
            onClick={() => void attempt(() => uninstallEveningLoop(repository))}
          >
            {t("loop.remove")}
          </button>
        ) : null}
      </div>
    </SectionCard>
  );
};
