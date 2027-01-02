import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PropsWithChildren,
} from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router-dom";
import { FirstRunProfileChoice } from "../components/FirstRunProfileChoice";
import { BackupOverlapBanner } from "../components/BackupOverlapBanner";
import { DebugPanel } from "../components/DebugPanel";
import type { SettingsUpdater } from "../domain/settings";
import type { HealthSyncSummary } from "../lib/health-sync";
import type { AppSettings } from "../domain/types";
import { CoachPulseService } from "../lib/ai/coach-pulse-service";
import { GatewayAiProvider } from "../lib/ai/structured-provider";
import { isBackupDestinationMissing } from "../lib/backup";
import {
  getDebugEnabled,
  installDebugInstrumentation,
  logDebug,
  setDebugEnabled as persistDebugEnabled,
} from "../lib/debug";
import { rescueTimeCredentialFingerprint } from "../lib/rescuetime/credential-fingerprint";
import { applyDefinitionSettings } from "../domain/definitions";
import { setPomodoroMinutes } from "../lib/pomodoro/engine";
import { createSerialQueue } from "../lib/serial-queue";
import { syncAutomationKeyFor } from "../lib/sync/gate";
import { isTauriRuntime } from "../lib/storage/factory";
import type { AppRepository } from "../lib/storage/repository";
import { useAutoBackupScheduler } from "./use-auto-backup-scheduler";
import { useBootstrap } from "./use-bootstrap";
import { subscribeAssistantChange } from "./assistant-change";
import { notifyGtdExternalChange } from "./gtd-external-change";
import { useCalendarSync } from "./use-calendar-sync";
import { useDesktopShell } from "./use-desktop-shell";
import { useStartupReport } from "./use-startup-report";
import {
  useHealthSync,
  type HealthSyncState,
  type TriggerHealthSyncOptions,
} from "./use-health-sync";
import { useTimeEvidenceRetention } from "./use-time-evidence-retention";
import { useWeightRewards } from "./use-weight-rewards";
import { useLlmBridge, type LlmBridgeStatus } from "./use-llm-bridge";
import { useEveningLoopGuard } from "./use-evening-loop-guard";
import { useMorningRun } from "./use-morning-run";
import { useLocalDayReconciliation } from "./use-local-day-reconciliation";
import { type MultiDeviceSyncController, useMultiDeviceSync } from "./use-multi-device-sync";
import { usePomodoroController, type PomodoroControllerValue } from "./use-pomodoro-controller";
import { usePulseScheduler } from "./use-pulse-scheduler";

export interface AppContextValue {
  repository: AppRepository;
  settings: AppSettings;
  deviceProfile: AppSettings["syncProfile"];
  updateSettings: (updater: SettingsUpdater) => Promise<AppSettings>;
  coachService: CoachPulseService;
  browserPreview: boolean;
  debugEnabled: boolean;
  setDebugEnabled: (enabled: boolean) => void;
  pomodoro: PomodoroControllerValue;
  /** Increments when the pulse engine persists a new coach message for today. */
  pulseRevision: number;
  /** Current local `YYYY-MM-DD`. Changes when the local-day boundary reconciles. */
  calendarDay: string;
  /** State of the local MCP endpoint for LLM clients (Settings shows it). */
  llmBridgeStatus: LlmBridgeStatus;
  /** Re-attempts starting the endpoint after a failure, without changing any setting. */
  retryLlmBridge: () => void;
  /** EXPERIMENTAL multi-device sync (manual and automatic; see `docs/multi-device-sync.md`). */
  sync: MultiDeviceSyncController;
  /** Oura / Google Health / RENPHO sync (device-local; see `docs/health-sources.md#sync`). */
  healthSyncState: HealthSyncState;
  /** False in the browser preview, under the in-memory startup fallback and on the work profile. */
  healthSyncAvailable: boolean;
  /**
   * Runs a health sync now (forced by default: bypasses the 30-minute automatic throttle).
   * Resolves `null` when sync is unavailable (browser preview, startup fallback, work profile).
   */
  triggerHealthSync: (options?: TriggerHealthSyncOptions) => Promise<HealthSyncSummary | null>;
  /** Increments when health records changed; reload mounted health views when it does. */
  healthRevision: number;
  /** Call after changing health data outside a sync (connect, disconnect) to reload views. */
  notifyHealthDataChanged: () => void;
}

const AppContext = createContext<AppContextValue | null>(null);

/** For pieces that only add something when the app is around them, and work without it. */
export const useOptionalAppContext = (): AppContextValue | null => useContext(AppContext);

export const useAppContext = (): AppContextValue => {
  const value = useContext(AppContext);
  if (!value) {
    throw new Error("useAppContext must be used inside AppProvider");
  }
  return value;
};

