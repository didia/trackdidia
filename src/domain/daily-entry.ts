import { t } from "../i18n";
import { atLocalNoon } from "../lib/date";
import { addDays, getWeekStartSunday } from "../lib/date";
import { metricsFor, principlesFor } from "./definitions";
import type {
  DailyEntry,
  DailyMetrics,
  DailyPomodoroStats,
  DailyStatus,
  DailyTaskStats,
  MetricKey,
  PrincipleAnswer,
  PrincipleChecks,
  PrincipleDetail,
  PrincipleDetails,
  PrincipleKey,
} from "./types";

export const gtdMetricKeys = [
  "tachesDebut",
  "tachesFin",
  "tachesAjoutes",
  "tachesRealises",
] as const;
export const autoSuggestedMetricKeys = [...gtdMetricKeys, "pomodoris"] as const;

const emptyMetrics = (): DailyMetrics => ({
  course: null,
  marche: null,
  depenseCalorique: null,
  pushups: null,
  qualiteSommeil: null,
  tempsEcranTelephone: null,
  pomodoris: null,
  tachesDebut: null,
  tachesFin: null,
  tachesAjoutes: null,
  tachesRealises: null,
});

const emptyPrinciples = (): PrincipleChecks => ({
  priereDuMatin: null,
  oxytocineDuMatin: null,
  avoirLuMesPrincipes: null,
  ecriture: null,
  apprentissage: null,
  managedSolitude: null,
  respectDeVieCommeJesus: null,
  retroJournalier: null,
  tempsDeQualiteAvecEnfants: null,
  priereDuSoir: null,
  attentionAMonEpouse: null,
  respectTrc: null,
  respectReveil: null,
  objectifsAtteints: null,
});

export {
  DEFAULT_AI_MAX_TOKENS,
  LEGACY_FACTORY_AI_MAX_TOKENS,
  applyLegacyAiMaxTokensUpgrade,
  defaultAppSettings,
} from "./settings";

export const createEmptyDailyEntry = (date: string): DailyEntry => ({
  date,
  status: "not_started",
  metrics: emptyMetrics(),
  principleChecks: emptyPrinciples(),
  morningIntention: "",
  nightReflection: "",
  tomorrowFocus: "",
  updatedAt: new Date().toISOString(),
});

const cloneDetails = (details: PrincipleDetails): PrincipleDetails =>
  Object.fromEntries(
    Object.entries(details).map(([key, detail]) => [
      key,
      detail && {
        ...detail,
        ...(detail.friction ? { friction: [...detail.friction] } : {}),
      },
    ]),
  );

export const cloneEntry = (entry: DailyEntry): DailyEntry => ({
  ...entry,
  metrics: { ...entry.metrics },
  suggestedMetrics: entry.suggestedMetrics ? { ...entry.suggestedMetrics } : undefined,
  ...(entry.healthSuggestions ? { healthSuggestions: { ...entry.healthSuggestions } } : {}),
  principleChecks: { ...entry.principleChecks },
  ...(entry.principleDetails ? { principleDetails: cloneDetails(entry.principleDetails) } : {}),
});

export const updateMetric = (
  entry: DailyEntry,
  key: MetricKey,
  value: number | null,
): DailyEntry => ({
  ...cloneEntry(entry),
  metrics: {
    ...entry.metrics,
    [key]: value,
  },
  updatedAt: new Date().toISOString(),
});

export const updatePrinciple = (
  entry: DailyEntry,
  key: PrincipleKey,
  value: PrincipleAnswer,
): DailyEntry => {
  const notApplicable = value === "not_applicable";
  const next: DailyEntry = {
    ...cloneEntry(entry),
    principleChecks: { ...entry.principleChecks, [key]: notApplicable ? null : value },
    updatedAt: new Date().toISOString(),
  };
  if (entry.impliedAnswers) {
    // A tap makes the answer yours, whatever had filled it in.
    next.impliedAnswers = entry.impliedAnswers.filter((other) => other !== key);
  }
  const detail = entry.principleDetails?.[key];
  if (notApplicable) {
    next.principleDetails = {
      ...entry.principleDetails,
      [key]: detail?.notApplicable ? detail : { notApplicable: true },
    };
  } else if (detail && (value !== false || detail.notApplicable)) {
    // What was noted beside the previous answer does not describe the new one.
    next.principleDetails = { ...entry.principleDetails, [key]: null };
  }
  return next;
};

/** An answer that follows from something else, never over one already given. */
export const implyPrinciple = (entry: DailyEntry, key: PrincipleKey): DailyEntry =>
  isPrincipleAnswered(entry, key)
    ? entry
    : {
        ...updatePrinciple(entry, key, true),
        impliedAnswers: [...(entry.impliedAnswers ?? []), key],
      };

