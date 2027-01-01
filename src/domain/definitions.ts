import i18n, { t } from "../i18n";
import { getTodayDate } from "../lib/date";
import { plannedPrincipleKeys, yearPlanFor } from "./commitments";
import type {
  ListSettings,
  MetricKey,
  PrincipleKey,
  PrincipleSettings,
  YearList,
  YearPlan,
} from "./types";

export interface MetricDefinition {
  key: MetricKey;
  label: string;
  unit?: string;
  step?: number;
  min?: number;
  max?: number;
  helper: string;
}

export interface PrincipleDefinition {
  key: PrincipleKey;
  label: string;
  helper: string;
  timing: "morning" | "evening" | "anytime";
}

const metric = (
  key: MetricKey,
  extras: Pick<MetricDefinition, "step" | "min" | "max">,
): MetricDefinition => ({
  key,
  label: t(`${key}.label`, { ns: "metrics" }),
  helper: t(`${key}.helper`, { ns: "metrics" }),
  unit: t(`${key}.unit`, { ns: "metrics" }),
  ...extras,
});

const principle = (
  key: PrincipleKey,
  timing: PrincipleDefinition["timing"],
): PrincipleDefinition => ({
  key,
  label: t(`${key}.label`, { ns: "principles" }),
  helper: t(`${key}.helper`, { ns: "principles" }),
  timing,
});

const builtInMetrics: readonly MetricDefinition[] = [
  metric("course", { step: 1, min: 0 }),
  metric("marche", { step: 1, min: 0 }),
  metric("depenseCalorique", { step: 1, min: 0 }),
  metric("pushups", { step: 1, min: 0 }),
  metric("qualiteSommeil", { step: 1, min: 0, max: 100 }),
  metric("tempsEcranTelephone", { step: 1, min: 0 }),
  metric("pomodoris", { step: 1, min: 0 }),
  metric("tachesDebut", { step: 1, min: 0 }),
  metric("tachesFin", { step: 1, min: 0 }),
  metric("tachesAjoutes", { step: 1, min: 0 }),
  metric("tachesRealises", { step: 1, min: 0 }),
];

const builtInPrinciples: readonly PrincipleDefinition[] = [
  principle("priereDuMatin", "morning"),
  principle("oxytocineDuMatin", "morning"),
  principle("avoirLuMesPrincipes", "morning"),
  principle("ecriture", "anytime"),
  principle("apprentissage", "anytime"),
  principle("managedSolitude", "anytime"),
  principle("respectDeVieCommeJesus", "anytime"),
  principle("retroJournalier", "evening"),
  principle("tempsDeQualiteAvecEnfants", "evening"),
  principle("priereDuSoir", "evening"),
  principle("attentionAMonEpouse", "evening"),
  principle("respectTrc", "evening"),
  principle("respectReveil", "morning"),
  principle("objectifsAtteints", "evening"),
];

/** The metrics tracked this year, in order. Changed only by `applyDefinitionSettings`. */
export const metricDefinitions: MetricDefinition[] = [...builtInMetrics];
/** The principles tracked this year, in order. Changed only by `applyDefinitionSettings`. */
export const principleDefinitions: PrincipleDefinition[] = [...builtInPrinciples];
/** Every principle of any year, tracked or not, for choices that name one. */
export const allPrincipleDefinitions: PrincipleDefinition[] = [...builtInPrinciples];

const defaultLabels = new Map<string, string>(
  [...builtInMetrics, ...builtInPrinciples].map(({ key, label }) => [key, label]),
);

/** Entries in the saved order; any the order does not name keep their place at the end. */
export const orderByKeys = <Key extends string, T extends { key: Key }>(
  definitions: readonly T[],
  order: readonly Key[],
): T[] => {
  const rank = (key: Key) => {
    const index = order.indexOf(key);
    return index === -1 ? order.length : index;
  };
  return [...definitions].sort((left, right) => rank(left.key) - rank(right.key));
};

const emptyList = <Key extends string>(): ListSettings<Key> => ({
  names: {},
  order: [],
  hidden: [],
  added: [],
});

let baseList: YearList = { principles: emptyList(), metrics: emptyList() };
let savedYears: Record<string, YearList> = {};
let savedPlans: Record<string, YearPlan> = {};
let currentYear = "";
let applied: readonly unknown[] = [];
const resolved = new Map<
  string,
  { principles: PrincipleDefinition[]; metrics: MetricDefinition[] }
>();

/** The list in force in a year: its own, else the closest earlier one, else the base. */
export const yearListFor = (
  years: Record<string, YearList>,
  year: string,
  base: PrincipleSettings | undefined,
): YearList => {
  const own = Object.keys(years)
    .filter((other) => other <= year)
    .sort()
    .pop();
  const fallback: YearList = {
    principles: { ...emptyList<PrincipleKey>(), ...base },
    metrics: emptyList(),
  };
  if (!own) {
    return fallback;
  }
  const { principles, metrics } = years[own];
  // Dates belong to the year that was written: a copy for a later year must not beat an edit of it.
  const { principlesUpdatedAt, metricsUpdatedAt } = own === year ? years[own] : fallback;
  // The definitions of a copy are undated for the same reason.
  const carried = <Key extends string>(list: ListSettings<Key>): ListSettings<Key> =>
    own === year ? list : { ...list, added: list.added.map(({ updatedAt, ...item }) => item) };
  return {
    principles: carried({ ...emptyList<PrincipleKey>(), ...principles }),
    metrics: carried({ ...emptyList<MetricKey>(), ...metrics }),
    // Kept, so that the next write of a list is dated after this one.
    ...(principlesUpdatedAt ? { principlesUpdatedAt } : {}),
    ...(metricsUpdatedAt ? { metricsUpdatedAt } : {}),
  };
};

