import type { WeeklyCommitment, WeeklyCommitmentPatch } from "../../../../domain/types";
import { buildWeekDates } from "../../../../domain/weekly-review";

export interface WeeklyCommitmentRow {
  week_start_date: string;
  line_id: string;
  planned_hours: number | null;
  actual_hours: number | null;
  promised_result: string;
  done: number | null;
  blocker: string;
  next_action: string;
  updated_at: string;
}
export const COLUMNS =
  "week_start_date, line_id, planned_hours, actual_hours, promised_result, done, blocker, next_action, updated_at";
export const PATCH_COLUMNS: Record<keyof WeeklyCommitmentPatch, string> = {
  plannedHours: "planned_hours",
  actualHours: "actual_hours",
  promisedResult: "promised_result",
  done: "done",
  blocker: "blocker",
  nextAction: "next_action",
};
export const fromRow = (row: WeeklyCommitmentRow): WeeklyCommitment => ({
  weekStartDate: row.week_start_date,
  lineId: row.line_id,
  plannedHours: row.planned_hours,
  actualHours: row.actual_hours,
  promisedResult: row.promised_result,
  done: row.done === null ? null : Boolean(row.done),
  blocker: row.blocker,
  nextAction: row.next_action,
  updatedAt: row.updated_at,
});
export const toParams = (entity: WeeklyCommitment): unknown[] => [
  buildWeekDates(entity.weekStartDate),
  entity.lineId,
  entity.plannedHours,
  entity.actualHours,
  entity.promisedResult,
  entity.done === null ? null : Number(entity.done),
  entity.blocker,
  entity.nextAction,
  entity.updatedAt,
];
