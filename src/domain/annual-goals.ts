import { t } from "../i18n";
import {
  buildMonthKeysForYear,
  computeAnnualGoalExpectedRatio,
  computeAnnualGoalMeasurement,
} from "./annual-goal-measurement";
import { allPrincipleDefinitions } from "./definitions";
import { resolveMetricValue } from "./daily-entry";
import { atLocalNoon, getTodayDate } from "../lib/date";
import { average } from "../lib/math";
import { getMonthKey, getMonthStartDate } from "./monthly-review";
import type {
  AnnualGoal,
  AnnualGoalCadencePeriod,
  AnnualGoalDimension,
  AnnualGoalDirection,
  AnnualGoalEvaluation,
  AnnualGoalMeasurementType,
  AnnualGoalMilestone,
  AnnualGoalSnapshot,
  AnnualGoalSourceId,
  AnnualGoalSourceType,
  AnnualGoalStatus,
  AnnualGoalTrend,
  DailyEntry,
  PrincipleKey,
  WeeklyReviewSummary,
} from "./types";
import type { WeightTrendPoint } from "./weight-trend";
import { createEntityId } from "../lib/gtd/shared";

export { computeAnnualGoalExpectedRatio };

interface AnnualGoalSourceDefinition {
  id: AnnualGoalSourceId;
  label: string;
  type: AnnualGoalSourceType;
  weeklyMetricLabels: string[];
  dailyHabitLabels: string[];
  /** `weightTrend` holds the days of the goal's year up to the date of the snapshot. */
  computeCurrent: (
    entries: DailyEntry[],
    weeklySummaries: WeeklyReviewSummary[],
    weightTrend: readonly WeightTrendPoint[],
  ) => number | null;
  computeMonth: (
    monthKey: string,
    entries: DailyEntry[],
    weeklySummaries: WeeklyReviewSummary[],
    weightTrend: readonly WeightTrendPoint[],
  ) => number | null;
}

const sum = (values: number[]): number => values.reduce((total, value) => total + value, 0);

const computePrincipleRate = (
  entries: DailyEntry[],
  key: keyof DailyEntry["principleChecks"],
): number | null => {
  if (entries.length === 0) {
    return null;
  }

  const respected = entries.filter((entry) => entry.principleChecks[key] === true).length;
  return (respected / entries.length) * 100;
};

const filterEntriesByMonth = (monthKey: string, entries: DailyEntry[]): DailyEntry[] =>
  entries.filter((entry) => getMonthKey(entry.date) === monthKey);

const filterWeeklyByMonth = (
  monthKey: string,
  weeklySummaries: WeeklyReviewSummary[],
): WeeklyReviewSummary[] => {
  const monthStart = getMonthStartDate(monthKey);
  return weeklySummaries.filter(
    (summary) =>
      getMonthKey(summary.weekStartDate) === monthKey ||
      getMonthKey(summary.weekEndDate) === monthKey ||
      (summary.weekStartDate < monthStart && summary.weekEndDate >= monthStart),
  );
};

const weeklyAverage = (
  weeklySummaries: WeeklyReviewSummary[],
  selector: (summary: WeeklyReviewSummary) => number,
): number | null => average(weeklySummaries.map(selector), null);

const dailyAverageMetric = (
  entries: DailyEntry[],
  key: Parameters<typeof resolveMetricValue>[1],
): number | null =>
  average(
    entries
      .map((entry) => resolveMetricValue(entry, key))
      .filter((value): value is number => value !== null),
    null,
  );

/** The trend at the last weigh-in, to the precision a scale shows. */
const lastTrendWeight = (trend: readonly WeightTrendPoint[]): number | null => {
  const last = trend[trend.length - 1];
  return last ? Math.round(last.trendKg * 10) / 10 : null;
};

const sourceLabel = (id: AnnualGoalSourceId): string => t(`sources.${id}`, { ns: "goals" });
const linkedMetricLabel = (id: string): string => t(`linkedMetric.${id}`, { ns: "goals" });
const habitLabel = (key: string): string => t(`habit.${key}`, { ns: "goals" });

