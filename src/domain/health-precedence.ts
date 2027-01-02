/**
 * Settings-level view of the per-metric merge preferences: the metrics Oura and Google Health
 * both report are edited in five groups, each with one primary source (the other becomes the
 * fallback). Weight has a single source, so there is nothing to choose. Pure, no I/O; the
 * merge formulas themselves stay in `health.ts`.
 */
import {
  DEFAULT_HEALTH_MERGE_PREFERENCES,
  defaultHealthMergePreferences,
  normalizeHealthMergePreferences,
  type HealthMergePreferences,
  type HealthMetric,
  type HealthSource,
} from "./health";

/** The sources a group can be given to. */
export const HEALTH_PRECEDENCE_SOURCES = [
  "oura",
  "google_health",
] as const satisfies readonly HealthSource[];

export const HEALTH_PRECEDENCE_GROUP_IDS = [
  "sleepBasics",
  "sleepDetail",
  "recovery",
  "steps",
  "calories",
] as const;
export type HealthPrecedenceGroupId = (typeof HEALTH_PRECEDENCE_GROUP_IDS)[number];

export const HEALTH_PRECEDENCE_GROUPS: Readonly<
  Record<HealthPrecedenceGroupId, readonly HealthMetric[]>
> = {
  sleepBasics: ["sleepDuration", "sleepTiming"],
  sleepDetail: ["sleepStages", "sleepScore"],
  recovery: ["readinessScore", "hrv", "restingHeartRate"],
  steps: ["steps"],
  calories: ["activeCalories", "totalCalories"],
};

/**
 * The primary source of a group, or `null` when its metrics do not agree (a hand-edited or older
 * stored order). The editor shows `null` as "custom order" and leaves it alone until the user picks.
 */
export const getGroupPrimarySource = (
  preferences: HealthMergePreferences,
  group: HealthPrecedenceGroupId,
): HealthSource | null => {
  const firsts = new Set(
    HEALTH_PRECEDENCE_GROUPS[group].map((metric) => preferences[metric][0] ?? null),
  );
  if (firsts.size !== 1) return null;
  const [only] = [...firsts];
  return only ?? null;
};

/** Makes `primary` first for every metric of the group; the other source follows as fallback. */
export const setGroupPrimarySource = (
  preferences: HealthMergePreferences,
  group: HealthPrecedenceGroupId,
  primary: HealthSource,
): HealthMergePreferences => {
  const order = [primary, ...HEALTH_PRECEDENCE_SOURCES.filter((source) => source !== primary)];
  const next: Record<string, HealthSource[]> = { ...preferences };
  for (const metric of HEALTH_PRECEDENCE_GROUPS[group]) next[metric] = [...order];
  return normalizeHealthMergePreferences(next);
};

/** The default primary source of a group (`null` if the defaults themselves ever disagree). */
export const getDefaultGroupPrimarySource = (group: HealthPrecedenceGroupId): HealthSource | null =>
  getGroupPrimarySource(defaultHealthMergePreferences(), group);

export const areHealthMergePreferencesDefault = (preferences: HealthMergePreferences): boolean =>
  (Object.keys(DEFAULT_HEALTH_MERGE_PREFERENCES) as HealthMetric[]).every(
    (metric) =>
      preferences[metric].length === DEFAULT_HEALTH_MERGE_PREFERENCES[metric].length &&
      preferences[metric].every(
        (source, index) => source === DEFAULT_HEALTH_MERGE_PREFERENCES[metric][index],
      ),
  );
