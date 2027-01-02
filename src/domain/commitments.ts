import { addDays } from "../lib/date";
import type {
  AiTrial,
  BudgetLine,
  Commitment,
  DailyEntry,
  PrincipleKey,
  Project,
  Task,
  WeeklyAim,
  WeeklyCommitment,
  WeeklyCommitmentPatch,
  YearPlan,
} from "./types";
import type { TimeEntry } from "./time-allocation/types";

export const WEEK_HOURS = 168;
export const DEFAULT_MIN_FREE_HOURS = 5;
/** Recorded days under which a habit is not called the least consistent one. */
export const MIN_RECORDED_FOR_RANKING = 3;

// --- Reading a plan ------------------------------------------------------------------------------

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const texts = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
const list = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
    : [];
const number = (value: unknown, min: number, max: number, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
/** Twelve values; a missing month repeats the one before it. */
const byMonth = (value: unknown, max: number): number[] => {
  const given = Array.isArray(value) ? value : [];
  const months: number[] = [];
  for (let index = 0; index < 12; index += 1) {
    months.push(number(given[index], 0, max, months[index - 1] ?? 0));
  }
  return months;
};

const DIMENSIONS = ["physique", "spirituelle", "sociale", "intellectuelle", "global"] as const;

/** Identities stay unique: the screens and the stored rows are keyed by them. */
const uniqueBy = <T>(items: T[], identity: (item: T) => string): T[] => [
  ...new Map(items.map((item) => [identity(item), item])).values(),
];

export const normalizeYearPlan = (value: unknown): YearPlan => {
  const plan = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return {
    mission: text(plan.mission),
    rules: texts(plan.rules),
    reviewQuestions: texts(plan.reviewQuestions),
    frictionTags: texts(plan.frictionTags),
    commitments: uniqueBy(list(plan.commitments), (item) => text(item.id))
      .map(
        (item): Commitment => ({
          id: text(item.id),
          label: text(item.label),
          dimension: DIMENSIONS.find((dimension) => dimension === item.dimension) ?? "global",
          what: text(item.what),
          when: text(item.when),
          dueTime: /^([01]\d|2[0-3]):[0-5]\d$/.test(text(item.dueTime)) ? text(item.dueTime) : "",
          keys: texts(item.keys) as PrincipleKey[],
          rule: item.rule === "any" ? "any" : "all",
          implies: texts(item.implies) as PrincipleKey[],
        }),
      )
      .filter((item) => item.id && item.label && item.keys.length > 0),
    adherenceTargets: byMonth(plan.adherenceTargets, 100),
    aims: uniqueBy(list(plan.aims), (item) => text(item.key))
      .map(
        (item): WeeklyAim => ({
          key: text(item.key) as PrincipleKey,
          months: byMonth(item.months, 7),
        }),
      )
      .filter((item) => item.key),
    budget: uniqueBy(list(plan.budget), (item) => text(item.id))
      .map(
        (item): BudgetLine => ({
          id: text(item.id),
          label: text(item.label),
          hours: number(item.hours, 0, WEEK_HOURS, 0),
          kind: item.kind === "life" ? "life" : "work",
          evidence: text(item.evidence),
          confirmed: item.confirmed === true,
          contextId: text(item.contextId) || null,
        }),
      )
      .filter((item) => item.id && item.label),
    minFreeHours: number(plan.minFreeHours, 0, WEEK_HOURS, DEFAULT_MIN_FREE_HOURS),
    ...(text(plan.updatedAt) ? { updatedAt: text(plan.updatedAt) } : {}),
  };
};

export const normalizeYearPlans = (value: unknown): Record<string, YearPlan> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value)
          .filter(([year]) => /^\d{4}$/.test(year))
          .map(([year, plan]) => [year, normalizeYearPlan(plan)]),
      )
    : {};

/** The plan in force on a date: its year's own, else the closest earlier one, as for the lists. */
export const yearPlanFor = (plans: Record<string, YearPlan>, date: string): YearPlan | null => {
  const year = Object.keys(plans)
    .filter((other) => other <= date.slice(0, 4))
    .sort()
    .pop();
  return year ? plans[year] : null;
};

