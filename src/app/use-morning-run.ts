/**
 * Asks the scheduled job for the morning plan the first time the app is looked at on a day, rather
 * than at a fixed hour: a plan made while you sleep knows nothing of when you start.
 */
import { useEffect } from "react";
import { getTodayDate } from "../lib/date";
import { logDebug } from "../lib/debug";
import { readEveningLoop, runMorningPlanNow } from "../lib/evening-loop";
import type { AppRepository } from "../lib/storage/repository";

export const MORNING_RUN_KEY = "trackdidia.assistant.morning-run";
/** Looked at before this hour it is still last night; from the afternoon the day is under way. */
const FROM_HOUR = 4;
const UNTIL_HOUR = 14;

const askOnce = async (repository: AppRepository): Promise<void> => {
  const today = getTodayDate();
  const hour = new Date().getHours();
  if (hour < FROM_HOUR || hour >= UNTIL_HOUR) return;
  if (document.visibilityState !== "visible") return;
  if (localStorage.getItem(MORNING_RUN_KEY) === today) return;
  const job = await readEveningLoop();
  // An older script would take the ask for an evening one.
  if (!job.installed || job.stale) return;
  const runs = await repository.listAssistantRuns();
  if (runs.some((run) => run.kind === "morning" && run.scopeKey === today)) return;
  // Marked before the ask, and read again: two signals at once must not start two runs.
  if (localStorage.getItem(MORNING_RUN_KEY) === today) return;
  localStorage.setItem(MORNING_RUN_KEY, today);
  await runMorningPlanNow();
};

export const useMorningRun = ({
  repository,
  allowed,
}: {
  repository: AppRepository | null;
  allowed: boolean;
}): void => {
  useEffect(() => {
    if (!repository || !allowed) return;
    const ask = () => {
      void askOnce(repository).catch((error) =>
        logDebug("warn", "app.morning-run", "Failed to ask for the morning plan", error),
      );
    };
    ask();
    window.addEventListener("focus", ask);
    document.addEventListener("visibilitychange", ask);
    return () => {
      window.removeEventListener("focus", ask);
      document.removeEventListener("visibilitychange", ask);
    };
  }, [repository, allowed]);
};
