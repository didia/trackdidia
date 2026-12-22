import { useEffect, useMemo, useState } from "react";
import { buildEveningPrep, type EveningPrep } from "../domain/assistant/evening-prep";
import { type PrincipleEvidence, principleEvidence } from "../domain/assistant/principle-evidence";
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

/** The evening preparation of one day, or null while it loads or when it is off. */
export const useEveningPrep = (
  entry: DailyEntry | null,
  enabled: boolean,
): EveningPreparation | null => {
  const { repository, settings } = useAppContext();
  const [work, setWork] = useState<DayWork | null>(null);
  const date = entry?.date ?? null;
  const [healthChanges, setHealthChanges] = useState(0);
  useOnHealthRevision(() => setHealthChanges((count) => count + 1));

  useEffect(() => {
    if (!enabled || !date) return;
    let cancelled = false;
    const load = () =>
      Promise.all([
        repository.listTasks({ includeCompleted: true }),
        repository.listTaskEvents(),
        repository.listPomodoroSessions(date),
        repository.listHealthDailyRecords({ from: date, to: date }),
        repository.getHealthMergePreferences(),
      ])
        .then(([tasks, events, sessions, records, preferences]) => {
          if (cancelled) return;
          const timing = latestHealthValues(records, date, date, preferences).find(
            (value) => value.metric === "sleepTiming",
          )?.latest?.value as { end: string } | undefined;
          setWork({ date, tasks, events, sessions, sleepEnd: timing?.end ?? null });
        })
        .catch((error) => logDebug("warn", "evening.prep", "Failed to prepare the evening", error));
    void load();
    const stop = subscribeAssistantChange(load);
    return () => {
      cancelled = true;
      stop();
    };
  }, [repository, date, enabled, healthChanges]);

  return useMemo(() => {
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
      }),
    };
  }, [enabled, entry, work, settings]);
};
