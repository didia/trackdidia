import { useCallback, useEffect, useRef, useState } from "react";
import type { HealthSource } from "../domain/health";
import { msUntilNextLocalMidnight } from "../lib/date";
import { logDebug } from "../lib/debug";
import {
  HEALTH_STORAGE_ERROR_MESSAGE,
  syncHealthSources,
  type HealthProviders,
  type HealthSyncSummary,
} from "../lib/health-sync";
import type { AppRepository } from "../lib/storage/repository";

/** The first automatic run waits this long after startup settles, so it never competes with it. */
export const HEALTH_SYNC_STARTUP_DELAY_MS = 5_000;
/** Margin after local midnight so the new day is unambiguous for every clock reading. */
const MIDNIGHT_MARGIN_MS = 1_000;

export interface HealthSyncState {
  status: "idle" | "running";
  /** The last finished run (automatic or manual) of this session, or `null` before the first. */
  lastRun: HealthSyncSummary | null;
}

export interface TriggerHealthSyncOptions {
  /** Defaults to `true`: a manual trigger bypasses the automatic minimum interval. */
  force?: boolean;
  sources?: readonly HealthSource[];
}

export interface HealthSyncController {
  state: HealthSyncState;
  /**
   * False in the browser preview, under the in-memory startup fallback, before startup settles and
   * outside the personal profile: health sync, connect and disconnect are not offered there.
   */
  available: boolean;
  /** Increments whenever a sync stored new or changed data (or `notifyDataChanged` is called). */
  revision: number;
  /**
   * Runs a sync now (forced unless `force: false`). Resolves `null` when sync is unavailable here
   * (browser preview, startup fallback, work profile). Never rejects.
   */
  trigger: (options?: TriggerHealthSyncOptions) => Promise<HealthSyncSummary | null>;
  /** For callers that changed health data themselves (connect, disconnect): reload mounted views. */
  notifyDataChanged: () => void;
}

export interface UseHealthSyncOptions {
  browserPreview: boolean;
  /** `!loading && !startupError`: never true during bootstrap or the in-memory fallback. */
  allowStart: boolean;
  /** Health data belongs to the personal profile only. */
  enabled: boolean;
  /** The reconciled local day; a change triggers an automatic run. */
  calendarDay: string;
  /** Test seams. */
  providers?: HealthProviders;
  now?: () => Date;
  startupDelayMs?: number;
}

const idleState: HealthSyncState = { status: "idle", lastRun: null };

/**
 * Keeps health data fresh without ever blocking startup: one automatic run shortly after startup
 * settles, one after each local-day boundary, and one when the window regains focus or the document
 * becomes visible. Automatic runs are throttled per source by the service (30 minutes), and the
 * service is single-flight, so overlapping triggers collapse into one run. A complete no-op in the
 * browser preview, under the startup fallback and outside the personal profile.
 */
