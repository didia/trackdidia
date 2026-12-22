/** A day's work time by project: what is already confirmed plus what the engine proposes. */
import type { DayProposal, ProposedBlock, TimeEntry } from "./types";

export interface ProjectMinutes {
  /** Null gathers tasks without a project. */
  projectId: string | null;
  minutes: number;
}

export const dayTotalsByProject = (
  proposal: DayProposal,
  entries: readonly TimeEntry[],
): ProjectMinutes[] => {
  const minutes = new Map<string | null, number>();
  const add = (projectId: string | null, value: number) =>
    minutes.set(projectId, (minutes.get(projectId) ?? 0) + value);
  for (const entry of entries) {
    if (entry.date !== proposal.date || entry.kind !== "work") continue;
    add(entry.projectId, (Date.parse(entry.endAt) - Date.parse(entry.startAt)) / 60_000);
  }
  for (const block of proposal.blocks) add(block.projectId, block.minutes);
  return [...minutes]
    .map(([projectId, value]) => ({ projectId, minutes: value }))
    .sort((a, b) => b.minutes - a.minutes);
};

/** The blocks safe to confirm without looking: the engine is sure of them. */
export const safeBlocks = (proposal: DayProposal): ProposedBlock[] =>
  proposal.blocks.filter((block) => block.confidence === "high");