const sourceDefinitions: AnnualGoalSourceDefinition[] = [
  {
    id: "weekly_sleep_average",
    label: sourceLabel("weekly_sleep_average"),
    type: "weekly_summary",
    weeklyMetricLabels: [linkedMetricLabel("weekly_sleep_average")],
    dailyHabitLabels: [habitLabel("qualiteSommeil")],
    computeCurrent: (_entries, weeklySummaries) =>
      weeklyAverage(weeklySummaries, (summary) => summary.sleepAverage),
    computeMonth: (monthKey, _entries, weeklySummaries) =>
      weeklyAverage(
        filterWeeklyByMonth(monthKey, weeklySummaries),
        (summary) => summary.sleepAverage,
      ),
  },
  {
    id: "weekly_respect_trc",
    label: sourceLabel("weekly_respect_trc"),
    type: "weekly_summary",
    weeklyMetricLabels: [linkedMetricLabel("weekly_respect_trc")],
    dailyHabitLabels: [habitLabel("respectTrc")],
    computeCurrent: (_entries, weeklySummaries) =>
      weeklyAverage(weeklySummaries, (summary) => summary.respectTrc),
    computeMonth: (monthKey, _entries, weeklySummaries) =>
      weeklyAverage(
        filterWeeklyByMonth(monthKey, weeklySummaries),
        (summary) => summary.respectTrc,
      ),
  },
  {
    id: "weekly_weekly_score",
    label: sourceLabel("weekly_weekly_score"),
    type: "weekly_summary",
    weeklyMetricLabels: [linkedMetricLabel("weekly_weekly_score")],
    dailyHabitLabels: [
      habitLabel("sommeil"),
      habitLabel("trc"),
      habitLabel("tempsEcran"),
      habitLabel("tempsFocus"),
      habitLabel("discipline"),
      habitLabel("taches"),
      habitLabel("depenseCalorique"),
    ],
    computeCurrent: (_entries, weeklySummaries) => {
      const value = weeklyAverage(weeklySummaries, (summary) => summary.weeklyScore);
      return value === null ? null : value * 100;
    },
    computeMonth: (monthKey, _entries, weeklySummaries) => {
      const value = weeklyAverage(
        filterWeeklyByMonth(monthKey, weeklySummaries),
        (summary) => summary.weeklyScore,
      );
      return value === null ? null : value * 100;
    },
  },
  {
    id: "weekly_discipline",
    label: sourceLabel("weekly_discipline"),
    type: "weekly_summary",
    weeklyMetricLabels: [linkedMetricLabel("weekly_discipline")],
    dailyHabitLabels: [habitLabel("principesDeVie")],
    computeCurrent: (_entries, weeklySummaries) =>
      weeklyAverage(weeklySummaries, (summary) => summary.disciplineAverage * 100),
    computeMonth: (monthKey, _entries, weeklySummaries) =>
      weeklyAverage(
        filterWeeklyByMonth(monthKey, weeklySummaries),
        (summary) => summary.disciplineAverage * 100,
      ),
  },
  {
    id: "weekly_tasks_completion_rate",
    label: sourceLabel("weekly_tasks_completion_rate"),
    type: "weekly_summary",
    weeklyMetricLabels: [linkedMetricLabel("weekly_tasks_completion_rate")],
    dailyHabitLabels: [habitLabel("tachesRealisees"), habitLabel("tachesAjoutees")],
    computeCurrent: (_entries, weeklySummaries) =>
      weeklyAverage(weeklySummaries, (summary) => summary.tasksCompletionRate),
    computeMonth: (monthKey, _entries, weeklySummaries) =>
      weeklyAverage(
        filterWeeklyByMonth(monthKey, weeklySummaries),
        (summary) => summary.tasksCompletionRate,
      ),
  },
  {
    id: "daily_depense_calorique_avg",
    label: sourceLabel("daily_depense_calorique_avg"),
    type: "daily_metric",
    weeklyMetricLabels: [],
    dailyHabitLabels: [habitLabel("depenseCalorique")],
    computeCurrent: (entries) => dailyAverageMetric(entries, "depenseCalorique"),
    computeMonth: (monthKey, entries) =>
      dailyAverageMetric(filterEntriesByMonth(monthKey, entries), "depenseCalorique"),
  },
  {
    id: "daily_qualite_sommeil_avg",
    label: sourceLabel("daily_qualite_sommeil_avg"),
    type: "daily_metric",
    weeklyMetricLabels: [linkedMetricLabel("daily_qualite_sommeil_avg")],
    dailyHabitLabels: [habitLabel("qualiteSommeil")],
    computeCurrent: (entries) => dailyAverageMetric(entries, "qualiteSommeil"),
    computeMonth: (monthKey, entries) =>
      dailyAverageMetric(filterEntriesByMonth(monthKey, entries), "qualiteSommeil"),
  },
  {
    id: "daily_temps_ecran_avg",
    label: sourceLabel("daily_temps_ecran_avg"),
    type: "daily_metric",
    weeklyMetricLabels: [linkedMetricLabel("daily_temps_ecran_avg")],
    dailyHabitLabels: [habitLabel("tempsEcranTelephone")],
    computeCurrent: (entries) => dailyAverageMetric(entries, "tempsEcranTelephone"),
    computeMonth: (monthKey, entries) =>
      dailyAverageMetric(filterEntriesByMonth(monthKey, entries), "tempsEcranTelephone"),
  },
  {
    id: "daily_pomodoris_sum",
    label: sourceLabel("daily_pomodoris_sum"),
    type: "daily_metric",
    weeklyMetricLabels: [linkedMetricLabel("daily_pomodoris_sum")],
    dailyHabitLabels: [habitLabel("pomodoris")],
    computeCurrent: (entries) =>
      sum(entries.map((entry) => resolveMetricValue(entry, "pomodoris") ?? 0)),
    computeMonth: (monthKey, entries) =>
      sum(
        filterEntriesByMonth(monthKey, entries).map(
          (entry) => resolveMetricValue(entry, "pomodoris") ?? 0,
        ),
      ),
  },
  {
    id: "daily_pomodoris_avg",
    label: sourceLabel("daily_pomodoris_avg"),
    type: "daily_metric",
    weeklyMetricLabels: [linkedMetricLabel("daily_pomodoris_avg")],
    dailyHabitLabels: [habitLabel("pomodoris")],
    computeCurrent: (entries) => dailyAverageMetric(entries, "pomodoris"),
    computeMonth: (monthKey, entries) =>
      dailyAverageMetric(filterEntriesByMonth(monthKey, entries), "pomodoris"),
  },
  {
    id: "daily_respect_trc_rate",
    label: sourceLabel("daily_respect_trc_rate"),
    type: "daily_principle",
    weeklyMetricLabels: [linkedMetricLabel("daily_respect_trc_rate")],
    dailyHabitLabels: [habitLabel("respectTrc")],
    computeCurrent: (entries) => computePrincipleRate(entries, "respectTrc"),
    computeMonth: (monthKey, entries) =>
      computePrincipleRate(filterEntriesByMonth(monthKey, entries), "respectTrc"),
  },
  {
    id: "daily_respect_reveil_rate",
    label: sourceLabel("daily_respect_reveil_rate"),
    type: "daily_principle",
    weeklyMetricLabels: [],
    dailyHabitLabels: [habitLabel("respectReveil")],
    computeCurrent: (entries) => computePrincipleRate(entries, "respectReveil"),
    computeMonth: (monthKey, entries) =>
      computePrincipleRate(filterEntriesByMonth(monthKey, entries), "respectReveil"),
  },
  {
    id: "daily_priere_du_matin_rate",
    label: sourceLabel("daily_priere_du_matin_rate"),
    type: "daily_principle",
    weeklyMetricLabels: [],
    dailyHabitLabels: [habitLabel("priereDuMatin")],
    computeCurrent: (entries) => computePrincipleRate(entries, "priereDuMatin"),
    computeMonth: (monthKey, entries) =>
      computePrincipleRate(filterEntriesByMonth(monthKey, entries), "priereDuMatin"),
  },
  {
    id: "daily_priere_du_soir_rate",
    label: sourceLabel("daily_priere_du_soir_rate"),
    type: "daily_principle",
    weeklyMetricLabels: [],
    dailyHabitLabels: [habitLabel("priereDuSoir")],
    computeCurrent: (entries) => computePrincipleRate(entries, "priereDuSoir"),
    computeMonth: (monthKey, entries) =>
      computePrincipleRate(filterEntriesByMonth(monthKey, entries), "priereDuSoir"),
  },
  {
    id: "daily_objectifs_atteints_rate",
    label: sourceLabel("daily_objectifs_atteints_rate"),
    type: "daily_principle",
    weeklyMetricLabels: [],
    dailyHabitLabels: [habitLabel("objectifsAtteints")],
    computeCurrent: (entries) => computePrincipleRate(entries, "objectifsAtteints"),
    computeMonth: (monthKey, entries) =>
      computePrincipleRate(filterEntriesByMonth(monthKey, entries), "objectifsAtteints"),
  },
  {
    id: "health_weight_trend",
    label: sourceLabel("health_weight_trend"),
    type: "health_weight",
    weeklyMetricLabels: [],
    dailyHabitLabels: [habitLabel("pesee")],
    computeCurrent: (_entries, _weeklySummaries, weightTrend) => lastTrendWeight(weightTrend),
    computeMonth: (monthKey, _entries, _weeklySummaries, weightTrend) =>
      lastTrendWeight(weightTrend.filter((point) => getMonthKey(point.date) === monthKey)),
  },
];

