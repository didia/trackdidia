import { useEffect, useState } from "react";
import { computeEngagement, type Engagement } from "../domain/assistant/engagement";
import { loadEngagementFacts } from "../lib/assistant/engagement-facts";
import { getTodayDate } from "../lib/date";
import { logDebug } from "../lib/debug";
import { useAppContext } from "./app-context";
import { subscribeAssistantChange } from "./assistant-change";
import { subscribeGtdExternalChange } from "./gtd-external-change";

/**
 * How present you have been, or null while unknown or with the routines off. `opening`: asked by a
 * screen you are looking at, which can offer the restart.
 */
export const useEngagement = (opening = false): Engagement | null => {
  const { repository, settings, deviceProfile } = useAppContext();
  const enabled = settings.assistantLoopsEnabled && deviceProfile === "personal";
  const repriseDoneOn = settings.repriseDoneOn;
  const [engagement, setEngagement] = useState<Engagement | null>(null);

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
        .catch((error) => logDebug("warn", "engagement", "Failed to read activity", error));
    void load();
    const stop = [subscribeAssistantChange(load), subscribeGtdExternalChange(load)];
    // A day that changes while the app stays open changes the answer.
    window.addEventListener("focus", load);
    return () => {
      cancelled = true;
      for (const unsubscribe of stop) unsubscribe();
      window.removeEventListener("focus", load);
    };
  }, [repository, enabled, opening, repriseDoneOn]);

  return engagement;
};
