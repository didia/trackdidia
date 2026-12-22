import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../app/app-context";
import { type DailyTruth, findDailyTruths } from "../domain/daily-truth";
import { addDays } from "../lib/date";
import { formatPercent } from "../lib/format";
import { hashString } from "../lib/hash";

const DAYS = 90;

/** One observation from the last three months, a different one each day. Silent without enough days. */
export const DailyTruthLine = ({ date }: { date: string }) => {
  const { t } = useTranslation("today");
  const { repository } = useAppContext();
  const [truth, setTruth] = useState<DailyTruth | null>(null);

  useEffect(() => {
    let cancelled = false;
    void repository
      .listDailyEntriesInRange(addDays(date, -DAYS), addDays(date, -1))
      .then((entries) => {
        const truths = findDailyTruths(entries);
        if (!cancelled) setTruth(truths[hashString(date) % truths.length] ?? null);
      });
    return () => {
      cancelled = true;
    };
  }, [date, repository]);

  return truth ? (
    <p className="daily-truth">
      {t("truth", {
        principle: truth.label,
        with: formatPercent(truth.withShare),
        without: formatPercent(truth.withoutShare),
      })}
    </p>
  ) : null;
};
