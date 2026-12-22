import type { AppSettings } from "./types";

/**
 * The tasks picked for one day. Picks for a day to come are kept apart, so that planning tomorrow
 * leaves today's alone. Today's own slot wins.
 */
export const prioritiesFor = (
  settings: Pick<AppSettings, "todayPriorities" | "upcomingPriorities">,
  date: string,
): string[] => {
  if (settings.todayPriorities.date === date) return settings.todayPriorities.taskIds;
  return settings.upcomingPriorities.date === date ? settings.upcomingPriorities.taskIds : [];
};

/** Whether a task is picked for `today` or a day to come. */
export const isPickedFrom = (
  settings: Pick<AppSettings, "todayPriorities" | "upcomingPriorities">,
  taskId: string,
  today: string,
): boolean =>
  [settings.todayPriorities, settings.upcomingPriorities].some(
    (slot) => slot.date >= today && slot.taskIds.includes(taskId),
  );
