/** One day as the screens show it. Pure: the domain calculations are reused, none is copied. */
import {
  computeDisciplineScore,
  computeTaskCompletionPercent,
  findUnansweredPrincipleKeys,
  gtdMetricKeys,
  resolveMetricValue,
} from "../../../domain/daily-entry";
import { metricDefinitions } from "../../../domain/definitions";
import type { DailyEntry, MetricKey, Task } from "../../../domain/types";
import { toLocalDateString } from "../../date";
import { isTaskScheduledForDate } from "../../gtd/shared";

export type MetricSource = "explicit" | "pomodoro" | "gtd" | "oura" | "google_health" | "missing";

const metricSource = (entry: DailyEntry, key: MetricKey): MetricSource => {
  if (entry.metrics[key] !== null) return "explicit";
  if ((entry.suggestedMetrics?.[key] ?? null) === null) return "missing";
  if ((gtdMetricKeys as readonly string[]).includes(key)) return "gtd";
  if (key === "pomodoris") return "pomodoro";
  return entry.healthSuggestions?.[key]?.source ?? "missing";
};

/** Every metric with its value and where it comes from. A missing one is `null`, never 0. */
export const buildDayMetrics = (entry: DailyEntry) => ({
  metrics: metricDefinitions.map(({ key, label, unit }) => ({
    key,
    label,
    unit,
    value: resolveMetricValue(entry, key),
    source: metricSource(entry, key),
  })),
  taskCompletionPercent: computeTaskCompletionPercent(entry),
});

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
