/**
 * Evaluation bench: replays the engine on a day the user already confirmed, without letting it see
 * that day's entries, and measures slot by slot how often it picks the same project.
 */
import { addDays } from "../../lib/date";
import { buildDayProposal } from "./engine";
import { SLOT_MS } from "./slots";
import { groupKey, IGNORE_GROUP } from "./targets";
import type { AllocationDayInput } from "./types";

export const EVALUATION_TARGET = 0.8;

export interface DayEvaluation {
  date: string;
  agreeingSlots: number;
  totalSlots: number;
}

export const evaluateDay = (input: AllocationDayInput): DayEvaluation => {
  const proposal = buildDayProposal({
    ...input,
    // Best-effort mode: the question is what the engine would propose, not what it dares assign.
    today: addDays(input.date, input.recentDays + 1),
    entries: [],
    history: input.history.filter((entry) => entry.date !== input.date),
  });
  const predicted = new Map<string, string>();
  for (const block of proposal.blocks) {
    for (const start of block.slotStarts) predicted.set(start, groupKey(block));
  }
  for (const run of proposal.ignored) {
    for (const start of run.slotStarts) predicted.set(start, IGNORE_GROUP);
  }

  let agreeingSlots = 0;
  let totalSlots = 0;
  for (const entry of input.entries) {
    if (entry.date !== input.date) continue;
    const expected = entry.kind === "ignored" ? IGNORE_GROUP : groupKey(entry);
    for (let at = Date.parse(entry.startAt); at < Date.parse(entry.endAt); at += SLOT_MS) {
      totalSlots += 1;
      if (predicted.get(new Date(at).toISOString()) === expected) agreeingSlots += 1;
    }
  }
  return { date: input.date, agreeingSlots, totalSlots };
};

/** Agreement over all days, weighted by slots; null when nothing could be compared. */
export const agreementRate = (days: readonly DayEvaluation[]): number | null => {
  const total = days.reduce((sum, day) => sum + day.totalSlots, 0);
  if (total === 0) return null;
  return days.reduce((sum, day) => sum + day.agreeingSlots, 0) / total;
};
