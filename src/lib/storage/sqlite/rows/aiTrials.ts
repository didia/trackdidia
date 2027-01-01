import type { AiTrial } from "../../../../domain/types";
import { buildWeekDates } from "../../../../domain/weekly-review";

export interface AiTrialRow {
  id: string;
  week_start_date: string;
  category: string;
  estimated_minutes: number | null;
  hands_on_minutes: number | null;
  interruptions: number | null;
  elapsed_minutes: number | null;
  passed_review: number | null;
  created_at: string;
  updated_at: string;
}
export const COLUMNS =
  "id, week_start_date, category, estimated_minutes, hands_on_minutes, interruptions, elapsed_minutes, passed_review, created_at, updated_at";
export const fromRow = (row: AiTrialRow): AiTrial => ({
  id: row.id,
  weekStartDate: row.week_start_date,
  category: row.category,
  estimatedMinutes: row.estimated_minutes,
  handsOnMinutes: row.hands_on_minutes,
  interruptions: row.interruptions,
  elapsedMinutes: row.elapsed_minutes,
  passedReview: row.passed_review === null ? null : Boolean(row.passed_review),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});
export const toParams = (entity: AiTrial): unknown[] => [
  entity.id,
  buildWeekDates(entity.weekStartDate),
  entity.category,
  entity.estimatedMinutes,
  entity.handsOnMinutes,
  entity.interruptions,
  entity.elapsedMinutes,
  entity.passedReview === null ? null : Number(entity.passedReview),
  entity.createdAt,
  entity.updatedAt,
];
