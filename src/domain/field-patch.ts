/**
 * Field-level saves of the day and the reviews. A screen keeps the version it last sent and writes
 * only the fields it changed since, so a write made by someone else (the assistant, another window,
 * sync) in another field survives. In the same field, the last writer wins: what you typed.
 */
import type {
  DailyEntry,
  MonthlyReview,
  MonthlyReviewSectionKey,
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
  principleChecks?: Partial<DailyEntry["principleChecks"]>;
  principleDetails?: DailyEntry["principleDetails"];
};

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

export const diffDailyEntry = (base: DailyEntry, next: DailyEntry): DailyEntryPatch =>
  definedFields<DailyEntryPatch>({
    status: base.status === next.status ? undefined : next.status,
    morningIntention:
      base.morningIntention === next.morningIntention ? undefined : next.morningIntention,
    nightReflection:
      base.nightReflection === next.nightReflection ? undefined : next.nightReflection,
    tomorrowFocus: base.tomorrowFocus === next.tomorrowFocus ? undefined : next.tomorrowFocus,
    metrics: changedKeys(base.metrics, next.metrics),
    principleChecks: changedKeys(base.principleChecks, next.principleChecks),
    principleDetails: changedKeys(base.principleDetails ?? {}, next.principleDetails ?? {}),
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

/**
 * A principle's answer and its "not applicable" flag are one decision: whichever the patch writes
 * clears the other, even when the writer had not seen it.
 */
const oneDecision = (
  patch: DailyEntryPatch,
  checks: DailyEntry["principleChecks"],
  details: DailyEntry["principleDetails"],
): Pick<DailyEntry, "principleChecks" | "principleDetails"> => {
  const principleChecks = { ...checks };
  const principleDetails = { ...details };
  for (const [key, detail] of Object.entries(patch.principleDetails ?? {})) {
    if (detail?.notApplicable) principleChecks[key as PrincipleKey] = null;
  }
  for (const [key, answer] of Object.entries(patch.principleChecks ?? {})) {
    const principle = key as PrincipleKey;
    if (answer != null && principleDetails[principle]?.notApplicable) {
      principleDetails[principle] = null;
    }
  }
  return {
    principleChecks,
    ...(details || patch.principleDetails ? { principleDetails } : {}),
  };
};

export const applyDailyEntryPatch = (entry: DailyEntry, patch: DailyEntryPatch): DailyEntry => {
  const { morningIntentionIfEmpty, ...fields } = patch;
  return {
    ...entry,
    ...(morningIntentionIfEmpty !== undefined && !entry.morningIntention.trim()
      ? { morningIntention: morningIntentionIfEmpty }
      : {}),
    ...fields,
    metrics: { ...entry.metrics, ...patch.metrics } as DailyEntry["metrics"],
    ...oneDecision(
      patch,
      { ...entry.principleChecks, ...patch.principleChecks } as DailyEntry["principleChecks"],
      patch.principleDetails
        ? { ...entry.principleDetails, ...patch.principleDetails }
        : entry.principleDetails,
    ),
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