export const annualGoalDimensions: Array<{ value: AnnualGoalDimension; label: string }> = [
  { value: "physique", label: t("dimensions.physique", { ns: "goals" }) },
  { value: "spirituelle", label: t("dimensions.spirituelle", { ns: "goals" }) },
  { value: "sociale", label: t("dimensions.sociale", { ns: "goals" }) },
  { value: "intellectuelle", label: t("dimensions.intellectuelle", { ns: "goals" }) },
  { value: "global", label: t("dimensions.global", { ns: "goals" }) },
];

export const annualGoalTrendOptions: Array<{ value: AnnualGoalTrend; label: string }> = [
  { value: "up", label: t("trends.up", { ns: "goals" }) },
  { value: "steady", label: t("trends.steady", { ns: "goals" }) },
  { value: "down", label: t("trends.down", { ns: "goals" }) },
];

export const annualGoalSourceOptions = sourceDefinitions.map((definition) => ({
  value: definition.id,
  label: definition.label,
  type: definition.type,
}));

export const annualGoalMeasurementTypeOptions: Array<{
  value: AnnualGoalMeasurementType;
  label: string;
}> = [
  { value: "binary", label: t("measurementTypes.binary", { ns: "goals" }) },
  { value: "numeric", label: t("measurementTypes.numeric", { ns: "goals" }) },
  { value: "cumulative", label: t("measurementTypes.cumulative", { ns: "goals" }) },
  { value: "recurring", label: t("measurementTypes.recurring", { ns: "goals" }) },
];