const addedPrinciple = (item: { key: PrincipleKey; label: string }): PrincipleDefinition => ({
  key: item.key,
  label: item.label,
  helper: "",
  timing: "anytime",
});

const addedMetric = (item: { key: MetricKey; label: string; unit?: string }): MetricDefinition => ({
  key: item.key,
  label: item.label,
  helper: "",
  unit: item.unit,
  step: 1,
  min: 0,
});

/** Every entry a year's list knows, tracked or not, in its order. */
export const principlesInList = (list: YearList): PrincipleDefinition[] =>
  orderByKeys(
    [...builtInPrinciples, ...list.principles.added.map(addedPrinciple)],
    list.principles.order,
  ).map((definition) => ({
    ...definition,
    label:
      list.principles.names[definition.key] ??
      defaultLabels.get(definition.key) ??
      definition.label,
  }));

export const metricsInList = (list: YearList): MetricDefinition[] =>
  orderByKeys([...builtInMetrics, ...list.metrics.added.map(addedMetric)], list.metrics.order).map(
    (definition) => ({
      ...definition,
      label:
        list.metrics.names[definition.key] ?? defaultLabels.get(definition.key) ?? definition.label,
    }),
  );

/**
 * What the plan in force reads and this year's list does not know: a list made before the plan was
 * imported still asks about it.
 */
const plannedElsewhere = (year: string, known: PrincipleDefinition[]): PrincipleDefinition[] => {
  const listed = new Set(known.map(({ key }) => key));
  const defined = new Map(
    Object.keys(savedYears)
      .sort()
      .flatMap((other) => savedYears[other].principles?.added ?? [])
      .map((item) => [item.key, addedPrinciple(item)]),
  );
  return [...plannedPrincipleKeys(yearPlanFor(savedPlans, `${year}-01-01`))].flatMap((key) =>
    listed.has(key) ? [] : (defined.get(key) ?? []),
  );
};

const listsFor = (date: string | undefined) => {
  const year = date?.slice(0, 4) ?? currentYear;
  let found = resolved.get(year);
  if (!found) {
    const list = yearListFor(savedYears, year, baseList.principles);
    const all = principlesInList(list);
    found = {
      principles: [
        ...all.filter(({ key }) => !list.principles.hidden.includes(key)),
        ...plannedElsewhere(year, all),
      ],
      metrics: metricsInList(list).filter(({ key }) => !list.metrics.hidden.includes(key)),
    };
    resolved.set(year, found);
  }
  return found;
};

/** The principles tracked on a date, so editing this year's list never rescores another year. */
export const principlesFor = (date: string): readonly PrincipleDefinition[] =>
  listsFor(date).principles;

export const metricsFor = (date: string): readonly MetricDefinition[] => listsFor(date).metrics;

/**
 * The principles of a date that still carry their built-in name. One you renamed may now mean
 * something else, so nothing is assumed about it.
 */
export const builtInNamedPrinciples = (date: string): PrincipleKey[] =>
  principlesFor(date)
    .filter(({ key, label }) => defaultLabels.get(key) === label)
    .map(({ key }) => key);

/** Names, units and helpers are read through i18n in several screens. */
const publish = (
  namespace: "metrics" | "principles",
  definition: MetricDefinition | PrincipleDefinition,
) => {
  i18n.addResource("fr", namespace, `${definition.key}.label`, definition.label);
  if (definition.key.startsWith("custom_")) {
    i18n.addResource("fr", namespace, `${definition.key}.helper`, "");
    if ("unit" in definition && definition.unit) {
      i18n.addResource("fr", namespace, `${definition.key}.unit`, definition.unit);
    }
  }
};

/** Applies the chosen lists everywhere principles and metrics are listed or scored. */
export const applyDefinitionSettings = (
  principles: PrincipleSettings | undefined,
  years: Record<string, YearList> = {},
  today: string = getTodayDate(),
  plans: Record<string, YearPlan> = {},
): void => {
  const year = today.slice(0, 4);
  if (
    applied[0] === principles &&
    applied[1] === years &&
    applied[2] === year &&
    applied[3] === plans
  ) {
    return;
  }
  applied = [principles, years, year, plans];
  savedPlans = plans;
  baseList = {
    principles: { ...emptyList<PrincipleKey>(), ...principles },
    metrics: emptyList(),
  };
  savedYears = years;
  currentYear = year;
  resolved.clear();

  // Names follow this year's list; a key only another year knows keeps the name it has there.
  const current = yearListFor(years, year, principles);
  const everyList = [...Object.keys(years).map((key) => yearListFor(years, key, principles))];
  const union = <T extends { key: string }>(lists: T[][]): T[] => [
    ...new Map(lists.flat().map((item) => [item.key, item])).values(),
  ];
  const allPrinciples = union([...everyList.map(principlesInList), principlesInList(current)]);
  const allMetrics = union([...everyList.map(metricsInList), metricsInList(current)]);
  for (const definition of allPrinciples) publish("principles", definition);
  for (const definition of allMetrics) publish("metrics", definition);

  allPrincipleDefinitions.splice(0, allPrincipleDefinitions.length, ...allPrinciples);
  const now = listsFor(undefined);
  principleDefinitions.splice(0, principleDefinitions.length, ...now.principles);
  metricDefinitions.splice(0, metricDefinitions.length, ...now.metrics);
};

export const morningPrincipleKeys: PrincipleKey[] = [
  "respectReveil",
  "priereDuMatin",
  "oxytocineDuMatin",
  "avoirLuMesPrincipes",
  "ecriture",
  "apprentissage",
];

export const morningMetricKeys: MetricKey[] = ["qualiteSommeil", "pushups"];

export const eveningPrincipleKeys = principleDefinitions.map((definition) => definition.key);
