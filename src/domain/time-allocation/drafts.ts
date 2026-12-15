/** What "Confirmer" writes: the proposed blocks and the runs the user asked to ignore. */
import type { DayProposal, TimeEntryDraft } from "./types";

export const buildEntryDrafts = (
  proposal: DayProposal,
  options: { keepEvidence: boolean },
): TimeEntryDraft[] => {
  const work: TimeEntryDraft[] = proposal.blocks.map((block) => ({
    date: proposal.date,
    startAt: block.startAt,
    endAt: block.endAt,
    projectId: block.projectId,
    taskId: block.taskId,
    kind: "work",
    reason: block.reason,
    reasonDetail: block.reasonDetail,
    confidence: block.confidence,
    signals: block.signals,
    evidence: options.keepEvidence ? block.evidence : null,
  }));
  const ignored: TimeEntryDraft[] = proposal.ignored
    .filter((run) => run.explicit)
    .map((run) => ({
      date: proposal.date,
      startAt: run.startAt,
      endAt: run.endAt,
      projectId: null,
      taskId: null,
      kind: "ignored",
      reason: run.reason === "rule" ? "rule" : "manual",
      reasonDetail: run.storedDetail ?? run.detail,
      confidence: "high",
      signals: run.signals,
      evidence: options.keepEvidence ? run.evidence : null,
    }));
  return [...work, ...ignored].sort((a, b) => a.startAt.localeCompare(b.startAt));
};
