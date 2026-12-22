/** One week as the weekly review shows it. Pure. */
import { computeDisciplineScore, resolveMetricValue } from "../../../domain/daily-entry";
import type {
  DailyEntry,
  WeeklyReview,
  WeeklyReviewSummary,
  WeeklyRitualSectionKey,
} from "../../../domain/types";
import { localWeeklyScoreAxes, pomodoroTarget } from "../../../domain/weekly-review";

/**
 * The scores on screen, with what they rest on. An axis nothing was recorded for is `null` here
 * even where the screen shows 0 %, so a missing value is never presented as a zero.
 */
export const buildWeekScores = (summary: WeeklyReviewSummary, entries: DailyEntry[]) => {
  const recorded = (test: (entry: DailyEntry) => boolean) => entries.filter(test).length;
  const metricDays = (key: "qualiteSommeil" | "depenseCalorique" | "tempsEcranTelephone") =>
    recorded((entry) => resolveMetricValue(entry, key) !== null);
  const sleepDays = metricDays("qualiteSommeil");
  const calorieDays = metricDays("depenseCalorique");
  const screenDays = metricDays("tempsEcranTelephone");
  const trcDays = recorded((entry) => entry.principleChecks.respectTrc !== null);
  const principleDays = recorded((entry) =>
    Object.values(entry.principleChecks).some((value) => value !== null),
  );
  const nothing = sleepDays + calorieDays + screenDays + trcDays + principleDays === 0;
  const known = <T>(days: number, value: T): T | null => (days > 0 ? value : null);
  const taskDays = summary.tasksAddedTotal + summary.tasksCompletedTotal;

  return {
    weeklyScore:
      nothing && summary.pomodorisTotal === 0 && taskDays === 0 ? null : summary.weeklyScore,
    sleepQuality: known(sleepDays, summary.sleepQuality),
    respectTrc: known(trcDays, summary.respectTrc),
    phoneScreenTime: known(screenDays, summary.phoneScreenTime),
    pomodoros: { total: summary.pomodorisTotal, target: pomodoroTarget, score: summary.pomodoris },
    discipline: known(principleDays, summary.discipline),
    tasksCompletionRate: known(taskDays, summary.tasksCompletionRate),
    physicalActivity: known(calorieDays, summary.physicalActivity),
    rescueTimeGoalsScore: summary.rescueTimeGoalsScore,
    productivityPulse: summary.productivityPulse,
    coverage: {
      sleepDays,
      trcDays,
      screenTimeDays: screenDays,
      principleDays,
      calorieDays,
      localAxes: localWeeklyScoreAxes(summary).length,
    },
  };
};

export const buildWeekDays = (entries: DailyEntry[]) =>
  entries.map((entry) => ({
    date: entry.date,
    status: entry.status,
    sleepQuality: resolveMetricValue(entry, "qualiteSommeil"),
    pomodoros: resolveMetricValue(entry, "pomodoris"),
    tasksCompleted: resolveMetricValue(entry, "tachesRealises"),
    disciplineScore: Object.values(entry.principleChecks).some((value) => value !== null)
      ? computeDisciplineScore(entry)
      : null,
  }));

/** `written` when you wrote something, `draft` when only a suggestion waits, else `empty`. */
export const buildReviewSections = (review: WeeklyReview, draftSections: ReadonlySet<string>) =>
  (Object.keys(review.notes) as WeeklyRitualSectionKey[]).map((key) => ({
    key,
    state: review.notes[key].trim()
      ? ("written" as const)
      : draftSections.has(key)
        ? ("draft" as const)
        : ("empty" as const),
    checked: review.ritualChecklist[key],
  }));
