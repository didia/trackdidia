import { useEffect, useState } from "react";
import { computeEngagement, type Engagement } from "../domain/assistant/engagement";
import { loadEngagementFacts } from "../lib/assistant/engagement-facts";
import { getTodayDate } from "../lib/date";
import { logDebug } from "../lib/debug";
import { useAppContext } from "./app-context";
import { subscribeAssistantChange } from "./assistant-change";
import { subscribeGtdExternalChange } from "./gtd-external-change";

/** An app left running in the tray sees days pass without any event. */
const RECHECK_MS = 60 * 60_000;

/**
 * How present you have been: undefined while being read, null with the routines off or unreadable.
 * `opening`: asked by a screen you are looking at, which can offer the restart.
 */
export const useEngagement = (opening = false): Engagement | null | undefined => {
  const { repository, settings, deviceProfile } = useAppContext();
  const enabled = settings.assistantLoopsEnabled && deviceProfile === "personal";
  const repriseDoneOn = settings.repriseDoneOn;
  const [engagement, setEngagement] = useState<Engagement | null | undefined>(undefined);

  useEffect(() => {
    if (!enabled) {
      setEngagement(null);
      return;
    }
    let cancelled = false;
    const load = () =>
      loadEngagementFacts(repository, getTodayDate())
        .then((facts) => {
          if (!cancelled) {
            setEngagement(computeEngagement(facts, { opening, repriseDoneOn }));
          }
        })
        .catch((error) => {
          logDebug("warn", "engagement", "Failed to read activity", error);
          if (!cancelled) setEngagement((current) => current ?? null);
        });
    void load();
    const stop = [subscribeAssistantChange(load), subscribeGtdExternalChange(load)];
    // A day that changes while the app stays open changes the answer.
    window.addEventListener("focus", load);
    const timer = window.setInterval(load, RECHECK_MS);
    return () => {
      window.clearInterval(timer);
      cancelled = true;
      for (const unsubscribe of stop) unsubscribe();
      window.removeEventListener("focus", load);
    };
  }, [repository, enabled, opening, repriseDoneOn]);

  return enabled ? engagement : null;
};
