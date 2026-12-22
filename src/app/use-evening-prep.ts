import { useEffect, useMemo, useState } from "react";
import { buildEveningPrep, type EveningPrep } from "../domain/assistant/evening-prep";
import { prioritiesFor } from "../domain/priorities";
import type { DailyEntry, PomodoroSessionDetails, Task, TaskEvent } from "../domain/types";
import { addDays } from "../lib/date";
import { logDebug } from "../lib/debug";
import { useAppContext } from "./app-context";
import { subscribeAssistantChange } from "./assistant-change";

interface DayWork {
  date: string;
  tasks: Task[];
  events: TaskEvent[];
  sessions: PomodoroSessionDetails[];
}

/** The evening preparation of one day, or null while it loads or when it is off. */
export const useEveningPrep = (entry: DailyEntry | null, enabled: boolean): EveningPrep | null => {
  const { repository, settings } = useAppContext();
  const [work, setWork] = useState<DayWork | null>(null);
  const date = entry?.date ?? null;

  useEffect(() => {
    if (!enabled || !date) return;
    let cancelled = false;
    const load = () =>
      Promise.all([
        repository.listTasks({ includeCompleted: true }),
        repository.listTaskEvents(),
        repository.listPomodoroSessions(date),
      ])
        .then(([tasks, events, sessions]) => {
          if (!cancelled) setWork({ date, tasks, events, sessions });
        })
        .catch((error) => logDebug("warn", "evening.prep", "Failed to prepare the evening", error));
    void load();
    const stop = subscribeAssistantChange(load);
    return () => {
      cancelled = true;
      stop();
    };
  }, [repository, date, enabled]);

  return useMemo(() => {
    if (!enabled || !entry || work?.date !== entry.date) return null;
    return buildEveningPrep({
      date: entry.date,
      entry,
      tasks: work.tasks,
      events: work.events,
      sessions: work.sessions,
      todayPriorities: prioritiesFor(settings, entry.date),
      tomorrowPriorities: prioritiesFor(settings, addDays(entry.date, 1)),
    });
  }, [enabled, entry, work, settings]);
};
