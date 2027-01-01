import { createWeeklyCommitment } from "../../../../domain/commitments";
import type { WeeklyCommitment, WeeklyCommitmentPatch } from "../../../../domain/types";
import { buildWeekDates } from "../../../../domain/weekly-review";

export interface WeeklyCommitmentRow {
  week_start_date: string;
  line_id: string;
  fields_json: string;
  updated_at: string;
}
export const COLUMNS = "week_start_date, line_id, fields_json, updated_at";

export const fieldsOf = (row: WeeklyCommitmentRow | undefined): WeeklyCommitmentPatch =>
  row ? JSON.parse(row.fields_json) : {};

export const fromRow = (row: WeeklyCommitmentRow): WeeklyCommitment => ({
  ...createWeeklyCommitment(row.week_start_date, row.line_id),
  ...fieldsOf(row),
  updatedAt: row.updated_at,
});

/**
 * Only the fields somebody wrote are stored, and sync merges them one by one: a row created on two
 * laptops keeps what each of them wrote, and the other's untouched fields never clear it.
 */
export const toParams = (
  weekStartDate: string,
  lineId: string,
  fields: WeeklyCommitmentPatch,
  updatedAt: string,
): unknown[] => [buildWeekDates(weekStartDate), lineId, JSON.stringify(fields), updatedAt];
