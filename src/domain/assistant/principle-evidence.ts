/**
 * A suggested answer, with its reason, where the app can know one. Nothing here is stored: a
 * principle stays unanswered, and out of the discipline score, until the user taps. Principles
 * about faith, family or a relationship are absent by design and must stay so.
 */
import { isPrincipleAnswered } from "../daily-entry";
import type { DailyEntry, PrincipleKey, Task } from "../types";

export type PrincipleEvidence =
  | { answer: true; reason: "reflectionWritten" }
  | { answer: boolean; reason: "prioritiesDone"; done: number; total: number }
  | { answer: boolean; reason: "wokeAt"; time: string; target: string };

export interface PrincipleEvidenceInput {
  entry: DailyEntry;
  /** The tasks picked as the day's priorities, whatever their state. */
  priorityTasks: readonly Task[];
  /** ISO end of the main sleep period of the day, when a health source reports one. */
  sleepEnd: string | null;
  /** Local `HH:mm`, or empty when no wake time is set. */
  wakeTimeTarget: string;
  /** The principles that still carry their built-in name; the others get no suggestion. */
  keys: readonly PrincipleKey[];
}

const localTime = (iso: string): string | null => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const two = (value: number) => String(value).padStart(2, "0");
  return `${two(date.getHours())}:${two(date.getMinutes())}`;
};

export const principleEvidence = ({
  entry,
  priorityTasks,
  sleepEnd,
  wakeTimeTarget,
  keys,
}: PrincipleEvidenceInput): Partial<Record<PrincipleKey, PrincipleEvidence>> => {
  const evidence: Partial<Record<PrincipleKey, PrincipleEvidence>> = {};
  const suggest = (key: PrincipleKey, value: PrincipleEvidence) => {
    if (keys.includes(key) && !isPrincipleAnswered(entry, key)) evidence[key] = value;
  };

  if (entry.nightReflection.trim()) {
    const written: PrincipleEvidence = { answer: true, reason: "reflectionWritten" };
    suggest("retroJournalier", written);
    suggest("ecriture", written);
  }

  const counted = priorityTasks.filter((task) => task.status !== "cancelled");
  if (counted.length > 0) {
    const done = counted.filter((task) => task.status === "completed").length;
    suggest("objectifsAtteints", {
      answer: done === counted.length,
      reason: "prioritiesDone",
      done,
      total: counted.length,
    });
  }

  const woke = wakeTimeTarget && sleepEnd ? localTime(sleepEnd) : null;
  if (woke) {
    suggest("respectReveil", {
      answer: woke <= wakeTimeTarget,
      reason: "wokeAt",
      time: woke,
      target: wakeTimeTarget,
    });
  }

  return evidence;
};