export const useHealthSync = (
  repository: AppRepository | null,
  options: UseHealthSyncOptions,
): HealthSyncController => {
  const { browserPreview, allowStart, enabled, calendarDay } = options;
  const active = Boolean(repository) && !browserPreview && allowStart && enabled;
  const [state, setState] = useState<HealthSyncState>(idleState);
  const [revision, setRevision] = useState(0);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const repositoryRef = useRef(repository);
  repositoryRef.current = repository;
  const activeRef = useRef(active);
  activeRef.current = active;
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const notifyDataChanged = useCallback(() => setRevision((current) => current + 1), []);

  // Manual runs show "running"; automatic ones stay silent (a focus event that every source
  // throttles must not re-render the app twice). The counter keeps overlapping runs honest.
  const visibleRunsRef = useRef(0);

  const run = useCallback(
    async (candidate: AppRepository, request: TriggerHealthSyncOptions & { force: boolean }) => {
      if (request.force) {
        visibleRunsRef.current += 1;
        if (aliveRef.current) setState((current) => ({ ...current, status: "running" }));
      }
      try {
        const summary = await syncHealthSources({
          repository: candidate,
          providers: optionsRef.current.providers,
          now: optionsRef.current.now,
          force: request.force,
          sources: request.sources,
        });
        // The repository may have been replaced or sync switched off while this ran.
        if (aliveRef.current && activeRef.current && repositoryRef.current === candidate) {
          // A run that only found sources read moments ago (or not connected) has nothing to report.
          const onlyThrottled =
            summary.results.every((result) => result.status === "skipped") &&
            summary.results.some((result) => result.skipReason === "throttled");
          if (request.force || !onlyThrottled) {
            setState((current) => ({
              // A manual run other than this one may still be queued or fetching.
              status: visibleRunsRef.current > (request.force ? 1 : 0) ? current.status : "idle",
              lastRun: summary,
            }));
          }
          // A rolled-back write counts too: decorated daily reads run outside the writer queue,
          // so a mounted view may have read rows that were never committed.
          const rolledBack = summary.results.some(
            (result) => result.error === HEALTH_STORAGE_ERROR_MESSAGE,
          );
          if (summary.changed || rolledBack) setRevision((current) => current + 1);
        }
        return summary;
      } catch {
        // `syncHealthSources` never rejects; this is the last line of defence for the UI.
        logDebug("error", "health.sync", "Echec inattendu de la synchronisation sante");
        return null;
      } finally {
        if (request.force) {
          visibleRunsRef.current -= 1;
          if (aliveRef.current && visibleRunsRef.current === 0) {
            setState((current) =>
              current.status === "idle" ? current : { ...current, status: "idle" },
            );
          }
        }
      }
    },
    [],
  );

  const trigger = useCallback(
    async (request: TriggerHealthSyncOptions = {}) => {
      const candidate = repositoryRef.current;
      if (!candidate || !activeRef.current) return null;
      return run(candidate, { force: request.force ?? true, sources: request.sources });
    },
    [run],
  );

  const automatic = useCallback(() => {
    const candidate = repositoryRef.current;
    if (!candidate || !activeRef.current) return;
    void run(candidate, { force: false });
  }, [run]);

  // Startup, midnight, focus and visibility. Restarts only when sync becomes (in)active or the
  // repository changes.
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    let midnightTimer: number | undefined;

    const startupTimer = window.setTimeout(() => {
      if (!cancelled) automatic();
    }, optionsRef.current.startupDelayMs ?? HEALTH_SYNC_STARTUP_DELAY_MS);

    const scheduleMidnight = () => {
      window.clearTimeout(midnightTimer);
      midnightTimer = window.setTimeout(() => {
        if (cancelled) return;
        automatic();
        scheduleMidnight();
      }, msUntilNextLocalMidnight() + MIDNIGHT_MARGIN_MS);
    };
    scheduleMidnight();

    const onResume = () => {
      if (!cancelled && document.visibilityState !== "hidden") automatic();
    };
    window.addEventListener("focus", onResume);
    document.addEventListener("visibilitychange", onResume);

    return () => {
      cancelled = true;
      window.clearTimeout(startupTimer);
      window.clearTimeout(midnightTimer);
      window.removeEventListener("focus", onResume);
      document.removeEventListener("visibilitychange", onResume);
    };
  }, [active, repository, automatic]);

  // The reconciled calendar day changed (midnight, or the app was resumed on a later day).
  const lastDayRef = useRef(calendarDay);
  useEffect(() => {
    if (lastDayRef.current === calendarDay) return;
    lastDayRef.current = calendarDay;
    if (active) automatic();
  }, [calendarDay, active, automatic]);

  // A different repository (or sync switched off) discards the previous run's summary.
  useEffect(() => {
    setState(idleState);
  }, [repository, active]);

  return { state, available: active, revision, trigger, notifyDataChanged };
};

/** Context fields for tests and previews that render without `AppProvider`. */
export const inertHealthSyncContext = {
  healthSyncState: idleState,
  healthSyncAvailable: true,
  triggerHealthSync: async () => null,
  healthRevision: 0,
  notifyHealthDataChanged: () => undefined,
} as const;
