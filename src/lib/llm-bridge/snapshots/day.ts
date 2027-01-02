/** One day as the screens show it. Pure: the domain calculations are reused, none is copied. */
import {
  computeDisciplineScore,
  computeTaskCompletionPercent,
  findUnansweredPrincipleKeys,
  gtdMetricKeys,
  resolveMetricValue,
} from "../../../domain/daily-entry";
import type { HealthSource } from "../../../domain/health";
import { metricDefinitions } from "../../../domain/definitions";
import type { DailyEntry, MetricKey, Task } from "../../../domain/types";
import { toLocalDateString } from "../../date";
import { isTaskScheduledForDate } from "../../gtd/shared";

export type MetricSource = "explicit" | "pomodoro" | "gtd" | HealthSource | "missing";

const metricSource = (entry: DailyEntry, key: MetricKey): MetricSource => {
  if (entry.metrics[key] != null) return "explicit";
  if ((entry.suggestedMetrics?.[key] ?? null) === null) return "missing";
  if ((gtdMetricKeys as readonly string[]).includes(key)) return "gtd";
  if (key === "pomodoris") return "pomodoro";
  return entry.healthSuggestions?.[key]?.source ?? "missing";
};

/** Nothing to do is not 0 % done. */
const completionPercent = (entry: DailyEntry): number | null => {
  const atStart = resolveMetricValue(entry, "tachesDebut") ?? 0;
  const added = resolveMetricValue(entry, "tachesAjoutes") ?? 0;
  return atStart + added > 0 ? Math.round(computeTaskCompletionPercent(entry) * 100) : null;
};

/**
 * Every metric with its value and where it comes from. A missing one is `null`, never 0, and a day
 * to come has only what was typed in: the counts derived from nothing yet are not values.
 */
export const buildDayMetrics = (entry: DailyEntry, today: string) => {
  const upcoming = entry.date > today;
  return {
    metrics: metricDefinitions.map(({ key, label, unit }) => {
      const derived = upcoming && entry.metrics[key] == null;
      return {
        key,
        label,
        unit,
        value: derived ? null : resolveMetricValue(entry, key),
        source: derived ? ("missing" as const) : metricSource(entry, key),
      };
    }),
    taskCompletionPercent: upcoming ? null : completionPercent(entry),
  };
};

export const buildDayPrinciples = (entry: DailyEntry) => {
  const unanswered = findUnansweredPrincipleKeys(entry);
  const answered = Object.entries(entry.principleChecks).filter(([, value]) => value !== null);
  return {
    checks: Object.fromEntries(answered),
    unanswered,
    disciplineScore: answered.length > 0 ? computeDisciplineScore(entry) : null,
  };
};

export const buildDayNotes = (entry: DailyEntry) => ({
  morningIntention: entry.morningIntention || null,
  nightReflection: entry.nightReflection || null,
  tomorrowFocus: entry.tomorrowFocus || null,
});

/** What is due on the date, late by then, and done on it. `tasks` are already the visible ones. */
export const buildDayTasks = (tasks: Task[], date: string) => {
  const active = tasks.filter((task) => task.status === "active");
  const scheduledDate = (task: Task) =>
    task.bucket === "scheduled" && task.scheduledFor ? toLocalDateString(task.scheduledFor) : null;
  return {
    due: active.filter((task) => task.deadline === date || isTaskScheduledForDate(task, date)),
    late: active.filter(
      (task) =>
        (task.deadline !== null && task.deadline < date) ||
        ((scheduledDate(task) ?? date) < date && task.deadline !== date),
    ),
    done: tasks.filter(
      (task) =>
        task.status === "completed" &&
        task.completedAt !== null &&
        toLocalDateString(task.completedAt) === date,
    ),
  };
};
