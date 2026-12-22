import { hasScreenTimeData } from "./weekly-review";
import type { WeeklyReviewSummary } from "./types";

export type ScorecardAxis =
  | "sleep"
  | "respectTrc"
  | "screenTime"
  | "focusTime"
  | "physicalActivity"
  | "discipline"
  | "completionRate";

export interface ScorecardScore {
  /** Percent of target, or null when nothing was measured. */
  score: number | null;
  /** Points gained or lost since the week before; null when either week has nothing. */
  change: number | null;
}

const localScores = (summary: WeeklyReviewSummary): Record<ScorecardAxis, number | null> => {
  const tracked = summary.sleepAverage > 0 || summary.disciplineAverage > 0;
  return {
    sleep: summary.sleepAverage > 0 ? summary.sleepQuality : null,
    respectTrc: tracked ? summary.respectTrc : null,
    screenTime: hasScreenTimeData(summary) ? summary.phoneScreenTime : null,
    focusTime: summary.pomodorisTotal > 0 ? summary.pomodoris : null,
    physicalActivity: summary.calorieAverage > 0 ? summary.physicalActivity : null,
    discipline: summary.disciplineAverage > 0 ? summary.discipline : null,
    completionRate:
      summary.tasksAddedTotal + summary.tasksCompletedTotal > 0
        ? summary.tasksCompletionRate
        : null,
  };
};

export const buildWeeklyScorecard = (
  current: WeeklyReviewSummary,
  previous: WeeklyReviewSummary | null,
): Record<ScorecardAxis, ScorecardScore> => {
  const now = localScores(current);
  const before = previous ? localScores(previous) : null;
  return Object.fromEntries(
    (Object.keys(now) as ScorecardAxis[]).map((axis) => {
      const score = now[axis];
      const earlier = before?.[axis] ?? null;
      const change =
        score === null || earlier === null ? null : Math.round(score) - Math.round(earlier);
      return [axis, { score, change }];
    }),
  ) as Record<ScorecardAxis, ScorecardScore>;
};
