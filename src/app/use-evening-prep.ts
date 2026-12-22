import { useCallback, useEffect, useMemo, useState } from "react";
import { buildEveningPrep, type EveningPrep } from "../domain/assistant/evening-prep";
import { type PrincipleEvidence, principleEvidence } from "../domain/assistant/principle-evidence";
import { builtInNamedPrinciples } from "../domain/definitions";
import { latestHealthValues } from "../domain/health-latest";
import { prioritiesFor } from "../domain/priorities";
import type {
  DailyEntry,
  PomodoroSessionDetails,
  PrincipleKey,
  Task,
  TaskEvent,
} from "../domain/types";
import { addDays } from "../lib/date";
import { logDebug } from "../lib/debug";
import { useAppContext } from "./app-context";
import { subscribeAssistantChange } from "./assistant-change";
import { subscribeGtdExternalChange } from "./gtd-external-change";
import { useOnHealthRevision } from "./use-on-health-revision";

interface DayWork {
  date: string;
  tasks: Task[];
  events: TaskEvent[];
  sessions: PomodoroSessionDetails[];
  sleepEnd: string | null;
}

export type EveningPreparation = EveningPrep & {
  /** Suggested answers to unanswered principles; nothing is stored until the user taps. */
  evidence: Partial<Record<PrincipleKey, PrincipleEvidence>>;
};

/**
 * The evening preparation of one day, or null while it loads or when it is off. `reload` is for
 * task changes made on the page itself, which announce nothing.
 */
export const useEveningPrep = (
  entry: DailyEntry | null,
  enabled: boolean,
): { prep: EveningPreparation | null; reload: () => void } => {
  const { repository, settings } = useAppContext();
  const [work, setWork] = useState<DayWork | null>(null);
  const date = entry?.date ?? null;
  const [healthChanges, setHealthChanges] = useState(0);
  useOnHealthRevision(() => setHealthChanges((count) => count + 1));
  const [changes, setChanges] = useState(0);
  const reload = useCallback(() => setChanges((count) => count + 1), []);

  useEffect(() => {
    if (!enabled || !date) return;
    let cancelled = false;
    // Only the latest read counts: a slower, older one must not put a finished task back.
    let latest = 0;
    const readSleepEnd = async (day: string): Promise<string | null> => {
      const [records, preferences] = await Promise.all([
        repository.listHealthDailyRecords({ from: day, to: day }),
        repository.getHealthMergePreferences(),
      ]);
      const timing = latestHealthValues(records, day, day, preferences).find(
        (value) => value.metric === "sleepTiming",
      )?.latest?.value as { end: string } | undefined;
      return timing?.end ?? null;
    };
    const load = () => {
      const read = ++latest;
      return Promise.all([
        repository.listTasks({ includeCompleted: true }),
        repository.listTaskEvents(),
        repository.listPomodoroSessions(date),
        // Health only feeds a suggestion: a failed read must not take the rest with it.
        readSleepEnd(date).catch((error) => {
          logDebug("warn", "evening.prep", "Failed to read sleep", error);
          return null;
        }),
      ])
        .then(([tasks, events, sessions, sleepEnd]) => {
          if (cancelled || read !== latest) return;
          setWork({ date, tasks, events, sessions, sleepEnd });
        })
        .catch((error) => logDebug("warn", "evening.prep", "Failed to prepare the evening", error));
    };
    void load();
    const stop = [subscribeAssistantChange(load), subscribeGtdExternalChange(load)];
    return () => {
      cancelled = true;
      for (const unsubscribe of stop) unsubscribe();
    };
  }, [repository, date, enabled, changes, healthChanges]);

  const prep = useMemo(() => {
    if (!enabled || !entry || work?.date !== entry.date) return null;
    const priorities = prioritiesFor(settings, entry.date);
    const prep = buildEveningPrep({
      date: entry.date,
      entry,
      tasks: work.tasks,
      events: work.events,
      sessions: work.sessions,
      todayPriorities: priorities,
      tomorrowPriorities: prioritiesFor(settings, addDays(entry.date, 1)),
    });
    return {
      ...prep,
      evidence: principleEvidence({
        entry,
        priorityTasks: work.tasks.filter((task) => priorities.includes(task.id)),
        sleepEnd: work.sleepEnd,
        wakeTimeTarget: settings.wakeTimeTarget,
        keys: builtInNamedPrinciples(entry.date),
      }),
    };
  }, [enabled, entry, work, settings]);
  return { prep, reload };
};