/** The principles a plan asks about: the ones that may be marked as not applicable. */
export const plannedPrincipleKeys = (plan: YearPlan | null): Set<PrincipleKey> =>
  new Set([
    ...(plan?.commitments.flatMap(({ keys, implies }) => [...keys, ...implies]) ?? []),
    ...(plan?.aims.map(({ key }) => key) ?? []),
  ]);

/** The commitments that ask for a principle, directly or through `implies`, hidden or not. */
export const commitmentsReading = (plan: YearPlan | null, key: PrincipleKey): Commitment[] =>
  plan?.commitments.filter(({ keys, implies }) => keys.includes(key) || implies.includes(key)) ??
  [];

// --- One day -------------------------------------------------------------------------------------

/**
 * `unlogged`: due and without an answer, a gap. `upcoming`: without an answer, not due yet.
 * Neither is a miss: only an explicit "no" is.
 */
export type CommitmentStatus = "done" | "missed" | "not_applicable" | "unlogged" | "upcoming";

/** The local moment a day is judged at. */
export interface Clock {
  date: string;
  /** `HH:mm`. */
  time: string;
}

export const isNotApplicable = (entry: DailyEntry, key: PrincipleKey): boolean =>
  entry.principleDetails?.[key]?.notApplicable === true;

export const commitmentStatus = (
  commitment: Commitment,
  entry: DailyEntry | null,
  date: string,
  now: Clock,
): CommitmentStatus => {
  const keys = entry
    ? commitment.keys.filter((key) => !isNotApplicable(entry, key))
    : commitment.keys;
  if (keys.length === 0) return "not_applicable";
  const answers = keys.map((key) => entry?.principleChecks[key] ?? null);
  if (commitment.rule === "any") {
    if (answers.includes(true)) return "done";
    if (answers.every((answer) => answer === false)) return "missed";
  } else {
    if (answers.includes(false)) return "missed";
    if (answers.every((answer) => answer === true)) return "done";
  }
  const pending =
    date > now.date ||
    (date === now.date && (!commitment.dueTime || now.time < commitment.dueTime));
  return pending ? "upcoming" : "unlogged";
};

export type Tally = Record<CommitmentStatus, number>;

export const tally = (statuses: readonly CommitmentStatus[]): Tally => {
  const counts: Tally = { done: 0, missed: 0, not_applicable: 0, unlogged: 0, upcoming: 0 };
  for (const status of statuses) counts[status] += 1;
  return counts;
};

/** Done ÷ (done + missed); null without a recorded decision, never zero. */
export const adherenceOf = ({ done, missed }: Tally): number | null =>
  done + missed === 0 ? null : done / (done + missed);

/** Recorded ÷ applicable and due; null when nothing is due yet. */
export const coverageOf = ({ done, missed, unlogged }: Tally): number | null =>
  done + missed + unlogged === 0 ? null : (done + missed) / (done + missed + unlogged);

/** With a gap, or something still to come, the figure may change: it is never a full success. */
export const isProvisional = ({ unlogged, upcoming }: Tally): boolean => unlogged + upcoming > 0;

// --- A period ------------------------------------------------------------------------------------

export interface CommitmentDay {
  date: string;
  status: CommitmentStatus;
}

export interface CommitmentRow {
  commitment: Commitment;
  days: CommitmentDay[];
  tally: Tally;
  /** Misses followed by a recorded decision, and how many of those were a return. */
  recovery: { opportunities: number; recovered: number };
}

export interface CommitmentPeriod {
  rows: CommitmentRow[];
  /** All decisions of the period together: daily percentages are never averaged. */
  total: Tally;
  recovery: { opportunities: number; recovered: number };
  /** The least kept habit, or null while too little is recorded or none was missed. */
  leastConsistent: Commitment | null;
}

const recoveryOf = (days: readonly CommitmentDay[]) => {
  const recorded = days.filter(({ status }) => status === "done" || status === "missed");
  let opportunities = 0;
  let recovered = 0;
  for (let index = 0; index + 1 < recorded.length; index += 1) {
    if (recorded[index].status !== "missed") continue;
    opportunities += 1;
    if (recorded[index + 1].status === "done") recovered += 1;
  }
  return { opportunities, recovered };
};

