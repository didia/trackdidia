import { addDays } from "../lib/date";
import { createEmptyAnnualGoal } from "./annual-goals";
import {
  createWeeklyCommitment,
  normalizeYearPlan,
  plannedPrincipleKeys,
  stampAfter,
  WEEK_HOURS,
} from "./commitments";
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

export type YearPlanFileError =
  | "json"
  | "format"
  | "plan"
  | "principles"
  | "goals"
  | "weeks"
  | "keys";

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
/** Ids name synced rows, and sync refuses a key much longer than this once encoded. */
const MAX_ID_LENGTH = 80;
const isId: Check = (value) => isName(value) && (value as string).length <= MAX_ID_LENGTH;
const oneOf =
  (...allowed: readonly unknown[]): Check =>
  (value) =>
    allowed.includes(value);
const between =
  (min: number, max: number): Check =>
  (value) =>
    typeof value === "number" && value >= min && value <= max;
const optional =
  (check: Check): Check =>
  (value) =>
    value === undefined || check(value);
const nullable =
  (check: Check): Check =>
  (value) =>
    value === undefined || value === null || check(value);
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
const months =
  (max: number): Check =>
  (value) =>
    listOf(between(0, max))(value) && (value as unknown[]).length <= 12;

const hoursOfAWeek = between(0, WEEK_HOURS);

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
      dimension: optional(oneOf(...DIMENSIONS)),
      rule: optional(oneOf("all", "any")),
      dueTime: optional(
        (value) =>
          typeof value === "string" && (value === "" || /^([01]\d|2[0-3]):[0-5]\d$/.test(value)),
      ),
      what: optional(isText),
      when: optional(isText),
    }),
  ),
  adherenceTargets: optional(months(100)),
  aims: optional(listOf(shaped({ key: isName, months: months(7) }))),
  budget: listOf(
    shaped({
      id: isName,
      label: isName,
      hours: hoursOfAWeek,
      kind: optional(oneOf("work", "life")),
      evidence: optional(isText),
      confirmed: optional(oneOf(true, false)),
      contextId: nullable(isText),
    }),
  ),
  minFreeHours: optional(hoursOfAWeek),
};
/** The lists whose entries are identities, on screen and in the stored rows. */
const IDENTITIES = { commitments: "id", budget: "id", aims: "key" } as const;

const unique = (values: readonly unknown[]): boolean => new Set(values).size === values.length;

/** The first thing that makes the plan unreadable, or null. */
const planProblem = (plan: unknown): string | null => {
  if (!shaped({})(plan)) return "plan";
  const given = plan as Record<string, unknown>;
  const wrong = Object.entries(PLAN_FIELDS).find(([field, check]) => !check(given[field]));
  if (wrong) return wrong[0];
  for (const [field, identity] of Object.entries(IDENTITIES)) {
    if (!unique(records(given[field]).map((item) => item[identity]))) return `${field}.${identity}`;
  }
  if (!records(given.budget).every(({ id }) => isId(id))) return "budget";
  const empty =
    !text(given.mission).trim() &&
    ["rules", "reviewQuestions"].every((field) =>
      strings(given[field]).every((line) => !line.trim()),
    ) &&
    ["commitments", "aims", "budget"].every((field) => records(given[field]).length === 0);
  return empty ? "plan" : null;
};

const isOwnKey: Check = (value) => typeof value === "string" && value.startsWith("custom_");

const principlesReadable = (value: unknown): boolean =>
  value === undefined ||
  (shaped({
    names: optional(
      (names) => shaped({})(names) && Object.values(names as object).every((name) => isName(name)),
    ),
    order: optional(listOf(isName)),
    hidden: optional(listOf(isName)),
    added: optional(listOf(shaped({ key: isOwnKey, label: isName }))),
  })(value) &&
    unique(records(record(value).added).map(({ key }) => key)));