const NOTE_FIELDS = ["reason", "friction", "resume"] as const;

/** Only the notes: whatever else an object carries never travels with them. */
export const principleNotes = (detail: PrincipleDetail): Omit<PrincipleDetail, "notApplicable"> =>
  Object.fromEntries(
    NOTE_FIELDS.flatMap((field) =>
      detail[field] === undefined ? [] : [[field, detail[field]] as const],
    ),
  );

/** The shape a day is stored in: one decision per principle, and no empty notes. */
export const normalizePrinciples = (entry: DailyEntry): DailyEntry => {
  const { principleDetails, ...rest } = entry;
  const checks = { ...entry.principleChecks };
  const details: PrincipleDetails = {};
  for (const [name, detail] of Object.entries(principleDetails ?? {})) {
    if (!detail) continue;
    const key = name as PrincipleKey;
    if (detail.notApplicable) checks[key] = null;
    const kept = {
      ...principleNotes(detail),
      ...(detail.notApplicable ? { notApplicable: true } : {}),
    };
    if (Object.keys(kept).length > 0) details[key] = kept;
  }
  return {
    ...rest,
    principleChecks: checks,
    ...(Object.keys(details).length > 0 ? { principleDetails: details } : {}),
  };
};

/** Changes what is noted beside an answer, without changing the answer. */
export const updatePrincipleDetail = (
  entry: DailyEntry,
  key: PrincipleKey,
  patch: PrincipleDetail,
): DailyEntry => ({
  ...cloneEntry(entry),
  principleDetails: {
    ...entry.principleDetails,
    [key]: { ...entry.principleDetails?.[key], ...patch },
  },
  updatedAt: new Date().toISOString(),
});

const notApplicable = (entry: DailyEntry, key: PrincipleKey): boolean =>
  entry.principleDetails?.[key]?.notApplicable === true;

/** Yes, no or not applicable: nothing is left to ask. */
export const isPrincipleAnswered = (entry: DailyEntry, key: PrincipleKey): boolean =>
  entry.principleChecks[key] != null || notApplicable(entry, key);

export const updateNote = (
  entry: DailyEntry,
  key: "morningIntention" | "nightReflection" | "tomorrowFocus",
  value: string,
): DailyEntry => {
  const next = { ...cloneEntry(entry), [key]: value, updatedAt: new Date().toISOString() };
  // Writing the reflection is the daily retrospective. An answer already given stays.
  if (key === "nightReflection" && value.trim()) {
    return implyPrinciple(next, "retroJournalier");
  }

  return next;
};

/** Copies yesterday's tomorrow-focus into an empty morning intention. No-op otherwise. */
export const prefillMorningIntentionFromYesterday = (
  entry: DailyEntry,
  yesterday: DailyEntry | null,
): DailyEntry => {
  const carriedFocus = yesterday?.tomorrowFocus.trim() ?? "";
  if (entry.morningIntention.trim() || !carriedFocus) {
    return entry;
  }

  // In-memory only: keep the prior updatedAt until a real user mutation/save.
  return {
    ...cloneEntry(entry),
    morningIntention: carriedFocus,
  };
};

/**
 * Discipline score for one day, computed over only the principles that have actually been
 * answered (`true` or `false`) rather than over every principle (contrast with the
 * all-principles denominator `computeDisciplineScore` uses elsewhere, e.g. for the day's
 * completion percentage). An in-progress day — say, this morning, with only the
 * morning/anytime principles logged so far — otherwise looks identical to a day where every
 * still-unanswered principle was explicitly failed, and a partially-answered day is then
 * structurally guaranteed to look like a collapse next to a baseline of fully-answered days,
 * no matter how the "is this day far enough along" threshold is set. Scoring over the
 * answered subset means a perfect partial day still scores `1.00`, and a day with nothing
 * answered yet naturally drops out (`null`, filtered by callers) instead of scoring `0`.
 */
export const computeAnsweredDisciplineScore = (entry: DailyEntry): number | null => {
  const answered = principlesFor(entry.date).filter(
    ({ key }) => entry.principleChecks[key] != null && !notApplicable(entry, key),
  );
  if (answered.length === 0) {
    return null;
  }

  const trueCount = answered.filter(({ key }) => entry.principleChecks[key] === true).length;
  return trueCount / answered.length;
};