/** Days without a plan (before the first planned year) are left out. */
export const buildCommitmentPeriod = (
  plans: Record<string, YearPlan>,
  entries: readonly DailyEntry[],
  dates: readonly string[],
  now: Clock,
): CommitmentPeriod => {
  const byDate = new Map(entries.map((entry) => [entry.date, entry]));
  const byId = new Map<string, { commitment: Commitment; days: CommitmentDay[] }>();
  for (const date of dates) {
    for (const commitment of yearPlanFor(plans, date)?.commitments ?? []) {
      const row = byId.get(commitment.id) ?? { commitment, days: [] };
      row.commitment = commitment;
      row.days.push({
        date,
        status: commitmentStatus(commitment, byDate.get(date) ?? null, date, now),
      });
      byId.set(commitment.id, row);
    }
  }
  const rows = [...byId.values()].map(({ commitment, days }) => ({
    commitment,
    days,
    tally: tally(days.map(({ status }) => status)),
    recovery: recoveryOf(days),
  }));
  const ranked = rows
    .filter((row) => row.tally.done + row.tally.missed >= MIN_RECORDED_FOR_RANKING)
    .filter((row) => row.tally.missed > 0)
    .sort((left, right) => (adherenceOf(left.tally) ?? 1) - (adherenceOf(right.tally) ?? 1));
  return {
    rows,
    total: tally(rows.flatMap((row) => row.days.map(({ status }) => status))),
    recovery: rows.reduce(
      (sum, { recovery }) => ({
        opportunities: sum.opportunities + recovery.opportunities,
        recovered: sum.recovered + recovery.recovered,
      }),
      { opportunities: 0, recovered: 0 },
    ),
    leastConsistent: ranked[0]?.commitment ?? null,
  };
};

/**
 * Recorded misses in a row, ending on the last day given. A day that did not apply is skipped, and
 * so is a last day still without an answer; any other gap ends the count, since it is unknown.
 */
export const consecutiveMisses = (days: readonly CommitmentDay[]): number => {
  let misses = 0;
  for (let index = days.length - 1; index >= 0; index -= 1) {
    const { status } = days[index];
    if (status === "missed") misses += 1;
    else if (status === "not_applicable") continue;
    else if (index === days.length - 1 && status !== "done") continue;
    else break;
  }
  return misses;
};

/** Where to start again: the first commitment still open today, else tomorrow's first one. */
export const nextOpportunity = (
  rows: ReadonlyArray<{ commitment: Commitment; status: CommitmentStatus }>,
): { commitment: Commitment; day: "today" | "tomorrow" } | null => {
  const open = rows.find(({ status }) => status === "upcoming" || status === "unlogged");
  if (open) return { commitment: open.commitment, day: "today" };
  return rows[0] ? { commitment: rows[0].commitment, day: "tomorrow" } : null;
};

/** The adherence aimed at on a date, as a ratio. */
export const adherenceTargetFor = (
  plans: Record<string, YearPlan>,
  date: string,
): number | null => {
  const plan = yearPlanFor(plans, date);
  return plan ? plan.adherenceTargets[Number(date.slice(5, 7)) - 1] / 100 : null;
};

// --- Weekly aims ---------------------------------------------------------------------------------

export const weekDates = (weekStart: string): string[] =>
  Array.from({ length: 7 }, (_, index) => addDays(weekStart, index));

export interface AimProgress {
  key: PrincipleKey;
  count: number;
  target: number;
}

/**
 * The aim follows the month of the week's first planned day, and is never more than the days it
 * could apply to: a partial week, or days marked as not applicable, lower it.
 */
export const buildAims = (
  plans: Record<string, YearPlan>,
  entries: readonly DailyEntry[],
  weekStart: string,
): AimProgress[] => {
  const dates = weekDates(weekStart).filter((date) => yearPlanFor(plans, date));
  if (dates.length === 0) return [];
  const byDate = new Map(entries.map((entry) => [entry.date, entry]));
  const month = Number(dates[0].slice(5, 7)) - 1;
  return (yearPlanFor(plans, dates[0])?.aims ?? []).map(({ key, months }) => {
    const eligible = dates.filter((date) => {
      const entry = byDate.get(date);
      return !entry || !isNotApplicable(entry, key);
    });
    return {
      key,
      count: eligible.filter((date) => byDate.get(date)?.principleChecks[key] === true).length,
      target: Math.min(months[month], eligible.length),
    };
  });
};

// --- The week's hours ----------------------------------------------------------------------------

const round = (hours: number): number => Math.round(hours * 100) / 100;

