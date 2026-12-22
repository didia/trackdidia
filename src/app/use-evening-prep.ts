import { useCallback, useEffect, useMemo, useState } from "react";
import { buildEveningPrep, type EveningPrep } from "../domain/assistant/evening-prep";
import { prioritiesFor } from "../domain/priorities";
import type { DailyEntry, PomodoroSessionDetails, Task, TaskEvent } from "../domain/types";
import { addDays } from "../lib/date";
import { logDebug } from "../lib/debug";
import { useAppContext } from "./app-context";
import { subscribeAssistantChange } from "./assistant-change";
import { subscribeGtdExternalChange } from "./gtd-external-change";

interface DayWork {
  date: string;
  tasks: Task[];
  events: TaskEvent[];
  sessions: PomodoroSessionDetails[];
}

/**
 * The evening preparation of one day, or null while it loads or when it is off. `reload` is for
 * task changes made on the page itself, which announce nothing.
 */
export const useEveningPrep = (
  entry: DailyEntry | null,
  enabled: boolean,
): { prep: EveningPrep | null; reload: () => void } => {
  const { repository, settings } = useAppContext();
  const [work, setWork] = useState<DayWork | null>(null);
  const date = entry?.date ?? null;
  const [changes, setChanges] = useState(0);
  const reload = useCallback(() => setChanges((count) => count + 1), []);

  useEffect(() => {
    if (!enabled || !date) return;
    let cancelled = false;
    // Only the latest read counts: a slower, older one must not put a finished task back.
    let latest = 0;
    const load = () => {
      const read = ++latest;
      return Promise.all([
        repository.listTasks({ includeCompleted: true }),
        repository.listTaskEvents(),
        repository.listPomodoroSessions(date),
      ])
        .then(([tasks, events, sessions]) => {
          if (!cancelled && read === latest) setWork({ date, tasks, events, sessions });
        })
        .catch((error) => logDebug("warn", "evening.prep", "Failed to prepare the evening", error));
    };
    void load();
    const stop = [subscribeAssistantChange(load), subscribeGtdExternalChange(load)];
    return () => {
      cancelled = true;
      for (const unsubscribe of stop) unsubscribe();
    };
  }, [repository, date, enabled, changes]);

  const prep = useMemo(() => {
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
  return { prep, reload };
};