const GOAL_FIELDS = shaped({
  id: isId,
  title: isName,
  measurementType: oneOf(...MEASUREMENTS),
  dimension: oneOf(...DIMENSIONS),
  description: optional(isText),
  unit: optional(isText),
  targetValue: nullable(Number.isFinite),
  startingValue: nullable(Number.isFinite),
  manualCurrentValue: nullable(Number.isFinite),
  cadenceTarget: nullable(Number.isFinite),
  direction: nullable(oneOf("increase", "decrease")),
  deadline: nullable((value) => typeof value === "string" && isRealDate(value)),
  cadencePeriod: nullable(oneOf("week", "month")),
  milestones: optional(listOf(isName)),
});

const WEEK_FIELDS = shaped({
  weekStartDate: isText,
  lineId: isText,
  plannedHours: nullable(hoursOfAWeek),
  promisedResult: optional(isText),
});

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
  const year = typeof raw.year === "number" || typeof raw.year === "string" ? String(raw.year) : "";
  if (
    raw.format !== YEAR_PLAN_FORMAT ||
    raw.version !== YEAR_PLAN_VERSION ||
    !/^\d{4}$/.test(year)
  ) {
    return { error: "format" };
  }

  if (!principlesReadable(raw.principles)) return { error: "principles" };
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
  const planned = plannedPrincipleKeys(plan);
  const unknown = [...planned].filter((key) => !known.has(key));
  if (unknown.length > 0) return { error: "keys", detail: unknown.join(", ") };
  // Like the editor, a file cannot leave a year with nothing to answer.
  const hidden = new Set<string>([
    ...yearListFor(settings.yearLists, year, settings.principles).principles.hidden,
    ...principles.hidden,
  ]);
  if ([...known].every((key) => hidden.has(key) && !planned.has(key as PrincipleKey))) {
    return { error: "principles" };
  }

  if (raw.goals !== undefined && !listOf(GOAL_FIELDS)(raw.goals)) return { error: "goals" };
  const goals = records(raw.goals);
  if (!unique(goals.map(({ id }) => id))) return { error: "goals" };

  // Only a work line has a weekly card to show and change its week.
  const lineIds = plan.budget.filter(({ kind }) => kind === "work").map(({ id }) => id);
  if (raw.weeks !== undefined && !listOf(WEEK_FIELDS)(raw.weeks)) return { error: "weeks" };
  const weeks = records(raw.weeks);
  // A week belongs to the year of its last day, whose plan it follows: it may start in December.
  const validWeek = (week: Record<string, unknown>) =>
    isSunday(text(week.weekStartDate)) &&
    addDays(text(week.weekStartDate), 6).slice(0, 4) === year &&
    lineIds.includes(text(week.lineId));
  const pairs = weeks.map((week) => `${week.weekStartDate}:${week.lineId}`);
  if (!weeks.every(validWeek) || !unique(pairs)) return { error: "weeks" };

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
  { onlyPlanned, now = new Date().toISOString() }: { onlyPlanned: boolean; now?: string },
): AppSettings => {
  const base = yearListFor(settings.yearLists, year, settings.principles);
  const planned = plannedPrincipleKeys(plan);
  const addedKeys = principles.added.map(({ key }) => key);
  // A definition the file does not change keeps its date; one without a date gets one.
  const added = principles.added.map((item) => {
    const held = base.principles.added.find(({ key }) => key === item.key);
    return held?.updatedAt && held.label === item.label
      ? held
      : { ...item, updatedAt: stampAfter(held?.updatedAt, now) };
  });
  const hidden = onlyPlanned
    ? [...new Set([...base.principles.hidden, ...principles.hidden])]
    : base.principles.hidden;
  return {
    ...settings,
    yearPlans: {
      ...settings.yearPlans,
      [year]: { ...plan, updatedAt: stampAfter(settings.yearPlans[year]?.updatedAt, now) },
    },
    yearLists: {
      ...settings.yearLists,
      [year]: {
        ...base,
        principlesUpdatedAt: stampAfter(base.principlesUpdatedAt, now),
        principles: {
          names: { ...base.principles.names, ...principles.names },
          added: [...base.principles.added.filter(({ key }) => !addedKeys.includes(key)), ...added],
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
