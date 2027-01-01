import {
  createEmptyDailyEntry,
  normalizePrinciples,
  principleNotes,
} from "../../../../domain/daily-entry";
import type { DailyEntry, PrincipleChecks, PrincipleDetails } from "../../../../domain/types";

export interface DailyEntryRow {
  date: string;
  status: DailyEntry["status"];
  metrics_json: string;
  principles_json: string;
  morning_intention: string | null;
  night_reflection: string | null;
  tomorrow_focus: string | null;
  updated_at: string;
  principle_details_json: string;
}
export const COLUMNS =
  "date, status, metrics_json, principles_json, morning_intention, night_reflection, tomorrow_focus, updated_at, principle_details_json";

/**
 * "Not applicable" is stored as the answer itself, not beside it: one value per principle, so
 * laptops can never merge a day into both answered and not applicable.
 */
const NOT_APPLICABLE = "not_applicable";

/** Notes are stored flat, `<principle>.<note>`, so laptops merge each one on its own. */
const decodePrinciples = (
  row: DailyEntryRow,
): Pick<DailyEntry, "principleChecks" | "principleDetails"> => {
  const checks: Record<string, unknown> = { ...createEmptyDailyEntry(row.date).principleChecks };
  const details: Record<string, Record<string, unknown>> = {};
  const noted: Record<string, unknown> = JSON.parse(row.principle_details_json || "{}");
  for (const [path, value] of Object.entries(noted)) {
    const dot = path.lastIndexOf(".");
    const key = path.slice(0, dot);
    details[key] = { ...details[key], [path.slice(dot + 1)]: value };
  }
  const answers: Record<string, unknown> = JSON.parse(row.principles_json);
  for (const [key, answer] of Object.entries(answers)) {
    const skipped = answer === NOT_APPLICABLE;
    checks[key] = skipped ? null : answer;
    if (skipped) details[key] = { ...details[key], notApplicable: true };
  }
  return {
    principleChecks: checks as PrincipleChecks,
    ...(Object.keys(details).length > 0 ? { principleDetails: details as PrincipleDetails } : {}),
  };
};

const encodePrinciples = (
  entity: DailyEntry,
): { answers: Record<string, unknown>; notes: Record<string, unknown> } => {
  const { principleChecks, principleDetails } = normalizePrinciples(entity);
  const answers: Record<string, unknown> = { ...principleChecks };
  const notes: Record<string, unknown> = {};
  for (const [key, detail] of Object.entries(principleDetails ?? {})) {
    if (!detail) continue;
    if (detail.notApplicable) answers[key] = NOT_APPLICABLE;
    for (const [field, value] of Object.entries(principleNotes(detail))) {
      notes[`${key}.${field}`] = value;
    }
  }
  return { answers, notes };
};

/**
 * What a map column writes. A built-in blank goes only where the row already holds the key, so a
 * first save dates nothing nobody filled in and cannot blank what another laptop answered.
 */
const written = (values: object, storedJson: string | undefined, blanks: object): string => {
  const stored = new Set(Object.keys(JSON.parse(storedJson || "{}")));
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(values).filter(
        ([key, value]) => value !== null || stored.has(key) || !Object.hasOwn(blanks, key),
      ),
    ),
  );
};

export const fromRow = (row: DailyEntryRow): DailyEntry => {
  return {
    date: row.date,
    status: row.status,
    metrics: { ...createEmptyDailyEntry(row.date).metrics, ...JSON.parse(row.metrics_json) },
    ...decodePrinciples(row),
    morningIntention: row.morning_intention ?? "",
    nightReflection: row.night_reflection ?? "",
    tomorrowFocus: row.tomorrow_focus ?? "",
    updatedAt: row.updated_at,
  };
};
export const toParams = (
  entity: DailyEntry,
  stored?: Pick<DailyEntryRow, "metrics_json" | "principles_json">,
): unknown[] => {
  const { answers, notes } = encodePrinciples(entity);
  const blank = createEmptyDailyEntry(entity.date);
  return [
    entity.date,
    entity.status,
    written(entity.metrics, stored?.metrics_json, blank.metrics),
    written(answers, stored?.principles_json, blank.principleChecks),
    entity.morningIntention,
    entity.nightReflection,
    entity.tomorrowFocus,
    entity.updatedAt,
    JSON.stringify(notes),
  ];
};
