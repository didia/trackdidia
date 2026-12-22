import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { computeAnsweredDisciplineScore } from "../domain/daily-entry";
import type { DailyEntry } from "../domain/types";
import { addDays, formatDateShort, getWeekStartSunday } from "../lib/date";
import { formatPercent } from "../lib/format";

/** Every day of a year as a square, one column per week; days with a record open it. */
export const YearGrid = ({ year, entries }: { year: number; entries: DailyEntry[] }) => {
  const { t } = useTranslation("goals");
  const byDate = new Map(entries.map((entry) => [entry.date, entry]));
  const first = `${year}-01-01`;
  const last = `${year}-12-31`;
  const days: string[] = [];
  for (let date = getWeekStartSunday(first); date <= last; date = addDays(date, 1)) {
    days.push(date);
  }

  return (
    <div className="year-grid">
      {days.map((date) => {
        const entry = byDate.get(date);
        if (date < first) {
          return <span key={date} aria-hidden="true" />;
        }
        if (!entry) {
          return <span key={date} className="year-day" aria-hidden="true" />;
        }
        const score = computeAnsweredDisciplineScore(entry);
        const label =
          score === null
            ? formatDateShort(date)
            : t("yearReview.dayLabel", {
                date: formatDateShort(date),
                score: formatPercent(score),
              });
        return (
          <Link
            key={date}
            to={`/historique?date=${date}`}
            className="year-day history-day"
            data-level={score === null ? 0 : Math.max(1, Math.ceil(score * 4))}
            aria-label={label}
            title={label}
          />
        );
      })}
    </div>
  );
};
