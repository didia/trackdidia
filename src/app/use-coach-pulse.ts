import { useCallback, useEffect, useRef, useState } from "react";
import type { AiProviderId, CoachPulseResult, CoachPulseStance, DailyEntry } from "../domain/types";
import { withAiProvider } from "../lib/ai/gateway";
import { loadPassiveCoachPulse, refreshCoachPulse } from "../lib/ai/coach-pulse-loader";
import { logDebug } from "../lib/debug";
import { useAppContext } from "./app-context";
import { useLatestRequest } from "./use-latest-request";
import { useRequestSettings } from "./use-request-settings";

export interface CoachPulseRefreshOptions {
  trigger: "auto" | "explicit";
  bypassCache?: boolean;
  skipRescueTimeFetch?: boolean;
  /** Open surface only: force a stance instead of the latest stored pulse's. */
  stance?: CoachPulseStance;
  slotHour?: number;
  /** Ask another AI for this one request. */
  provider?: AiProviderId;
}

export interface UseCoachPulseInput {
  date: string | undefined;
  entry: DailyEntry | null | undefined;
  stance: "open" | "close";
  /** Bumped by the pulse engine when it persists a new pulse; triggers a passive reload. */
  pulseRevision?: number;
}

/**
 * Coach pulse state for a ritual page: passive load on open (store, then local, then AI;
 * see `loadPassiveCoachPulse`) plus explicit refresh. Stale responses are dropped, and a
 * passive load never overwrites an explicit refresh that is in flight.
 */
export const useCoachPulse = ({ date, entry, stance, pulseRevision }: UseCoachPulseInput) => {
  const { repository, settings, coachService } = useAppContext();
  const [result, setResult] = useState<CoachPulseResult | null>(null);
  const [loading, setLoading] = useState(true);
  /* The day whose moment a routine prepared: the coach then waits to be asked. */
  const [silentDate, setSilentDate] = useState<string | null>(null);
  const { forRequest, forLoad, reloadKey } = useRequestSettings(settings);
  const resultRef = useRef(result);
  resultRef.current = result;
  const entryRef = useRef(entry);
  entryRef.current = entry;
  const passiveRequest = useLatestRequest();
  const explicitRequest = useLatestRequest();
  const explicitInFlightRef = useRef(false);

  const loadPassive = useCallback(async () => {
    const currentEntry = entryRef.current;
    if (!currentEntry || explicitInFlightRef.current) {
      return;
    }

    await passiveRequest.run(async (signal) => {
      const isCurrent = () => signal.isLatest() && !explicitInFlightRef.current;
      setLoading(true);
      const current = forLoad();
      try {
        await loadPassiveCoachPulse(
          { repository, coachService, settings: current(), settingsAtCall: current },
          {
            entry: currentEntry,
            stance,
            publish: setResult,
            isCurrent,
            onSilent: () => setSilentDate(currentEntry.date),
          },
        );
      } catch (error) {
        logDebug("error", "ai.coach", "Failed to load coach pulse", error);
      } finally {
        if (isCurrent()) {
          setLoading(false);
        }
      }
    });
  }, [coachService, forLoad, passiveRequest, reloadKey, repository, stance]);

  const refresh = useCallback(
    async (options: CoachPulseRefreshOptions) => {
      const currentEntry = entryRef.current;
      if (!currentEntry) {
        return;
      }

      await explicitRequest.run(async (signal) => {
        explicitInFlightRef.current = true;
        setLoading(true);
        const current = forRequest();
        const chosen = () => withAiProvider(current(), options.provider);
        // The card said a scheduled pulse was waiting: a retry elsewhere answers that one.
        const heldSlot = options.provider !== undefined && resultRef.current?.slotWaiting === true;
        try {
          const refreshed = await refreshCoachPulse(
            {
              repository,
              coachService,
              settings: chosen(),
              settingsAtCall: chosen,
            },
            {
              entry: currentEntry,
              stance,
              trigger: options.trigger,
              bypassCache: options.bypassCache,
              skipRescueTimeFetch: options.skipRescueTimeFetch,
              pulseStance: options.stance,
              slotHour: options.slotHour,
              heldSlot,
            },
          );
          if (signal.isLatest()) {
            setResult(refreshed);
          }
        } catch (error) {
          logDebug("error", "ai.coach", "Failed to refresh coach pulse", error);
        } finally {
          if (signal.isLatest()) {
            explicitInFlightRef.current = false;
            setLoading(false);
          }
        }
      });
    },
    [coachService, explicitRequest, forRequest, repository, stance],
  );

  useEffect(() => {
    if (!date || explicitInFlightRef.current) {
      return;
    }

    void loadPassive();
    // pulseRevision is a re-run trigger only.
  }, [date, loadPassive, pulseRevision]);

  const waiting = date !== undefined && silentDate === date;

  return { result, loading, waiting, refresh, setResult };
};
