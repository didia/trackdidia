import { addDays, getWeekStartSunday, isSunday, isWednesday } from "../lib/date";
import { getPreviousMonthKey, isFirstSaturdayOfMonth } from "./monthly-review";

export type ReviewKind = "weekly" | "midWeek" | "monthly";

export interface ReviewReminder {
  kind: ReviewKind;
  /** Week start or month key of the period under review. */
  period: string;
  /** Stored when the person skips this one. */
  key: string;
  /** True on the ritual's own day, when it shows even without recorded days. */
  dueToday: boolean;
  /** Days that must hold at least one entry for a late reminder to be worth showing. */
  from: string;
  to: string;
}

const reminder = (
  kind: ReviewKind,
  period: string,
  dueToday: boolean,
  from: string,
  to: string,
): ReviewReminder => ({ kind, period, key: `${kind}:${period}`, dueToday, from, to });

/**
 * The reviews that could be asked for on a given day. A reminder starts on its ritual's day and
 * stays until that review is closed or skipped: the week until Saturday, the mid-week look until
 * the week ends, the month until the next one's first Saturday.
 */
export const candidateReviewReminders = (today: string): ReviewReminder[] => {
  const weekStart = getWeekStartSunday(today);
  const previousWeek = addDays(weekStart, -7);
  const result = [
    reminder("weekly", previousWeek, isSunday(today), previousWeek, addDays(previousWeek, 6)),
  ];
  if (today >= addDays(weekStart, 3)) {
    result.push(reminder("midWeek", weekStart, isWednesday(today), weekStart, today));
  }
  const day = Number(today.slice(8, 10));
  // A Saturday has fallen this month once the day of month exceeds the days since that Saturday.
  const daysSinceSaturday = (new Date(`${today}T12:00:00`).getDay() + 1) % 7;
  const firstSaturdayPassed = day > daysSinceSaturday;
  const monthKey = firstSaturdayPassed
    ? getPreviousMonthKey(today)
    : getPreviousMonthKey(`${getPreviousMonthKey(today)}-01`);
  result.push(
    reminder(
      "monthly",
      monthKey,
      isFirstSaturdayOfMonth(today),
      `${monthKey}-01`,
      `${monthKey}-31`,
    ),
  );
  return result;
};