export const annualGoalStatusOptions: Array<{ value: AnnualGoalStatus; label: string }> = [
  { value: "active", label: t("statuses.active", { ns: "goals" }) },
  { value: "paused", label: t("statuses.paused", { ns: "goals" }) },
  { value: "achieved", label: t("statuses.achieved", { ns: "goals" }) },
  { value: "abandoned", label: t("statuses.abandoned", { ns: "goals" }) },
];

export const annualGoalCadencePeriodOptions: Array<{
  value: AnnualGoalCadencePeriod;
  label: string;
}> = [
  { value: "week", label: t("cadence.week", { ns: "goals" }) },
  { value: "month", label: t("cadence.month", { ns: "goals" }) },
];

export const annualGoalDirectionOptions: Array<{ value: AnnualGoalDirection; label: string }> = [
  { value: "increase", label: t("directions.increase", { ns: "goals" }) },
  { value: "decrease", label: t("directions.decrease", { ns: "goals" }) },
];

/** Read when shown, so added and renamed principles appear under their current names. */
export const annualGoalPrincipleOptions = (): Array<{ value: PrincipleKey; label: string }> =>
  allPrincipleDefinitions.map(({ key, label }) => ({ value: key, label }));

export const createEmptyAnnualGoal = (overrides: Partial<AnnualGoal> = {}): AnnualGoal => {
  const timestamp = new Date().toISOString();
  return {
    id: overrides.id ?? "",
    title: overrides.title ?? "",
    dimension: overrides.dimension ?? "global",
    description: overrides.description ?? "",
    targetValue: overrides.targetValue ?? null,
    unit: overrides.unit ?? "",
    sourceId: overrides.sourceId ?? null,
    manualCurrentValue: overrides.manualCurrentValue ?? null,
    evaluations: overrides.evaluations ?? {},
    measurementType: overrides.measurementType ?? "numeric",
    status: overrides.status ?? "active",
    deadline: overrides.deadline ?? null,
    startingValue: overrides.startingValue ?? null,
    direction: overrides.direction ?? null,
    cadenceTarget: overrides.cadenceTarget ?? null,
    cadencePeriod: overrides.cadencePeriod ?? "week",
    principleKey: overrides.principleKey ?? null,
    progressLog: overrides.progressLog ?? {},
    milestones: overrides.milestones ?? [],
    createdAt: overrides.createdAt ?? timestamp,
    updatedAt: overrides.updatedAt ?? timestamp,
  };
};

