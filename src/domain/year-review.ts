import { computeAnsweredDisciplineScore, resolveMetricValue } from "./daily-entry";
import type { DailyEntry, Task } from "./types";
import { toLocalDateString } from "../lib/date";

export interface YearSummary {
  daysTracked: number;
  daysClosed: number;
  pomodoris: number;
  runningMinutes: number;
  tasksCompleted: number;
  /** Share of answered principles that were kept, or null when nothing was answered. */
  discipline: number | null;
}

/** In January the year just ended is the one to review. */
export const defaultReviewYear = (today: string): number => {
  const year = Number(today.slice(0, 4));
  return today.slice(5, 7) === "01" ? year - 1 : year;
};

export const buildYearSummary = (
  year: number,
  entries: readonly DailyEntry[],
  completed: readonly Task[],
): YearSummary => {
  const inYear = entries.filter((entry) => entry.date.startsWith(`${year}-`));
  const sum = (key: "pomodoris" | "course") =>
    inYear.reduce((total, entry) => total + (resolveMetricValue(entry, key) ?? 0), 0);
  const scores = inYear.flatMap((entry) => {
    const score = computeAnsweredDisciplineScore(entry);
    return score === null ? [] : [score];
  });
  return {
    daysTracked: inYear.length,
    daysClosed: inYear.filter((entry) => entry.status === "closed").length,
    pomodoris: sum("pomodoris"),
    runningMinutes: sum("course"),
    tasksCompleted: completed.filter(
      (task) =>
        task.completedAt !== null && toLocalDateString(task.completedAt).startsWith(`${year}-`),
    ).length,
    discipline:
      scores.length === 0
        ? null
        : scores.reduce((total, score) => total + score, 0) / scores.length,
  };
};