/** Only a work line has weeks of its own; what a line held before it became `life` is ignored. */
export const plannedHoursOf = (line: BudgetLine, row: WeeklyCommitment | undefined): number =>
  (line.kind === "work" ? row?.plannedHours : null) ?? line.hours;

export interface BudgetSummary {
  work: number;
  life: number;
  committed: number;
  free: number;
  overloaded: boolean;
  /** Work hours still to be confirmed in the plan. */
  proposed: number;
}

export const summarizeBudget = (
  plan: YearPlan,
  rows: readonly WeeklyCommitment[] = [],
): BudgetSummary => {
  const byLine = new Map(rows.map((row) => [row.lineId, row]));
  const sum = (lines: BudgetLine[]) =>
    round(lines.reduce((total, line) => total + plannedHoursOf(line, byLine.get(line.id)), 0));
  const work = sum(plan.budget.filter(({ kind }) => kind === "work"));
  const life = sum(plan.budget.filter(({ kind }) => kind === "life"));
  const committed = round(work + life);
  const free = round(WEEK_HOURS - committed);
  return {
    work,
    life,
    committed,
    free,
    overloaded: free < plan.minFreeHours,
    proposed: sum(plan.budget.filter(({ kind, confirmed }) => kind === "work" && !confirmed)),
  };
};

/** The fields of a new week row that say something; the rest is left unwritten. */
export const writtenWeekFields = (row: WeeklyCommitment): WeeklyCommitmentPatch => {
  const { weekStartDate, lineId, updatedAt, ...fields } = row;
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== null && value !== ""),
  );
};

export const createWeeklyCommitment = (
  weekStartDate: string,
  lineId: string,
): WeeklyCommitment => ({
  weekStartDate,
  lineId,
  plannedHours: null,
  actualHours: null,
  promisedResult: "",
  done: null,
  blocker: "",
  nextAction: "",
  updatedAt: "",
});

/** Confirmed time of the week by line, through the context of the entry's task or project. */
export const measuredHours = (
  lines: readonly BudgetLine[],
  entries: readonly TimeEntry[],
  tasks: readonly Pick<Task, "id" | "contextIds">[],
  projects: readonly Pick<Project, "id" | "contextIds">[],
): Record<string, number> => {
  const contextsOf = new Map<string, string[]>(
    [...tasks, ...projects].map(({ id, contextIds }) => [id, contextIds]),
  );
  const hours: Record<string, number> = {};
  for (const entry of entries) {
    if (entry.kind !== "work") continue;
    const contexts = [entry.taskId, entry.projectId].flatMap((id) =>
      id ? (contextsOf.get(id) ?? []) : [],
    );
    // One line per entry, so that the same hour is never counted twice.
    const line = lines.find(
      ({ kind, contextId }) => kind === "work" && contextId && contexts.includes(contextId),
    );
    if (!line) continue;
    hours[line.id] =
      (hours[line.id] ?? 0) + (Date.parse(entry.endAt) - Date.parse(entry.startAt)) / 3_600_000;
  }
  return Object.fromEntries(Object.entries(hours).map(([id, value]) => [id, round(value)]));
};

// --- AI-assisted tasks ---------------------------------------------------------------------------

/** Attention saved, negative results kept. Unattended running time is never part of it. */
export const savedMinutes = ({
  estimatedMinutes,
  handsOnMinutes,
}: Pick<AiTrial, "estimatedMinutes" | "handsOnMinutes">): number | null =>
  estimatedMinutes === null || handsOnMinutes === null ? null : estimatedMinutes - handsOnMinutes;

export const summarizeAiTrials = (trials: readonly AiTrial[]) => {
  const measured = trials.flatMap((trial) => savedMinutes(trial) ?? []);
  const reviewed = trials.filter(({ passedReview }) => passedReview !== null);
  return {
    count: trials.length,
    measured: measured.length,
    savedMinutes: measured.reduce((sum, minutes) => sum + minutes, 0),
    passed: reviewed.filter(({ passedReview }) => passedReview).length,
    reviewed: reviewed.length,
  };
};

/** A write date later than the one it replaces, even on a laptop whose clock is behind. */
export const stampAfter = (previous: string | undefined, now = new Date().toISOString()) => {
  const before = previous ? Date.parse(previous) : Number.NaN;
  return Number.isNaN(before) || before < Date.parse(now)
    ? now
    : new Date(before + 1).toISOString();
};
