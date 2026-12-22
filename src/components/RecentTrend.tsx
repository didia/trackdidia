import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOptionalAppContext } from "../app/app-context";
import { resolveMetricValue } from "../domain/daily-entry";
import type { DailyEntry, MetricKey, PrincipleKey } from "../domain/types";
import { addDays } from "../lib/date";

export const TREND_DAYS = 14;

/** The 14 days ending on the entry's day; the entry on screen stands in for its stored copy. */
export const useRecentDays = (entry: DailyEntry): Array<DailyEntry | null> => {
  const repository = useOptionalAppContext()?.repository;
  const [stored, setStored] = useState<DailyEntry[]>([]);
  useEffect(() => {
    let cancelled = false;
    void repository
      ?.listDailyEntriesInRange(addDays(entry.date, 1 - TREND_DAYS), entry.date)
      .then((list) => {
        if (!cancelled) {
          setStored(list);
        }
      })
      // The trend is an extra: the form stays usable without it.
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [repository, entry.date]);

  const byDate = new Map(stored.map((day) => [day.date, day]));
  byDate.set(entry.date, entry);
  return Array.from(
    { length: TREND_DAYS },
    (_, index) => byDate.get(addDays(entry.date, index + 1 - TREND_DAYS)) ?? null,
  );
};

export const PrincipleTrend = ({
  days,
  principle,
}: {
  days: Array<DailyEntry | null>;
  principle: PrincipleKey;
}) => {
  const { t } = useTranslation("common");
  const marks = days.map((day) => day?.principleChecks[principle] ?? null);
  const kept = marks.filter((mark) => mark === true).length;
  const answered = marks.filter((mark) => mark !== null).length;
  // One answer is not a trend.
  if (answered < 2) {
    return null;
  }
  return (
    <span
      className="trend-dots"
      role="img"
      aria-label={t("trend.principle", { kept, answered, days: TREND_DAYS })}
      title={t("trend.principle", { kept, answered, days: TREND_DAYS })}
    >
      {marks.map((mark, index) => (
        <i
          // biome-ignore lint/suspicious/noArrayIndexKey: one fixed slot per day.
          key={index}
          data-mark={mark === null ? "none" : mark ? "kept" : "missed"}
        />
      ))}
    </span>
  );
};

const WIDTH = 84;
const HEIGHT = 20;

export const MetricTrend = ({
  days,
  metric,
}: {
  days: Array<DailyEntry | null>;
  metric: MetricKey;
}) => {
  const { t } = useTranslation("common");
  const points = days.flatMap((day, index) => {
    const value = day ? resolveMetricValue(day, metric) : null;
    return value == null ? [] : [{ index, value }];
  });
  if (points.length < 2) {
    return null;
  }
  const values = points.map((point) => point.value);
  const low = Math.min(...values);
  const span = Math.max(...values) - low;
  const path = points
    .map(({ index, value }) => {
      const x = (index / (TREND_DAYS - 1)) * WIDTH;
      const y = span === 0 ? HEIGHT / 2 : HEIGHT - 2 - ((value - low) / span) * (HEIGHT - 4);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const average = Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10);
  const label = t("trend.metric", {
    average: (average / 10).toLocaleString("fr-FR"),
    days: TREND_DAYS,
  });
  return (
    <svg className="trend-line" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={label}>
      <title>{label}</title>
      <polyline points={path} />
    </svg>
  );
};
