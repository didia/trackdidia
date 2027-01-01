import { addDays } from "../lib/date";
import { createEmptyAnnualGoal } from "./annual-goals";
import { createWeeklyCommitment, normalizeYearPlan, plannedPrincipleKeys } from "./commitments";
import { principlesInList, yearListFor } from "./definitions";
import type {
  AnnualGoal,
  AppSettings,
  ListSettings,
  PrincipleKey,
  WeeklyCommitment,
  YearPlan,
} from "./types";
import { buildWeekDates } from "./weekly-review";

/** A year's plan written outside the app, brought in from `/plan`. */
export interface YearPlanFile {
  year: string;
  plan: YearPlan;
  principles: ListSettings<PrincipleKey>;
  goals: AnnualGoal[];
  weeks: WeeklyCommitment[];
}

export type YearPlanFileError = "json" | "format" | "plan" | "goals" | "weeks" | "keys";

const YEAR_PLAN_FORMAT = "trackdidia-year-plan";
const YEAR_PLAN_VERSION = 1;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const records = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.map(record) : [];
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

const MEASUREMENTS = ["binary", "numeric", "cumulative", "recurring"];
const DIMENSIONS = ["physique", "spirituelle", "sociale", "intellectuelle", "global"];
const optionalNumber = (value: unknown): boolean => value == null || Number.isFinite(value);

const isGoal = (goal: Record<string, unknown>): boolean =>
  typeof goal.id === "string" &&
  goal.id !== "" &&
  typeof goal.title === "string" &&
  goal.title !== "" &&
  MEASUREMENTS.includes(String(goal.measurementType)) &&
  DIMENSIONS.includes(String(goal.dimension)) &&
  [goal.targetValue, goal.startingValue, goal.manualCurrentValue, goal.cadenceTarget].every(
    optionalNumber,
  );

const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** An impossible date rolls over, so its week no longer starts on it. */
const isSunday = (date: string): boolean => DATE.test(date) && buildWeekDates(date) === date;
const isRealDate = (date: string): boolean =>
  DATE.test(date) && addDays(addDays(date, 1), -1) === date;
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const numberOrNull = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

type Check = (value: unknown) => boolean;

const isText: Check = (value) => typeof value === "string";
const isName: Check = (value) => typeof value === "string" && value.trim() !== "";
const isNumber: Check = (value) => typeof value === "number" && Number.isFinite(value);
const optional =
  (check: Check): Check =>
  (value) =>
    value === undefined || check(value);
const listOf =
  (check: Check): Check =>
  (value) =>
    Array.isArray(value) && value.every(check);
const shaped =
  (fields: Record<string, Check>): Check =>
  (value) =>
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.entries(fields).every(([field, check]) =>
      check((value as Record<string, unknown>)[field]),
    );

/** What a plan must hold for nothing of it to be dropped or guessed on reading. */
const PLAN_FIELDS: Record<string, Check> = {
  mission: optional(isText),
  rules: optional(listOf(isText)),
  reviewQuestions: optional(listOf(isText)),
  frictionTags: optional(listOf(isText)),
  commitments: listOf(
    shaped({
      id: isName,
      label: isName,
      keys: (value) => listOf(isName)(value) && (value as unknown[]).length > 0,
      implies: optional(listOf(isName)),
      dimension: optional((value) => DIMENSIONS.includes(String(value))),
      rule: optional((value) => value === "all" || value === "any"),
      dueTime: optional((value) => value === "" || /^([01]\d|2[0-3]):[0-5]\d$/.test(String(value))),
      what: optional(isText),
      when: optional(isText),
    }),
  ),
  adherenceTargets: optional(listOf(isNumber)),
  aims: optional(listOf(shaped({ key: isName, months: listOf(isNumber) }))),
  budget: listOf(
    shaped({
      id: isName,
      label: isName,
      hours: isNumber,
      kind: optional((value) => value === "work" || value === "life"),
      evidence: optional(isText),
      confirmed: optional((value) => typeof value === "boolean"),
      contextId: optional((value) => value === null || isText(value)),
    }),
  ),
  minFreeHours: optional(isNumber),
};
/** The lists whose entries are identities, on screen and in the stored rows. */
const IDENTITIES = { commitments: "id", budget: "id", aims: "key" } as const;

/** The first thing that makes the plan unreadable, or null. */
const planProblem = (plan: unknown): string | null => {
  if (!shaped({})(plan)) return "plan";
  const given = plan as Record<string, unknown>;
  const wrong = Object.entries(PLAN_FIELDS).find(([field, check]) => !check(given[field]));
  if (wrong) return wrong[0];
  for (const [field, identity] of Object.entries(IDENTITIES)) {
    const ids = records(given[field]).map((item) => item[identity]);
    if (new Set(ids).size !== ids.length) return `${field}.${identity}`;
  }
  const empty =
    !text(given.mission) &&
    ["rules", "reviewQuestions", "commitments", "aims", "budget"].every(
      (field) => !(given[field] as unknown[] | undefined)?.length,
    );
  return empty ? "plan" : null;
};