export const computeDisciplineScore = (entry: DailyEntry): number => {
  const applicable = principlesFor(entry.date).filter(({ key }) => !notApplicable(entry, key));
  if (applicable.length === 0) {
    return 0;
  }

  const completed = applicable.filter(({ key }) => entry.principleChecks[key] === true).length;
  return completed / applicable.length;
};

export const computeCompletionPercent = (entry: DailyEntry): number => {
  const metricCount = metricsFor(entry.date).length;
  const principleCount = principlesFor(entry.date).length;
  const noteCount = 3;

  const completedMetrics = metricsFor(entry.date).filter(
    ({ key }) => entry.metrics[key] != null,
  ).length;
  const completedPrinciples = principlesFor(entry.date).filter(({ key }) =>
    isPrincipleAnswered(entry, key),
  ).length;
  const completedNotes = [
    entry.morningIntention,
    entry.nightReflection,
    entry.tomorrowFocus,
  ].filter((value) => value.trim().length > 0).length;

  return (
    (completedMetrics + completedPrinciples + completedNotes) /
    (metricCount + principleCount + noteCount)
  );
};

const daysRemainingInWeekInclusive = (date: string): number => {
  const weekStart = getWeekStartSunday(date);
  const weekEnd = addDays(weekStart, 6);
  const startMs = atLocalNoon(date).getTime();
  const endMs = atLocalNoon(weekEnd).getTime();
  return Math.round((endMs - startMs) / 86400000) + 1;
};

export const computeTaskCompletionPercent = (entry: DailyEntry): number => {
  const tasksAtStart = resolveMetricValue(entry, "tachesDebut") ?? 0;
  const tasksAdded = resolveMetricValue(entry, "tachesAjoutes") ?? 0;
  const tasksCompleted = resolveMetricValue(entry, "tachesRealises") ?? 0;

  const totalAtRisk = tasksAtStart + tasksAdded;
  if (totalAtRisk <= 0) {
    return 0;
  }

  const daysRemaining = daysRemainingInWeekInclusive(entry.date);
  const expectedPerDay = totalAtRisk / Math.max(1, daysRemaining);

  return tasksCompleted / expectedPerDay;
};

export const deriveStatusLabel = (status: DailyStatus): string => {
  switch (status) {
    case "not_started":
      return t("status.notStarted", { ns: "common" });
    case "morning_done":
      return t("status.morningDone", { ns: "common" });
    case "closed":
      return t("status.closed", { ns: "common" });
  }
};

export const applyRoutineTransition = (
  entry: DailyEntry,
  action: "complete_morning" | "close_day" | "reopen_day",
): DailyEntry => {
  if (action === "complete_morning") {
    return {
      ...cloneEntry(entry),
      status: "morning_done",
      updatedAt: new Date().toISOString(),
    };
  }

  if (action === "close_day") {
    return {
      ...cloneEntry(entry),
      status: "closed",
      updatedAt: new Date().toISOString(),
    };
  }

  return {
    ...cloneEntry(entry),
    status: entry.morningIntention.trim() ? "morning_done" : "not_started",
    updatedAt: new Date().toISOString(),
  };
};

export const buildEntrySummary = (entry: DailyEntry) => ({
  disciplineScore: computeDisciplineScore(entry),
  taskCompletionPercent: computeTaskCompletionPercent(entry),
});

export const applyDailyTaskStats = (entry: DailyEntry, stats: DailyTaskStats): DailyEntry => ({
  ...cloneEntry(entry),
  suggestedMetrics: {
    ...(entry.suggestedMetrics ?? {}),
    tachesDebut: stats.tasksAtStart,
    tachesAjoutes: stats.tasksAdded,
    tachesRealises: stats.tasksCompleted,
    tachesFin: stats.tasksRemaining,
  },
});

export const applyDailyPomodoroStats = (
  entry: DailyEntry,
  stats: DailyPomodoroStats,
): DailyEntry => ({
  ...cloneEntry(entry),
  suggestedMetrics: {
    ...(entry.suggestedMetrics ?? {}),
    pomodoris: stats.completedFocusSessions,
  },
});

export const resolveMetricValue = (entry: DailyEntry, key: MetricKey): number | null =>
  entry.metrics[key] ?? entry.suggestedMetrics?.[key] ?? null;

export const findMissingMetricKeys = (entry: DailyEntry): MetricKey[] =>
  metricsFor(entry.date)
    .filter(({ key }) => resolveMetricValue(entry, key) == null)
    .map(({ key }) => key);

export const findUnansweredPrincipleKeys = (entry: DailyEntry): PrincipleKey[] =>
  principlesFor(entry.date)
    .filter(({ key }) => !isPrincipleAnswered(entry, key))
    .map(({ key }) => key);
