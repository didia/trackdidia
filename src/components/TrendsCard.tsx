import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../app/app-context";
import {
  buildTrends,
  type TrendKey,
  type TrendPoint,
  type Trends,
  trendsStartDate,
} from "../domain/trends";
import { formatDateShort } from "../lib/date";
import { formatDuration, formatPercent } from "../lib/format";
import { SectionCard } from "./SectionCard";

const WIDTH = 200;
const HEIGHT = 48;
const PAD = 5;

const keys: TrendKey[] = ["sleep", "screen", "focus", "discipline"];

/** One line per measure; a week without data leaves a gap. */
const Sparkline = ({
  points,
  describe,
}: {
  points: TrendPoint[];
  describe: (point: TrendPoint) => string;
}) => {
  const max = Math.max(...points.map((point) => point.value ?? 0), 0) || 1;
  const x = (index: number) => PAD + (index * (WIDTH - 2 * PAD)) / (points.length - 1);
  const y = (value: number) => HEIGHT - PAD - (value / max) * (HEIGHT - 2 * PAD);
  const path = points
    .map((point, index) => {
      if (point.value === null) return "";
      const starts = index === 0 || points[index - 1].value === null;
      return `${starts ? "M" : "L"}${x(index)},${y(point.value)}`;
    })
    .join("");

  return (
    <svg className="sparkline" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} aria-hidden="true">
      <line className="sparkline__base" x1={PAD} x2={WIDTH - PAD} y1={y(0)} y2={y(0)} />
      <path className="sparkline__line" d={path} />
      {points.map((point, index) =>
        point.value === null ? null : (
          <g key={point.weekStartDate}>
            <circle className="sparkline__dot" cx={x(index)} cy={y(point.value)} r={3} />
            {/* A target larger than the dot, carrying the value on hover. */}
            <circle className="sparkline__hit" cx={x(index)} cy={y(point.value)} r={11}>
              <title>{describe(point)}</title>
            </circle>
          </g>
        ),
      )}
    </svg>
  );
};

export const TrendsCard = ({ endDate }: { endDate: string }) => {
  const { t } = useTranslation("reviews");
  const { repository } = useAppContext();
  const [trends, setTrends] = useState<Trends | null>(null);

  useEffect(() => {
    let cancelled = false;
    void repository.listDailyEntriesInRange(trendsStartDate(endDate), endDate).then((entries) => {
      if (!cancelled) setTrends(buildTrends(entries, endDate));
    });
    return () => {
      cancelled = true;
    };
  }, [endDate, repository]);

  // Nothing measured, nothing to draw.
  if (!trends || keys.every((key) => trends[key].every((point) => point.value === null))) {
    return null;
  }

  const format = (key: TrendKey, value: number | null): string => {
    if (value === null) return t("trends.none");
    if (key === "screen") return formatDuration(Math.round(value));
    if (key === "discipline") return formatPercent(value);
    return String(Math.round(value));
  };

  return (
    <SectionCard title={t("trends.title")} subtitle={t("trends.subtitle")}>
      <div className="trend-grid">
        {keys.map((key) => (
          <figure key={key} className="trend">
            <figcaption>
              <span>{t(`trends.${key}`)}</span>
              <strong>{format(key, trends[key][trends[key].length - 1].value)}</strong>
            </figcaption>
            <Sparkline
              points={trends[key]}
              describe={(point) =>
                t("trends.point", {
                  date: formatDateShort(point.weekStartDate),
                  value: format(key, point.value),
                })
              }
            />
          </figure>
        ))}
      </div>
      <table className="visually-hidden">
        <caption>{t("trends.title")}</caption>
        <thead>
          <tr>
            <th scope="col">{t("trends.week")}</th>
            {keys.map((key) => (
              <th key={key} scope="col">
                {t(`trends.${key}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {trends.sleep.map((point, index) => (
            <tr key={point.weekStartDate}>
              <th scope="row">{formatDateShort(point.weekStartDate)}</th>
              {keys.map((key) => (
                <td key={key}>{format(key, trends[key][index].value)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </SectionCard>
  );
};
