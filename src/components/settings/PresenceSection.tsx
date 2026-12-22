import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../../app/app-context";
import { subscribeAssistantChange } from "../../app/assistant-change";
import { subscribeAssistantClientsChange } from "../../app/assistant-clients-change";
import { logDebug } from "../../lib/debug";
import {
  applyDesktopShellPrefs,
  readLaunchAtLogin,
  readTrayExists,
} from "../../lib/desktop-shell";
import { uninstallEveningLoop } from "../../lib/evening-loop";
import { formatTimestamp } from "../../lib/format";
import type { AppRepository } from "../../lib/storage/repository";
import { SectionCard } from "../SectionCard";

interface Activity {
  lastCall: string | null;
  lastLoop: string | null;
}

const latest = (instants: Array<string | null>): string | null =>
  instants.reduce<string | null>(
    (best, value) => (value && (!best || value > best) ? value : best),
    null,
  );

const loadActivity = async (repository: AppRepository): Promise<Activity> => {
  const [clients, runs] = await Promise.all([
    repository.listAssistantClients(),
    repository.listAssistantRuns({ status: "completed" }),
  ]);
  // A routine is a run of a scheduled client, not the run of a single call.
  const loops = new Set(clients.filter((client) => client.preset === "loop").map((c) => c.id));
  return {
    lastCall: latest(clients.map((client) => client.lastUsedAt)),
    lastLoop: latest(
      runs
        .filter((run) => loops.has(run.clientId) && run.kind !== "adhoc")
        .map((run) => run.endedAt),
    ),
  };
};

/** Is the app there when an assistant calls, and what to press when it is not. */
export const PresenceSection = () => {
  const { t } = useTranslation("settings");
  const { repository, settings, updateSettings, browserPreview, llmBridgeStatus, retryLlmBridge } =
    useAppContext();
  const [activity, setActivity] = useState<Activity>({ lastCall: null, lastLoop: null });
  // What the system holds, which may differ from the saved preference.
  const [registered, setRegistered] = useState<boolean | null>(null);
  const [trayExists, setTrayExists] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      loadActivity(repository)
        .then((next) => {
          if (!cancelled) setActivity(next);
        })
        .catch((error) => logDebug("warn", "settings.presence", "Failed to read activity", error));
    void load();
    const stop = [subscribeAssistantChange(load), subscribeAssistantClientsChange(load)];
    // A call that only reads announces no change: looking at the page again refreshes it.
    window.addEventListener("focus", load);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", load);
      for (const unsubscribe of stop) unsubscribe();
    };
  }, [repository]);

  useEffect(() => {
    let cancelled = false;
    void readLaunchAtLogin(browserPreview).then((value) => {
      if (!cancelled) setRegistered(value);
    });
    void readTrayExists(browserPreview).then((value) => {
      if (!cancelled) setTrayExists(value);
    });
    return () => {
      cancelled = true;
    };
  }, [browserPreview, settings.launchAtLogin, settings.runInTray, busy]);

  const fix = async (change: { runInTray?: true; launchAtLogin?: true }) => {
    setBusy(true);
    setFailed(false);
    try {
      const next = {
        runInTray: change.runInTray ?? settings.runInTray,
        launchAtLogin: change.launchAtLogin ?? settings.launchAtLogin,
      };
      await updateSettings((current) => ({ ...current, ...change }));
      const result = await applyDesktopShellPrefs(next, browserPreview);
      setFailed(Boolean(result.trayError || result.autostartError));
    } catch (error) {
      logDebug("warn", "settings.presence", "Failed to apply a fix", error);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const enableBridge = () =>
    void updateSettings((current) => ({ ...current, llmBridgeEnabled: true })).catch(() =>
      setFailed(true),
    );

  const startsAtLogin = settings.launchAtLogin && registered !== false;
  const resident = settings.runInTray && trayExists !== false;
  const listening = settings.llmBridgeEnabled && llmBridgeStatus.state === "running";
  const bridgeFix = !settings.llmBridgeEnabled
    ? { label: t("presence.enableBridge"), run: enableBridge }
    : llmBridgeStatus.state === "error"
      ? { label: t("presence.retry"), run: retryLlmBridge }
      : null;

  const rows = [
    {
      key: "resident",
      value: resident ? t("presence.yes") : t("presence.no"),
      fix: resident
        ? null
        : { label: t("presence.stayInTray"), run: () => void fix({ runInTray: true }) },
    },
    {
      key: "login",
      value: startsAtLogin ? t("presence.yes") : t("presence.no"),
      fix: startsAtLogin
        ? null
        : { label: t("presence.startAtLogin"), run: () => void fix({ launchAtLogin: true }) },
    },
    { key: "bridge", value: listening ? t("presence.yes") : t("presence.no"), fix: bridgeFix },
    {
      key: "lastCall",
      value: activity.lastCall ? formatTimestamp(activity.lastCall) : t("presence.never"),
      fix: null,
    },
    {
      key: "lastLoop",
      value: activity.lastLoop ? formatTimestamp(activity.lastLoop) : t("presence.never"),
      fix: null,
    },
  ] as const;

  return (
    <SectionCard title={t("presence.title")} subtitle={t("presence.subtitle")}>
      {failed ? (
        <div className="banner" role="alert">
          {t("presence.failed")}
        </div>
      ) : null}
      <label className="switch-row">
        <input
          type="checkbox"
          checked={settings.assistantLoopsEnabled}
          onChange={(event) => {
            const assistantLoopsEnabled = event.target.checked;
            void updateSettings((current) => ({ ...current, assistantLoopsEnabled }))
              // Off restores how it was: no job keeps running.
              .then(() => (assistantLoopsEnabled ? undefined : uninstallEveningLoop(repository)))
              .catch(() => setFailed(true));
          }}
        />
        <span>{t("presence.loops")}</span>
      </label>
      {settings.assistantLoopsEnabled ? (
        <label className="field-card">
          <span className="field-card__label">{t("presence.wakeTime")}</span>
          <input
            type="time"
            value={settings.wakeTimeTarget}
            onChange={(event) => {
              const wakeTimeTarget = event.target.value;
              void updateSettings((current) => ({ ...current, wakeTimeTarget })).catch(() =>
                setFailed(true),
              );
            }}
          />
          <small>{t("presence.wakeTimeHint")}</small>
        </label>
      ) : null}
      <dl className="presence-list">
        {rows.map((row) => (
          <div key={row.key}>
            <dt>{t(`presence.${row.key}`)}</dt>
            <dd>
              <span>{row.value}</span>
              {row.fix ? (
                <button
                  type="button"
                  className="button button--ghost"
                  disabled={browserPreview || busy}
                  onClick={row.fix.run}
                >
                  {row.fix.label}
                </button>
              ) : null}
            </dd>
          </div>
        ))}
      </dl>
    </SectionCard>
  );
};
