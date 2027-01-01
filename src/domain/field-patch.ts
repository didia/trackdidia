/**
 * Field-level saves of the day and the reviews. A screen keeps the version it last sent and writes
 * only the fields it changed since, so a write made by someone else (the assistant, another window,
 * sync) in another field survives. In the same field, the last writer wins: what you typed.
 */
import { isPrincipleAnswered, updatePrinciple, updatePrincipleDetail } from "./daily-entry";
import type {
  DailyEntry,
  MonthlyReview,
  MonthlyReviewSectionKey,
  PrincipleAnswer,
  PrincipleDetail,
  PrincipleKey,
  WeeklyReview,
  WeeklyRitualSectionKey,
} from "./types";

export type DailyEntryPatch = Partial<
  Pick<DailyEntry, "status" | "morningIntention" | "nightReflection" | "tomorrowFocus">
> & {
  /** A carried-forward intention nobody typed: written only while the stored one is empty. */
  morningIntentionIfEmpty?: string;
  metrics?: Partial<DailyEntry["metrics"]>;
  /** The decision on each principle changed here: yes, no, cleared or not applicable. */
  principleChecks?: Partial<Record<PrincipleKey, PrincipleAnswer>>;
  /** Answers nobody tapped (implied or inferred): written only where nothing is decided yet. */
  principleChecksIfUnanswered?: Partial<Record<PrincipleKey, boolean>>;
  /** The notes beside a decision, field by field; they never change the decision. */
  principleDetails?: Partial<Record<PrincipleKey, PrincipleNotes>>;
};

export type PrincipleNotes = Omit<PrincipleDetail, "notApplicable">;

export type WeeklyReviewPatch = Partial<Pick<WeeklyReview, "status">> & {
  notes?: Partial<WeeklyReview["notes"]>;
  ritualChecklist?: Partial<Record<WeeklyRitualSectionKey, boolean>>;
};

export type MonthlyReviewPatch = Partial<Pick<MonthlyReview, "status">> & {
  notes?: Partial<MonthlyReview["notes"]>;
  ritualChecklist?: Partial<Record<MonthlyReviewSectionKey, boolean>>;
};

const same = (left: unknown, right: unknown): boolean =>
  left === right || JSON.stringify(left) === JSON.stringify(right);

/** The keys of `next` whose value differs from `base`; a key absent from `next` becomes `null`. */
const changedKeys = <T extends object>(base: T, next: T): Partial<T> | undefined => {
  const patch: Record<string, unknown> = {};
  const keys = new Set([...Object.keys(base), ...Object.keys(next)]);
  for (const key of keys) {
    const before = (base as Record<string, unknown>)[key];
    const after = (next as Record<string, unknown>)[key];
    if (!same(before, after)) patch[key] = after ?? null;
  }
  return Object.keys(patch).length > 0 ? (patch as Partial<T>) : undefined;
};

/** The patch without its absent fields, which leave what is stored alone. */
export const definedFields = <T extends object>(patch: T): T =>
  Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)) as T;

const decisionOf = (entry: DailyEntry, key: PrincipleKey): PrincipleAnswer =>
  entry.principleDetails?.[key]?.notApplicable
    ? "not_applicable"
    : (entry.principleChecks[key] ?? null);

const NOTE_FIELDS = ["reason", "friction", "resume"] as const;

/** The notes of one principle changed here. Those a new decision drops need no clearing. */
const changedNotes = (
  before: PrincipleDetail,
  after: PrincipleDetail,
  decided: boolean,
): PrincipleNotes | null => {
  const notes: Record<string, unknown> = {};
  for (const field of NOTE_FIELDS) {
    if (same(before[field], after[field])) continue;
    if (after[field] !== undefined) notes[field] = after[field];
    else if (!decided) notes[field] = field === "friction" ? [] : "";
  }
  return Object.keys(notes).length > 0 ? (notes as PrincipleNotes) : null;
};

const diffPrinciples = (
  base: DailyEntry,
  next: DailyEntry,
): Pick<
  DailyEntryPatch,
  "principleChecks" | "principleChecksIfUnanswered" | "principleDetails"
