import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../app/app-context";
import { PageHeader } from "../components/PageHeader";
import { ListEditor } from "../components/ListEditor";
import { SectionCard } from "../components/SectionCard";
import { principleDefinitions } from "../domain/definitions";
import type { DailyEntry } from "../domain/types";
import { addDays, formatDateShort } from "../lib/date";
import { t as translate } from "../i18n";

const DAYS = 28;

/** Each principle over the last 28 days: one missed day does not erase the others. */
export const PrinciplesPage = () => {
  const { t } = useTranslation("history");
  const { repository, calendarDay } = useAppContext();
  const [entries, setEntries] = useState<DailyEntry[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    void repository
      .listDailyEntriesInRange(addDays(calendarDay, -(DAYS - 1)), calendarDay)
      .then((list) => {
        if (!cancelled) {
          setEntries(list);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [repository, calendarDay]);

  const byDate = new Map((entries ?? []).map((entry) => [entry.date, entry]));
  const dates = Array.from({ length: DAYS }, (_, index) => addDays(calendarDay, index - DAYS + 1));

  return (
    <div className="page">
      <PageHeader eyebrow={t("principlesPage.eyebrow")} title={t("principlesPage.title")} />
      <SectionCard title={t("principlesPage.window", { days: DAYS })}>
        {entries === null ? null : (
          <ul className="principle-history">
            {principleDefinitions.map(({ key }) => {
              const marks = dates.map((date) => byDate.get(date)?.principleChecks[key] ?? null);
              const kept = marks.filter((mark) => mark === true).length;
              const answered = marks.filter((mark) => mark !== null).length;
              return (
                <li key={key}>
                  <span>{translate(`${key}.label`, { ns: "principles" })}</span>
                  <span className="principle-history__dots" aria-hidden="true">
                    {marks.map((mark, index) => (
                      <i
                        key={dates[index]}
                        title={formatDateShort(dates[index])}
                        data-mark={mark === null ? "none" : mark ? "kept" : "missed"}
                      />
                    ))}
                  </span>
                  <strong>{t("principlesPage.kept", { kept, answered })}</strong>
                </li>
              );
            })}
          </ul>
        )}
        <p className="muted-copy">{t("principlesPage.legend")}</p>
        <ListEditor kind="principles" />
        <ListEditor kind="metrics" />
      </SectionCard>
    </div>
  );
};
