import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../app/app-context";
import { PageHeader } from "../components/PageHeader";
import { PersistedTextarea } from "../components/PersistedTextarea";
import { SectionCard } from "../components/SectionCard";
import { YearGrid } from "../components/YearGrid";
import type { AnnualGoal, AnnualGoalStatus, DailyEntry } from "../domain/types";
import { buildYearSummary, defaultReviewYear, type YearSummary } from "../domain/year-review";
import { getTodayDate } from "../lib/date";
import { formatDuration, formatPercent } from "../lib/format";

const STATUSES: AnnualGoalStatus[] = ["active", "achieved", "paused", "abandoned"];

/** Close one year and set up the next: figures, a decision per goal, one intention. */
export const YearReviewPage = () => {
  const { t } = useTranslation("goals");
  const { repository, settings, updateSettings } = useAppContext();
  const [year] = useState(() => defaultReviewYear(getTodayDate()));
  const [summary, setSummary] = useState<YearSummary | null>(null);
  const [goals, setGoals] = useState<AnnualGoal[]>([]);
  const [days, setDays] = useState<DailyEntry[]>([]);
  const next = year + 1;

  const load = useCallback(async () => {
    const [entries, completed, allGoals] = await Promise.all([
      repository.listDailyEntriesInRange(`${year}-01-01`, `${year}-12-31`),
      repository.listTasks({ includeCompleted: true, status: "completed" }),
      repository.listAnnualGoals(),
    ]);
    setSummary(buildYearSummary(year, entries, completed));
    setDays(entries);
    setGoals(allGoals);
  }, [repository, year]);

  useEffect(() => {
    void load();
  }, [load]);

  const decide = async (goal: AnnualGoal, status: AnnualGoalStatus) => {
    await repository.saveAnnualGoal({ ...goal, status });
    await load();
  };

  return (
    <div className="page">
      <PageHeader eyebrow={t("yearReview.eyebrow")} title={t("yearReview.title", { year })} />
      {summary ? (
        <SectionCard title={t("yearReview.figures")}>
          <div className="pomodoro-widget__summary">
            {[
              [t("yearReview.days"), summary.daysTracked],
              [t("yearReview.closed"), summary.daysClosed],
              [t("yearReview.tasks"), summary.tasksCompleted],
              [t("yearReview.focus"), summary.pomodoris],
              [t("yearReview.running"), formatDuration(summary.runningMinutes)],
              [
                t("yearReview.discipline"),
                summary.discipline === null ? t("format.none") : formatPercent(summary.discipline),
              ],
            ].map(([label, value]) => (
              <article key={label} className="status-card">
                <span>{label}</span>
                <strong>{value}</strong>
              </article>
            ))}
          </div>
        </SectionCard>
      ) : null}

      {days.length > 0 ? (
        <SectionCard title={t("yearReview.picture")} subtitle={t("yearReview.pictureHint")}>
          <YearGrid year={year} entries={days} />
        </SectionCard>
      ) : null}

      <SectionCard title={t("yearReview.goals")} subtitle={t("yearReview.goalsHint")}>
        {goals.length === 0 ? (
          <p className="empty-copy">{t("list.empty")}</p>
        ) : (
          <ul className="completed-list">
            {goals.map((goal) => (
              <li key={goal.id}>
                <span>{goal.title || t("card.untitled")}</span>
                <select
                  aria-label={t("yearReview.decisionAria", { title: goal.title })}
                  value={goal.status}
                  onChange={(event) => void decide(goal, event.target.value as AnnualGoalStatus)}
                >
                  {STATUSES.map((status) => (
                    <option key={status} value={status}>
                      {t(`yearReview.status.${status}`)}
                    </option>
                  ))}
                </select>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>

      <SectionCard title={t("yearReview.intention", { year: next })}>
        <label className="note-field">
          <span className="visually-hidden">{t("yearReview.intention", { year: next })}</span>
          <PersistedTextarea
            rows={3}
            savedValue={settings.yearIntentions[String(next)] ?? ""}
            placeholder={t("yearReview.intentionPlaceholder")}
            onPersist={(value) =>
              updateSettings((current) => ({
                ...current,
                yearIntentions: { ...current.yearIntentions, [String(next)]: value },
              }))
            }
          />
        </label>
      </SectionCard>
    </div>
  );
};
