import type {
  DailyEntry,
  PrincipleChecks,
  PrincipleDetail,
  PrincipleDetails,
  PrincipleKey,
} from "../../../../domain/types";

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

const decodePrinciples = (
  row: DailyEntryRow,
): Pick<DailyEntry, "principleChecks" | "principleDetails"> => {
  const stored: Record<string, unknown> = JSON.parse(row.principles_json);
  const details: PrincipleDetails = row.principle_details_json
    ? JSON.parse(row.principle_details_json)
    : {};
  const checks: Record<string, unknown> = {};
  for (const [key, answer] of Object.entries(stored)) {
    const skipped = answer === NOT_APPLICABLE;
    checks[key] = skipped ? null : answer;
    if (skipped) {
      details[key as PrincipleKey] = { ...details[key as PrincipleKey], notApplicable: true };
    }
  }
  return {
    principleChecks: checks as PrincipleChecks,
    ...(Object.keys(details).length > 0 ? { principleDetails: details } : {}),
  };
};

const encodePrinciples = (entity: DailyEntry): [answers: string, details: string] => {
  const answers: Record<string, unknown> = { ...entity.principleChecks };
  const details: Record<string, PrincipleDetail | null> = {};
  for (const [key, detail] of Object.entries(entity.principleDetails ?? {})) {
    if (!detail) {
      details[key] = null;
      continue;
    }
    const { notApplicable, ...notes } = detail;
    if (notApplicable) answers[key] = NOT_APPLICABLE;
    if (Object.keys(notes).length > 0) details[key] = notes;
  }
  return [JSON.stringify(answers), JSON.stringify(details)];
};

export const fromRow = (row: DailyEntryRow): DailyEntry => {
  return {
    date: row.date,
    status: row.status,
    metrics: JSON.parse(row.metrics_json),
    ...decodePrinciples(row),
    morningIntention: row.morning_intention ?? "",
    nightReflection: row.night_reflection ?? "",
    tomorrowFocus: row.tomorrow_focus ?? "",
    updatedAt: row.updated_at,
  };
};
export const toParams = (entity: DailyEntry): unknown[] => {
  const [answers, details] = encodePrinciples(entity);
  return [
    entity.date,
    entity.status,
    JSON.stringify(entity.metrics),
    answers,
    entity.morningIntention,
    entity.nightReflection,
    entity.tomorrowFocus,
    entity.updatedAt,
    details,
  ];
};
