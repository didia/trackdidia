import type { Task } from "../../domain/types";

const fold = (value: string) =>
  value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

/**
 * The focus picker: what is due today first, then the rest, both narrowed by the search.
 * Accents are ignored. The selected task stays listed so the control never shows another one.
 */
export const groupFocusTasks = (
  tasks: Task[],
  query: string,
  today: string,
  selectedId: string,
): { today: Task[]; other: Task[] } => {
  const needle = fold(query.trim());
  const matches = tasks.filter(
    (task) => task.id === selectedId || fold(task.title).includes(needle),
  );
  const isToday = (task: Task) =>
    [task.scheduledFor, task.deadline].some((date) => date !== null && date.slice(0, 10) <= today);
  return { today: matches.filter(isToday), other: matches.filter((task) => !isToday(task)) };
};
