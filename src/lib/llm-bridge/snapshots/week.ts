/** One week as the weekly review shows it. Pure. */
import { computeDisciplineScore, resolveMetricValue } from "../../../domain/daily-entry";
import type {
  DailyEntry,
  MetricKey,
  WeeklyReview,
  WeeklyReviewSummary,
  WeeklyRitualSectionKey,
} from "../../../domain/types";
import { localWeeklyScoreAxes, pomodoroTarget } from "../../../domain/weekly-review";

const percent = (ratio: number | null): number | null =>
  ratio === null ? null : Math.round(ratio * 100);

/**
 * The scores on screen, with what they rest on, every one as a percentage. An axis nothing was
 * recorded for is `null` here even where the screen shows 0 %, so a missing value is never
 * presented as a zero. Without `principles`, nothing that says how they were answered is given,
 * the weekly score included since it averages them.
 */
export const buildWeekScores = (
  summary: WeeklyReviewSummary,
  entries: DailyEntry[],
  principles: boolean,
) => {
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
    ...(principles
      ? {
          weeklyScorePercent:
            nothing && summary.pomodorisTotal === 0 && taskDays === 0
              ? null
              : percent(summary.weeklyScore),
          respectTrcPercent: known(trcDays, summary.respectTrc),
          disciplinePercent: known(principleDays, summary.discipline),
        }
      : {}),
    sleepQualityPercent: known(sleepDays, summary.sleepQuality),
    phoneScreenTimePercent: known(screenDays, summary.phoneScreenTime),
    pomodoros: {
      total: summary.pomodorisTotal,
      target: pomodoroTarget,
      scorePercent: summary.pomodoris,
    },
    tasksCompletionRatePercent: known(summary.tasksAddedTotal, summary.tasksCompletionRate),
    physicalActivityPercent: known(calorieDays, summary.physicalActivity),
    rescueTimeGoalsScorePercent: percent(summary.rescueTimeGoalsScore),
    productivityPulse: summary.productivityPulse,
    coverage: {
      sleepDays,
      screenTimeDays: screenDays,
      calorieDays,
      ...(principles
        ? { trcDays, principleDays, localAxes: localWeeklyScoreAxes(summary).length }
        : {}),
    },
  };
};

/** A day to come is blank, as on the weekly review: only what was typed in is a value. */
export const buildWeekDays = (entries: DailyEntry[], today: string, principles: boolean) =>
  entries.map((entry) => {
    const upcoming = entry.date > today;
    const value = (key: MetricKey) =>
      upcoming ? entry.metrics[key] : resolveMetricValue(entry, key);
    const answered = Object.values(entry.principleChecks).some((check) => check !== null);
    return {
      date: entry.date,
      status: entry.status,
      ...(upcoming ? { upcoming: true as const } : {}),
      sleepQuality: value("qualiteSommeil"),
      pomodoros: value("pomodoris"),
      tasksCompleted: value("tachesRealises"),
      ...(principles
        ? { disciplineScorePercent: answered ? percent(computeDisciplineScore(entry)) : null }
        : {}),
    };
  });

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