export const AppProvider = ({ children }: PropsWithChildren) => {
  const { t: tCommon } = useTranslation("common");
  const { t: tSettings } = useTranslation("settings");
  // Backups and automatic multi-device syncs (the startup pull included) take turns in this lane.
  const [syncLane] = useState(createSerialQueue);
  const {
    repository,
    settings,
    setSettings,
    loading,
    startupError,
    startupStage,
    startupSync,
    profileChoice,
  } = useBootstrap({ runExclusive: syncLane.run });
  const navigate = useNavigate();
  const [debugEnabled, setDebugEnabledState] = useState(getDebugEnabled);
  const [syncRevision, setSyncRevision] = useState(0);
  const coachService = useMemo(() => new CoachPulseService(new GatewayAiProvider()), []);
  const [startupWorkQueue] = useState(createSerialQueue);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  // Assigned during render so the timer screens never draw with the previous lengths.
  setPomodoroMinutes(settings.pomodoroMinutes);
  applyDefinitionSettings(settings.principles, settings.yearLists, undefined, settings.yearPlans);
  const calendarDay = useLocalDayReconciliation(
    repository,
    settings.syncProfile === "personal" && settings.financeEnabled,
    settings.syncProfile === "personal" && settings.financeNotifyRunout,
  );
  const pomodoro = usePomodoroController(repository, calendarDay, syncRevision);
  const pomodoroRef = useRef(pomodoro);
  pomodoroRef.current = pomodoro;
  const browserPreview = !isTauriRuntime();
  useDesktopShell({ browserPreview, allowStart: !loading && !startupError, settings });
  useStartupReport({
    needsAttention: Boolean(startupError || profileChoice),
    ready: !loading,
  });
  useEveningLoopGuard({
    repository,
    ready: !browserPreview && !loading && !startupError && !profileChoice,
    allowed:
      settings.assistantLoopsEnabled &&
      settings.llmBridgeEnabled &&
      settings.syncProfile === "personal",
  });

  const getSettings = useCallback(() => settingsRef.current, []);

  const getFocusSessionActive = useCallback(() => {
    const activeSession = pomodoroRef.current.state.activeSession;
    return activeSession?.kind === "focus" && activeSession.status === "running";
  }, []);
  const enqueueStartupWork = useCallback(
    (work: () => Promise<void>) => startupWorkQueue.run(work),
    [startupWorkQueue],
  );

  const publishSettings = useCallback(
    (nextSettings: AppSettings) => {
      settingsRef.current = nextSettings;
      setSettings(nextSettings);
    },
    [setSettings],
  );

  const updateSettings = useCallback(
    async (updater: SettingsUpdater) => {
      if (!repository) throw new Error("Repository is not initialized");
      let previousKey = "";
      const nextSettings = await repository.updateSettings((current) => {
        previousKey = current.rescuetimeApiKey.trim();
        return updater(current);
      });
      publishSettings(nextSettings);
      const nextKey = nextSettings.rescuetimeApiKey.trim();
      if (previousKey !== nextKey) {
        // Never log the key. Cache correctness already uses credential fingerprints.
        try {
          await repository.pruneRescueTimeSnapshotCache(
            nextKey ? await rescueTimeCredentialFingerprint(nextKey) : null,
          );
        } catch {
          // Housekeeping failure must not fail a successfully persisted update.
        }
      }
      return nextSettings;
    },
    [repository, publishSettings],
  );

  // The assistant writes a setting too (today's priorities): screens read it from here. Only that
  // key is taken, so a change of yours being saved is never read back over.
  useEffect(() => {
    if (!repository) return;
    return subscribeAssistantChange(() => {
      void repository
        .getSettings()
        .then(({ todayPriorities, upcomingPriorities }) =>
          publishSettings({ ...settingsRef.current, todayPriorities, upcomingPriorities }),
        )
        .catch(() => undefined);
    });
  }, [repository, publishSettings]);

  // Data merged from another laptop reaches the screens that are already open: GTD, Today and Daily
  // through the external-change channel, the Pomodoro views through their reload key. (The calendar
  // day does not change within a day, so the day-boundary republish alone would not reach them.)
  const onSyncDataChanged = useCallback(() => {
    notifyGtdExternalChange();
    setSyncRevision((current) => current + 1);
  }, []);
  // Automatic sync runs only when enabled on desktop storage.
  const syncAutomationKey = syncAutomationKeyFor({
    browserPreview,
    startupError,
    debugEnabled,
    settings,
  });
  const sync = useMultiDeviceSync(repository, {
    browserPreview,
    getSettings,
    updateSettings,
    automationKey: syncAutomationKey,
    startupSync,
    runExclusive: syncLane.run,
    onDataChanged: onSyncDataChanged,
  });

  const [calendarPeerWarning, setCalendarPeerWarning] = useState<string | null>(null);
  useCalendarSync(repository, {
    browserPreview,
    allowStart: !loading && !startupError,
    checkPeers: sync.checkCalendarPeers,
    syncEnabled: settings.multiDeviceSyncEnabled,
    onBlocked: setCalendarPeerWarning,
  });

  const health = useHealthSync(repository, {
    browserPreview,
    allowStart: !loading && !startupError,
    enabled: settings.syncProfile === "personal",
    calendarDay,
  });

  const { status: llmBridgeStatus, retry: retryLlmBridge } = useLlmBridge(repository, {
    browserPreview,
    allowStart: !loading && !startupError,
    enabled: settings.llmBridgeEnabled,
    port: settings.llmBridgePort,
    // Not forced: a source read in the last half hour is fresh enough.
    beforeEveningRun: () => health.trigger({ force: false }),
  });

  useMorningRun({
    repository,
    allowed:
      !browserPreview &&
      !loading &&
      !startupError &&
      !profileChoice &&
      settings.assistantLoopsEnabled &&
      settings.llmBridgeEnabled &&
      settings.syncProfile === "personal" &&
      // The run talks to the app: asked before the bridge listens, it would fail.
      llmBridgeStatus.state === "running",
  });

  useTimeEvidenceRetention(repository, settings, {
    allowStart: !loading && !startupError,
    calendarDay,
  });

  useWeightRewards(repository, settings.weightMilestones, {
    allowStart: !loading && !startupError && settings.syncProfile === "personal",
    calendarDay,
    healthRevision: health.revision,
    updateSettings,
  });

  useEffect(() => {
    installDebugInstrumentation();
    logDebug("info", "app.bootstrap", "Demarrage du bootstrap React", {
      debugEnabled: getDebugEnabled(),
      tauriRuntime: isTauriRuntime(),
    });
  }, []);

  const pulseRevision = usePulseScheduler(
    settings.syncProfile === "personal" ? repository : null,
    coachService,
    getFocusSessionActive,
    {
      getSettings,
      updateSettings,
      enqueueStartupWork,
    },
  );
  useAutoBackupScheduler(repository, getSettings, publishSettings, {
    enqueueStartupWork,
    // Only a session with automatic sync has anything to take turns with; otherwise the backup runs
    // exactly as it did before sync existed.
    ...(syncAutomationKey === null ? {} : { runExclusive: syncLane.run }),
  });

  const setDebugEnabled = useCallback((enabled: boolean) => {
    persistDebugEnabled(enabled);
    setDebugEnabledState(enabled);
    logDebug("info", "debug", enabled ? "Mode debug active" : "Mode debug desactive");
  }, []);

  const value = useMemo<AppContextValue | null>(
    () =>
      repository
        ? {
            repository,
            settings,
            deviceProfile: settings.syncProfile,
            updateSettings,
            coachService,
            browserPreview,
            debugEnabled,
            setDebugEnabled,
            pomodoro,
            pulseRevision,
            calendarDay,
            llmBridgeStatus,
            retryLlmBridge,
            sync,
            healthSyncState: health.state,
            healthSyncAvailable: health.available,
            triggerHealthSync: health.trigger,
            healthRevision: health.revision,
            notifyHealthDataChanged: health.notifyDataChanged,
          }
        : null,
    [
      repository,
      settings,
      updateSettings,
      coachService,
      browserPreview,
      debugEnabled,
      setDebugEnabled,
      pomodoro,
      pulseRevision,
      calendarDay,
      llmBridgeStatus,
      retryLlmBridge,
      sync,
      health.state,
      health.available,
      health.trigger,
      health.revision,
      health.notifyDataChanged,
    ],
  );

  if (profileChoice) {
    return (
      <FirstRunProfileChoice
        {...profileChoice}
        onJoin={() => {
          void profileChoice.choose("personal").then((ok) => {
            if (ok) navigate("/parametres?section=sauvegarde");
          });
        }}
      />
    );
  }

  if (loading || !value) {
    return (
      <>
        <div className="splash">
          <div className="splash__panel">
            <p className="eyebrow">{tCommon("brand")}</p>
            <h1>{tCommon("startup.splashTitle")}</h1>
            <p>{tCommon("startup.splashBody")}</p>
            <p>
              <strong>{tCommon("startup.stageLabel")}</strong> {startupStage}
            </p>
          </div>
        </div>
        <DebugPanel enabled forced />
      </>
    );
  }

  return (
    <AppContext.Provider value={value}>
      {startupError ? (
        <div className="banner">
          {tCommon("startup.sqliteFallback")}
          <br />
          {tCommon("startup.detail")} {startupError}
        </div>
      ) : null}
      {isTauriRuntime() && isBackupDestinationMissing(settings) ? (
        <div className="banner">
          {tSettings("backup.destinationMissing")}{" "}
          <Link to="/parametres?section=sauvegarde">
            {tSettings("backup.destinationMissingLink")}
          </Link>
        </div>
      ) : null}
      {isTauriRuntime() ? <BackupOverlapBanner settings={settings} /> : null}
      {calendarPeerWarning ? (
        <div className="banner banner--danger" role="alert">
          {calendarPeerWarning}{" "}
          <Link to="/parametres?section=connexions">Calendrier et synchronisation</Link>
        </div>
      ) : null}
      {children}
      <DebugPanel enabled={debugEnabled} forced={Boolean(startupError)} />
    </AppContext.Provider>
  );
};

export { AppContext };
