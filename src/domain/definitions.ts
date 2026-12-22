import i18n, { t } from "../i18n";
import type { MetricKey, PrincipleKey, PrincipleSettings } from "./types";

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

export const metricDefinitions: MetricDefinition[] = [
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

export const allPrincipleDefinitions: readonly PrincipleDefinition[] = [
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

/** The tracked principles, in the chosen order. Changed only by `applyPrincipleSettings`. */
export const principleDefinitions: PrincipleDefinition[] = [...allPrincipleDefinitions];

const defaultLabels = new Map(allPrincipleDefinitions.map(({ key, label }) => [key, label]));

/** Principles in the saved order; any the order does not name keep their place at the end. */
export const orderPrinciples = <T extends { key: PrincipleKey }>(
  definitions: readonly T[],
  order: readonly PrincipleKey[],
): T[] => {
  const rank = (key: PrincipleKey) => {
    const index = order.indexOf(key);
    return index === -1 ? order.length : index;
  };
  return [...definitions].sort((left, right) => rank(left.key) - rank(right.key));
};

/** Applies the chosen names, order and hidden set everywhere principles are listed or scored. */
export const applyPrincipleSettings = (settings: PrincipleSettings | undefined): void => {
  for (const definition of allPrincipleDefinitions) {
    const label = settings?.names[definition.key] ?? defaultLabels.get(definition.key) ?? "";
    if (definition.label !== label) {
      definition.label = label;
      i18n.addResource("fr", "principles", `${definition.key}.label`, label);
    }
  }
  const tracked = orderPrinciples(allPrincipleDefinitions, settings?.order ?? []).filter(
    ({ key }) => !settings?.hidden.includes(key),
  );
  principleDefinitions.splice(0, principleDefinitions.length, ...tracked);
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
