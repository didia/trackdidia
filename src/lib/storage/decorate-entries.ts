import { applyDailyPomodoroStats, applyDailyTaskStats, cloneEntry } from "../../domain/daily-entry";
import type { MergedHealthDay } from "../../domain/health";
import { applyHealthSuggestions } from "../../domain/health-suggestions";
import type { DailyEntry, PomodoroSession, Task, TaskEvent } from "../../domain/types";
import { buildDailyTaskStats } from "../gtd/engine";
import { computeDailyPomodoroStats } from "../pomodoro/engine";

export interface DailyEntryDecorationSource {
  tasks: Task[];
  events: TaskEvent[];
  sessions: PomodoroSession[];
  /** Merged health data by local date; absent or empty when there is none. */
  healthDays?: ReadonlyMap<string, MergedHealthDay>;
}

/**
 * Pure, side-effect-free decoration shared by both repositories. Applies suggested GTD and
 * Pomodoro metrics derived from an already-loaded snapshot, then health suggestions for what is
 * left, so a list read loads the snapshot once instead of per entry. Explicit metric values still
 * win through `resolveMetricValue`.
 */
export const decorateDailyEntries = (
  entries: DailyEntry[],
  source: DailyEntryDecorationSource,
): DailyEntry[] =>
  entries.map((entry) =>
    applyHealthSuggestions(
      applyDailyPomodoroStats(
        applyDailyTaskStats(
          cloneEntry(entry),
          buildDailyTaskStats(source.tasks, source.events, entry.date),
        ),
        computeDailyPomodoroStats(source.sessions, entry.date),
      ),
      source.healthDays?.get(entry.date),
    ),
  );
