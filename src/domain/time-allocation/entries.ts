/** Validation shared by both repositories, so they accept and reject exactly the same writes. */
import {
  TIME_ALLOCATION_RULE_FIELDS,
  type TimeAllocationRule,
  type TimeAllocationRuleInput,
  type TimeEntry,
  type TimeEntryDraft,
  type TimeEntryEvidence,
} from "./types";

export class TimeEntryOverlapError extends Error {
  constructor() {
    super("time_entry_overlap");
    this.name = "TimeEntryOverlapError";
  }
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
export const EVIDENCE_ITEM_LIMIT = 8;
export const EVIDENCE_TEXT_LIMIT = 200;

const canonicalInstant = (value: string): string => {
  const time = new Date(value).getTime();
  if (Number.isNaN(time)) throw new Error("invalid_time_entry_instant");
  return new Date(time).toISOString();
};

const boundedList = (values: readonly string[] | undefined): string[] =>
  (values ?? []).slice(0, EVIDENCE_ITEM_LIMIT).map((item) => item.slice(0, EVIDENCE_TEXT_LIMIT));

export const normalizeEvidence = (evidence: TimeEntryEvidence | null): TimeEntryEvidence | null => {
  if (!evidence) return null;
  return {
    apps: boundedList(evidence.apps),
    domains: boundedList(evidence.domains),
    titles: boundedList(evidence.titles),
    channels: boundedList(evidence.channels),
    repos: boundedList(evidence.repos),
    files: boundedList(evidence.files),
    commits: boundedList(evidence.commits),
  };
};

export const normalizeTimeEntryDraft = (draft: TimeEntryDraft): TimeEntryDraft => {
  if (!DATE_PATTERN.test(draft.date)) throw new Error("invalid_time_entry_date");
  const startAt = canonicalInstant(draft.startAt);
  const endAt = canonicalInstant(draft.endAt);
  if (startAt >= endAt) throw new Error("invalid_time_entry_range");
  const ignored = draft.kind === "ignored";
  if (!ignored && !draft.projectId && !draft.taskId) {
    throw new Error("time_entry_target_required");
  }
  return {
    date: draft.date,
    startAt,
    endAt,
    projectId: ignored ? null : draft.projectId,
    taskId: ignored ? null : draft.taskId,
    kind: draft.kind,
    reason: draft.reason,
    reasonDetail: draft.reasonDetail.slice(0, EVIDENCE_TEXT_LIMIT),
    confidence: draft.confidence,
    signals: { ...draft.signals },
    evidence: normalizeEvidence(draft.evidence),
  };
};

export const entriesOverlap = (
  a: Pick<TimeEntry, "startAt" | "endAt">,
  b: Pick<TimeEntry, "startAt" | "endAt">,
): boolean => a.startAt < b.endAt && b.startAt < a.endAt;

/** Throws when two drafts overlap each other or a draft overlaps a stored entry. */
export const assertNoOverlap = (
  drafts: readonly TimeEntryDraft[],
  existing: readonly Pick<TimeEntry, "startAt" | "endAt">[],
): void => {
  const sorted = [...drafts].sort((a, b) => a.startAt.localeCompare(b.startAt));
  for (let index = 0; index < sorted.length; index += 1) {
    const draft = sorted[index];
    if (index > 0 && entriesOverlap(sorted[index - 1], draft)) {
      throw new TimeEntryOverlapError();
    }
    if (existing.some((entry) => entriesOverlap(entry, draft))) {
      throw new TimeEntryOverlapError();
    }
  }
};

export const normalizeRuleInput = (
  input: TimeAllocationRuleInput,
): Omit<TimeAllocationRule, "id" | "createdAt" | "updatedAt"> => {
  if (!(TIME_ALLOCATION_RULE_FIELDS as readonly string[]).includes(input.field)) {
    throw new Error("invalid_rule_field");
  }
  if (input.action !== "assign" && input.action !== "ignore") {
    throw new Error("invalid_rule_action");
  }
  const pattern = input.pattern.trim();
  if (!pattern) throw new Error("rule_pattern_required");
  const assign = input.action === "assign";
  const projectId = assign ? (input.projectId ?? null) : null;
  const taskId = assign ? (input.taskId ?? null) : null;
  if (assign && !projectId && !taskId) throw new Error("rule_target_required");
  return {
    field: input.field,
    pattern,
    action: input.action,
    projectId,
    taskId,
    enabled: input.enabled ?? true,
  };
};