/** Only the fields a plan may set: results, evaluations and progress are yours to write later. */
const readGoal = (goal: Record<string, unknown>): AnnualGoal =>
  createEmptyAnnualGoal({
    id: text(goal.id),
    title: text(goal.title),
    dimension: goal.dimension as AnnualGoal["dimension"],
    measurementType: goal.measurementType as AnnualGoal["measurementType"],
    description: text(goal.description),
    unit: text(goal.unit),
    targetValue: numberOrNull(goal.targetValue),
    startingValue: numberOrNull(goal.startingValue),
    manualCurrentValue: numberOrNull(goal.manualCurrentValue),
    direction:
      goal.direction === "increase" || goal.direction === "decrease" ? goal.direction : null,
    deadline: isRealDate(text(goal.deadline)) ? text(goal.deadline) : null,
    cadenceTarget: numberOrNull(goal.cadenceTarget),
    cadencePeriod: goal.cadencePeriod === "month" ? "month" : "week",
    milestones: strings(goal.milestones).map((title, index) => ({
      id: `${text(goal.id)}:milestone:${index + 1}`,
      title,
      completedAt: null,
      sortOrder: index,
    })),
  });

/** Refuses the whole file rather than bringing in half of it. */
export const parseYearPlanFile = (
  content: string,
  settings: Pick<AppSettings, "yearLists" | "principles">,
): { file: YearPlanFile } | { error: YearPlanFileError; detail?: string } => {
  let raw: Record<string, unknown>;
  try {
    raw = record(JSON.parse(content));
  } catch {
    return { error: "json" };
  }
  const year = String(raw.year ?? "");
  if (
    raw.format !== YEAR_PLAN_FORMAT ||
    raw.version !== YEAR_PLAN_VERSION ||
    !/^\d{4}$/.test(year)
  ) {
    return { error: "format" };
  }

  const given = record(raw.principles);
  const principles: ListSettings<PrincipleKey> = {
    names: Object.fromEntries(
      Object.entries(record(given.names)).filter(([, name]) => typeof name === "string" && name),
    ) as ListSettings<PrincipleKey>["names"],
    order: strings(given.order) as PrincipleKey[],
    hidden: strings(given.hidden) as PrincipleKey[],
    added: records(given.added).flatMap(({ key, label }) =>
      typeof key === "string" && key.startsWith("custom_") && typeof label === "string" && label
        ? [{ key: key as PrincipleKey, label }]
        : [],
    ),
  };

  const problem = planProblem(raw.plan);
  if (problem) return { error: "plan", detail: problem };
  const plan = normalizeYearPlan(raw.plan);
  const known = new Set<string>([
    ...principlesInList(yearListFor(settings.yearLists, year, settings.principles)).map(
      ({ key }) => key,
    ),
    ...principles.added.map(({ key }) => key),
  ]);
  const unknown = [...plannedPrincipleKeys(plan)].filter((key) => !known.has(key));
  if (unknown.length > 0) return { error: "keys", detail: unknown.join(", ") };

  if (raw.goals !== undefined && !listOf(shaped({}))(raw.goals)) return { error: "goals" };
  const goals = records(raw.goals);
  if (!goals.every(isGoal) || new Set(goals.map(({ id }) => id)).size !== goals.length) {
    return { error: "goals" };
  }

  const lineIds = plan.budget.map(({ id }) => id);
  if (raw.weeks !== undefined && !listOf(shaped({}))(raw.weeks)) return { error: "weeks" };
  const weeks = records(raw.weeks);
  // A week belongs to the year of its last day, whose plan it follows: it may start in December.
  const validWeek = (week: Record<string, unknown>) =>
    isSunday(text(week.weekStartDate)) &&
    addDays(text(week.weekStartDate), 6).slice(0, 4) === year &&
    lineIds.includes(String(week.lineId)) &&
    optionalNumber(week.plannedHours);
  const pairs = new Set(weeks.map((week) => `${week.weekStartDate}:${week.lineId}`));
  if (!weeks.every(validWeek) || pairs.size !== weeks.length) return { error: "weeks" };

  return {
    file: {
      year,
      plan,
      principles,
      goals: goals.map(readGoal),
      weeks: weeks.map((week) => ({
        ...createWeeklyCommitment(String(week.weekStartDate), String(week.lineId)),
        plannedHours: numberOrNull(week.plannedHours),
        promisedResult: text(week.promisedResult),
      })),
    },
  };
};

/**
 * The settings with the plan and its principles. Other years are left alone, and a principle a
 * commitment reads is always tracked. With `onlyPlanned`, the file also says which ones to stop
 * tracking that year; their past answers stay.
 */
export const applyYearPlanSettings = (
  settings: AppSettings,
  { year, plan, principles }: YearPlanFile,
  { onlyPlanned }: { onlyPlanned: boolean },
): AppSettings => {
  const base = yearListFor(settings.yearLists, year, settings.principles);
  const planned = plannedPrincipleKeys(plan);
  const addedKeys = principles.added.map(({ key }) => key);
  const hidden = onlyPlanned
    ? [...new Set([...base.principles.hidden, ...principles.hidden])]
    : base.principles.hidden;
  return {
    ...settings,
    yearPlans: { ...settings.yearPlans, [year]: plan },
    yearLists: {
      ...settings.yearLists,
      [year]: {
        ...base,
        principles: {
          names: { ...base.principles.names, ...principles.names },
          added: [
            ...base.principles.added.filter(({ key }) => !addedKeys.includes(key)),
            ...principles.added,
          ],
          order: [
            ...principles.order,
            ...base.principles.order.filter((key) => !principles.order.includes(key)),
          ],
          hidden: hidden.filter((key) => !planned.has(key)),
        },
      },
    },
  };
};