export const cloneAnnualGoal = (goal: AnnualGoal): AnnualGoal => ({
  ...goal,
  evaluations: Object.fromEntries(
    Object.entries(goal.evaluations).map(([monthKey, evaluation]) => [monthKey, { ...evaluation }]),
  ),
  progressLog: { ...goal.progressLog },
  milestones: goal.milestones.map((milestone) => ({ ...milestone })),
});

export const updateAnnualGoalEvaluation = (
  goal: AnnualGoal,
  monthKey: string,
  changes: Partial<AnnualGoalEvaluation>,
): AnnualGoal => {
  const existing = goal.evaluations[monthKey] ?? {
    monthKey,
    score: null,
    trend: null,
    notes: "",
    blockers: "",
  };

  return {
    ...cloneAnnualGoal(goal),
    evaluations: {
      ...goal.evaluations,
      [monthKey]: {
        ...existing,
        ...changes,
      },
    },
    updatedAt: new Date().toISOString(),
  };
};

export const setAnnualGoalProgressLogEntry = (
  goal: AnnualGoal,
  periodKey: string,
  value: number | null,
): AnnualGoal => {
  const nextGoal = cloneAnnualGoal(goal);
  const nextProgressLog = { ...nextGoal.progressLog };

  if (value === null) {
    delete nextProgressLog[periodKey];
  } else {
    nextProgressLog[periodKey] = value;
  }

  return {
    ...nextGoal,
    progressLog: nextProgressLog,
    updatedAt: new Date().toISOString(),
  };
};

export const addAnnualGoalMilestone = (goal: AnnualGoal, title: string): AnnualGoal => {
  const nextGoal = cloneAnnualGoal(goal);
  const sortOrder = nextGoal.milestones.length;
  const milestone: AnnualGoalMilestone = {
    id: createEntityId("annual-goal-milestone"),
    title,
    completedAt: null,
    sortOrder,
  };

  return {
    ...nextGoal,
    milestones: [...nextGoal.milestones, milestone],
    updatedAt: new Date().toISOString(),
  };
};

export const updateAnnualGoalMilestone = (
  goal: AnnualGoal,
  milestoneId: string,
  changes: Partial<Pick<AnnualGoalMilestone, "title" | "completedAt">>,
): AnnualGoal => {
  const nextGoal = cloneAnnualGoal(goal);

  return {
    ...nextGoal,
    milestones: nextGoal.milestones.map((milestone) =>
      milestone.id === milestoneId ? { ...milestone, ...changes } : milestone,
    ),
    updatedAt: new Date().toISOString(),
  };
};

export const removeAnnualGoalMilestone = (goal: AnnualGoal, milestoneId: string): AnnualGoal => {
  const nextGoal = cloneAnnualGoal(goal);

  return {
    ...nextGoal,
    milestones: nextGoal.milestones.filter((milestone) => milestone.id !== milestoneId),
    updatedAt: new Date().toISOString(),
  };
};

/**
 * Returns a copy of `goal` with the measurement fields irrelevant to `nextType` reset to their
 * empty defaults. Used when the measurement type select changes, so stale cross-type data (e.g. a
 * numeric goal's `sourceId`/`startingValue`/`direction`) doesn't linger invisibly, come back if the
 * user switches types again, or leak into the AI goal-pacing payload.
 *
 * `title`, `dimension`, `description`, `status`, `deadline`, and `milestones` are cross-cutting and
 * are never touched here. `progressLog` is only reset for `binary` — cumulative and recurring both
 * use it (with different key formats), so switching between those two intentionally leaves any
 * existing entries alone; they are simply ignored by the other type's key format.
 */
export const resetAnnualGoalMeasurementFields = (
  goal: AnnualGoal,
  nextType: AnnualGoalMeasurementType,
): AnnualGoal => {
  const base: AnnualGoal = { ...cloneAnnualGoal(goal), measurementType: nextType };

  if (nextType === "binary") {
    return {
      ...base,
      sourceId: null,
      targetValue: null,
      unit: "",
      startingValue: null,
      direction: null,
      manualCurrentValue: null,
      cadenceTarget: null,
      cadencePeriod: "week",
      principleKey: null,
      progressLog: {},
    };
  }

  if (nextType === "numeric") {
    return {
      ...base,
      cadenceTarget: null,
      cadencePeriod: "week",
      principleKey: null,
      progressLog: {},
    };
  }

  if (nextType === "cumulative") {
    return {
      ...base,
      startingValue: null,
      direction: null,
      manualCurrentValue: null,
      cadenceTarget: null,
      cadencePeriod: "week",
      principleKey: null,
    };
  }

  // recurring
  return {
    ...base,
    sourceId: null,
    targetValue: null,
    unit: "",
    startingValue: null,
    direction: null,
    manualCurrentValue: null,
  };
};