> => {
  const checks: Record<string, PrincipleAnswer> = {};
  const unasked: Record<string, boolean> = {};
  const details: Record<string, PrincipleNotes> = {};
  const keys = new Set([
    ...Object.keys(base.principleChecks),
    ...Object.keys(next.principleChecks),
    ...Object.keys(base.principleDetails ?? {}),
    ...Object.keys(next.principleDetails ?? {}),
  ]) as Set<PrincipleKey>;
  for (const key of keys) {
    const decision = decisionOf(next, key);
    const decided = decision !== decisionOf(base, key);
    if (decided) {
      if (next.impliedAnswers?.includes(key) && typeof decision === "boolean") {
        unasked[key] = decision;
      } else {
        checks[key] = decision;
      }
    }
    const notes = changedNotes(
      base.principleDetails?.[key] ?? {},
      next.principleDetails?.[key] ?? {},
      decided,
    );
    if (notes) details[key] = notes;
  }
  const filled = <T extends object>(patch: T): T | undefined =>
    Object.keys(patch).length > 0 ? patch : undefined;
  return {
    principleChecks: filled(checks),
    principleChecksIfUnanswered: filled(unasked),
    principleDetails: filled(details),
  };
};

export const diffDailyEntry = (base: DailyEntry, next: DailyEntry): DailyEntryPatch =>
  definedFields<DailyEntryPatch>({
    status: base.status === next.status ? undefined : next.status,
    morningIntention:
      base.morningIntention === next.morningIntention ? undefined : next.morningIntention,
    nightReflection:
      base.nightReflection === next.nightReflection ? undefined : next.nightReflection,
    tomorrowFocus: base.tomorrowFocus === next.tomorrowFocus ? undefined : next.tomorrowFocus,
    metrics: changedKeys(base.metrics, next.metrics),
    ...diffPrinciples(base, next),
  });

export const diffWeeklyReview = (base: WeeklyReview, next: WeeklyReview): WeeklyReviewPatch =>
  definedFields<WeeklyReviewPatch>({
    status: base.status === next.status ? undefined : next.status,
    notes: changedKeys(base.notes, next.notes),
    ritualChecklist: changedKeys(base.ritualChecklist, next.ritualChecklist),
  });

export const diffMonthlyReview = (base: MonthlyReview, next: MonthlyReview): MonthlyReviewPatch =>
  definedFields<MonthlyReviewPatch>({
    status: base.status === next.status ? undefined : next.status,
    notes: changedKeys(base.notes, next.notes),
    ritualChecklist: changedKeys(base.ritualChecklist, next.ritualChecklist),
  });

export const isEmptyPatch = (patch: object): boolean => Object.keys(patch).length === 0;

/** Decisions first, then the notes beside them. */
const patchPrinciples = (entry: DailyEntry, patch: DailyEntryPatch): DailyEntry => {
  let next = entry;
  for (const [key, answer] of Object.entries(patch.principleChecks ?? {})) {
    next = updatePrinciple(next, key as PrincipleKey, answer as PrincipleAnswer);
  }
  for (const [key, answer] of Object.entries(patch.principleChecksIfUnanswered ?? {})) {
    if (!isPrincipleAnswered(next, key as PrincipleKey)) {
      next = updatePrinciple(next, key as PrincipleKey, answer as boolean);
    }
  }
  for (const [key, notes] of Object.entries(patch.principleDetails ?? {})) {
    next = updatePrincipleDetail(next, key as PrincipleKey, notes as PrincipleNotes);
  }
  return next;
};

export const applyDailyEntryPatch = (entry: DailyEntry, patch: DailyEntryPatch): DailyEntry => {
  const {
    morningIntentionIfEmpty,
    principleChecks,
    principleChecksIfUnanswered,
    principleDetails,
    metrics,
    ...fields
  } = patch;
  return {
    ...patchPrinciples(entry, patch),
    ...(morningIntentionIfEmpty !== undefined && !entry.morningIntention.trim()
      ? { morningIntention: morningIntentionIfEmpty }
      : {}),
    ...fields,
    metrics: { ...entry.metrics, ...metrics } as DailyEntry["metrics"],
    updatedAt: new Date().toISOString(),
  };
};

export const applyWeeklyReviewPatch = (
  review: WeeklyReview,
  patch: WeeklyReviewPatch,
): WeeklyReview => ({
  ...review,
  ...patch,
  notes: { ...review.notes, ...patch.notes },
  ritualChecklist: { ...review.ritualChecklist, ...patch.ritualChecklist },
  updatedAt: new Date().toISOString(),
});

export const applyMonthlyReviewPatch = (
  review: MonthlyReview,
  patch: MonthlyReviewPatch,
): MonthlyReview => ({
  ...review,
  ...patch,
  notes: { ...review.notes, ...patch.notes },
  ritualChecklist: { ...review.ritualChecklist, ...patch.ritualChecklist },
  updatedAt: new Date().toISOString(),
});
