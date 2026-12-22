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
/** A run that could not start (the app not reached yet, no network) is asked again, once. */
const MAX_TRIES = 2;
const RETRY_AFTER_MS = 15 * 60_000;

/** What was asked today, or nothing. */
const asked = (today: string): { count: number; at: number } => {
  try {
    const stored = JSON.parse(localStorage.getItem(MORNING_RUN_KEY) ?? "null");
    if (stored?.date === today) return stored;
  } catch {
    // An unreadable mark counts as none.
  }
  return { count: 0, at: 0 };
};

const mayAsk = (today: string): boolean => {
  const { count, at } = asked(today);
  return count < MAX_TRIES && Date.now() - at >= RETRY_AFTER_MS;
};

const askOnce = async (repository: AppRepository): Promise<void> => {
  const today = getTodayDate();
  const hour = new Date().getHours();
  if (hour < FROM_HOUR || hour >= UNTIL_HOUR) return;
  if (document.visibilityState !== "visible") return;
  if (!mayAsk(today)) return;
  const settings = await repository.getSettings();
  // Nothing can be planned on a day off, and a plan you already agreed on stays.
  if (!settings.workHours.days.includes(new Date().getDay())) return;
  if ([settings.dayPlanProposal, settings.upcomingDayPlan].some((plan) => plan.date === today)) {
    return;
  }
  const job = await readEveningLoop();
  // An older script would take the ask for an evening one.
  if (!job.installed || job.stale) return;
  const runs = await repository.listAssistantRuns();
  const done = runs.some(
    (run) =>
      run.kind === "morning" &&
      run.scopeKey === today &&
      (run.status === "completed" || run.status === "running"),
  );
  if (done) return;
  // Marked before the ask, and read again: two signals at once must not start two runs.
  if (!mayAsk(today)) return;
  localStorage.setItem(
    MORNING_RUN_KEY,
    JSON.stringify({ date: today, count: asked(today).count + 1, at: Date.now() }),
  );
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