export const getAnnualGoalSourceDefinition = (
  sourceId: AnnualGoalSourceId | null,
): AnnualGoalSourceDefinition | null =>
  sourceId ? (sourceDefinitions.find((definition) => definition.id === sourceId) ?? null) : null;

/** Fraction of the calendar year elapsed on a local date (0–1). */
export const computeYearProgressFraction = (year: number, asOfDate: string): number => {
  const yearPrefix = `${year}-`;
  if (!asOfDate.startsWith(yearPrefix)) {
    if (asOfDate.slice(0, 4) < String(year)) {
      return 0;
    }
    if (asOfDate.slice(0, 4) > String(year)) {
      return 1;
    }
  }

  const start = atLocalNoon(`${year}-01-01`);
  const end = atLocalNoon(`${year}-12-31`);
  const asOf = atLocalNoon(asOfDate);

  if (asOf <= start) {
    return 0;
  }

  if (asOf >= end) {
    return 1;
  }

  const totalMs = end.getTime() - start.getTime();
  const elapsedMs = asOf.getTime() - start.getTime();
  return elapsedMs / totalMs;
};

export const ANNUAL_GOAL_PACE_TOLERANCE = 0.1;

export const isAnnualGoalOnPace = (
  progressRatio: number | null,
  expectedFraction: number,
  tolerance = ANNUAL_GOAL_PACE_TOLERANCE,
): boolean => {
  if (progressRatio === null) {
    return false;
  }

  if (expectedFraction <= 0) {
    return progressRatio >= 1;
  }

  return progressRatio >= expectedFraction - tolerance;
};

export const buildAnnualGoalSnapshots = (
  goals: AnnualGoal[],
  year: number,
  entries: DailyEntry[],
  weeklySummaries: WeeklyReviewSummary[],
  asOfDate: string = getTodayDate(),
  /** The whole smoothed weight (`buildWeightTrend`); only the goals bound to it read it. */
  weightTrend: readonly WeightTrendPoint[] = [],
): AnnualGoalSnapshot[] => {
  const yearWeightTrend = weightTrend.filter(
    (point) => point.date.startsWith(`${year}-`) && point.date <= asOfDate,
  );
  const yearEntries = entries.filter((entry) => entry.date.startsWith(`${year}-`));
  const yearWeeklySummaries = weeklySummaries.filter(
    (summary) =>
      summary.weekStartDate.startsWith(`${year}-`) || summary.weekEndDate.startsWith(`${year}-`),
  );

  return goals.map((rawGoal) => {
    const goal = cloneAnnualGoal(rawGoal);
    // sourceId only drives numeric and cumulative goals — binary and recurring goals are always
    // measured from status/milestones or from the progress log / principle binding.
    const source =
      goal.measurementType === "numeric" || goal.measurementType === "cumulative"
        ? getAnnualGoalSourceDefinition(goal.sourceId)
        : null;
    const sourceValues = {
      currentValue:
        source?.computeCurrent(yearEntries, yearWeeklySummaries, yearWeightTrend) ?? null,
      monthlyValues: buildMonthKeysForYear(year).map((monthKey) => ({
        monthKey,
        value:
          source?.computeMonth(monthKey, yearEntries, yearWeeklySummaries, yearWeightTrend) ?? null,
      })),
    };

    const { currentValue, progressRatio, monthlyProgress, measurement } =
      computeAnnualGoalMeasurement(goal, year, asOfDate, sourceValues, yearEntries);

    return {
      goal,
      sourceType: source?.type ?? "manual",
      sourceLabel: source?.label ?? null,
      currentValue,
      progressRatio,
      monthlyProgress,
      linkedWeeklyMetricLabels: source?.weeklyMetricLabels ?? [],
      linkedDailyHabitLabels: source?.dailyHabitLabels ?? [],
      measurement,
    };
  });
};
