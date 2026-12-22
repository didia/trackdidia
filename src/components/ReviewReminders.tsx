import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useAppContext } from "../app/app-context";
import { candidateReviewReminders, type ReviewReminder } from "../domain/review-reminders";
import type { AppRepository } from "../lib/storage/repository";
import { SectionCard } from "./SectionCard";

const isDone = async (repository: AppRepository, item: ReviewReminder): Promise<boolean> => {
  if (item.kind === "weekly") {
    return (await repository.getWeeklyReview(item.period))?.status === "closed";
  }
  if (item.kind === "midWeek") {
    return Boolean((await repository.getMidWeekDecisions(item.period))?.decisions.trim());
  }
  return (await repository.getMonthlyReview(item.period))?.status === "closed";
};

const isPending = async (repository: AppRepository, item: ReviewReminder): Promise<boolean> => {
  if (await isDone(repository, item)) {
    return false;
  }
  return item.dueToday || (await repository.listDailyEntriesInRange(item.from, item.to)).length > 0;
};

const copyKeys = { weekly: "sunday", midWeek: "wednesday", monthly: "monthly" } as const;

/** Rituals waiting to be done, each until it is closed or skipped. */
export const ReviewReminders = ({ date }: { date: string }) => {
  const { t } = useTranslation("today");
  const { repository, settings, updateSettings } = useAppContext();
  const [pending, setPending] = useState<ReviewReminder[]>([]);
  const skipped = settings.skippedReviews;

  useEffect(() => {
    let cancelled = false;
    const candidates = candidateReviewReminders(date).filter((item) => !skipped.includes(item.key));
    void Promise.all(candidates.map((item) => isPending(repository, item))).then((flags) => {
      if (!cancelled) {
        setPending(candidates.filter((_, index) => flags[index]));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [date, repository, skipped]);

  return pending.map((item) => {
    const copy = copyKeys[item.kind];
    return (
      <SectionCard key={item.key} title={t(`${copy}.title`)} subtitle={t(`${copy}.subtitle`)}>
        <p className="empty-copy">{t(`${copy}.body`)}</p>
        <div className="section-actions">
          {item.kind === "weekly" ? (
            <Link className="button button--primary" to={`/semaine?date=${item.period}`}>
              {t("sunday.openWeekly")}
            </Link>
          ) : item.kind === "midWeek" ? (
            <Link className="button button--primary" to="/mi-semaine">
              {t("wednesday.openMidWeek")}
            </Link>
          ) : (
            <>
              <Link className="button button--primary" to={`/mois?month=${item.period}`}>
                {t("monthly.openMonthly")}
              </Link>
              <Link className="button" to="/objectifs-annuels">
                {t("monthly.openGoals")}
              </Link>
            </>
          )}
          <button
            type="button"
            className="button button--ghost"
            onClick={() => {
              setPending((current) => current.filter((other) => other.key !== item.key));
              void updateSettings((current) => ({
                ...current,
                skippedReviews: [...current.skippedReviews, item.key].slice(-24),
              }));
            }}
          >
            {t("reminder.skip")}
          </button>
        </div>
      </SectionCard>
    );
  });
};
