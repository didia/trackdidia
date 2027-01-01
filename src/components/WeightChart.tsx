import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { WeightTrendPoint } from "../domain/weight-trend";
import { atLocalNoon, formatDateMedium, formatDateShort } from "../lib/date";
import { formatWeight } from "../lib/format";

const HEIGHT = 260;
const PAD = { top: 12, right: 12, bottom: 26, left: 42 };
const STEPS = [0.5, 1, 2, 5, 10, 20, 50];

const dayTime = (date: string): number => atLocalNoon(date).getTime();

/** Rounded gridlines around the data; weight never starts at zero, which would flatten everything. */
export const weightAxis = (points: readonly WeightTrendPoint[]): number[] => {
  const values = points.flatMap((point) => [point.weightKg, point.trendKg]);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const step = STEPS.find((candidate) => (high - low) / candidate <= 5) ?? 100;
  const first = Math.floor(low / step) * step;
  const count = Math.max(1, Math.ceil((high - first) / step));
  return Array.from({ length: count + 1 }, (_, index) => first + index * step);
};

/** Weigh-ins as dots, the smoothed trend as the line. Drawn at its real width so text keeps its size. */
export const WeightChart = ({ points }: { points: readonly WeightTrendPoint[] }) => {
  const { t } = useTranslation("weight");
  const frameRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setWidth(entry.contentRect.width);
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  const first = points[0];
  const last = points[points.length - 1];
  const axis = weightAxis(points);
  const start = dayTime(first.date);
  const span = dayTime(last.date) - start;
  const plotWidth = width - PAD.left - PAD.right;
  const x = (date: string) =>
    PAD.left + (span === 0 ? plotWidth / 2 : ((dayTime(date) - start) / span) * plotWidth);
  const top = axis[axis.length - 1];
  const y = (value: number) =>
    PAD.top + ((top - value) / (top - axis[0])) * (HEIGHT - PAD.top - PAD.bottom);

  // "30 nov." alone is ambiguous once the range covers two years.
  const sameYear = first.date.slice(0, 4) === last.date.slice(0, 4);
  const formatAxisDate = sameYear ? formatDateShort : formatDateMedium;
  const middle = points[Math.floor((points.length - 1) / 2)];
  // The middle label is dropped rather than drawn over its neighbours.
  const room = (sameYear ? 55 : 85) * 1.5;
  const middleFits = x(middle.date) - x(first.date) > room && x(last.date) - x(middle.date) > room;
  const axisDates = [...new Set([first.date, ...(middleFits ? [middle.date] : []), last.date])];
  const shown = points[Math.min(active ?? points.length - 1, points.length - 1)];

  const point = (event: PointerEvent<SVGSVGElement>) => {
    const at = event.clientX - event.currentTarget.getBoundingClientRect().left;
    let nearest = 0;
    points.forEach((candidate, index) => {
      if (Math.abs(x(candidate.date) - at) < Math.abs(x(points[nearest].date) - at))
        nearest = index;
    });
    setActive(nearest);
  };

  const step = (event: KeyboardEvent) => {
    const delta = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (delta === 0) return;
    event.preventDefault();
    setActive((current) =>
      Math.max(0, Math.min(points.length - 1, (current ?? points.length - 1) + delta)),
    );
  };

  return (
    <figure className="weight-chart">
      <figcaption>
        <span className="weight-chart__key weight-chart__key--trend">{t("chart.trend")}</span>
        <span className="weight-chart__key weight-chart__key--weight">{t("chart.weighIn")}</span>
        <output>
          {t("chart.readout", {
            date: formatDateMedium(shown.date),
            weight: formatWeight(shown.weightKg),
            trend: formatWeight(shown.trendKg),
          })}
        </output>
      </figcaption>
      <div ref={frameRef}>
        <svg
          viewBox={`0 0 ${width} ${HEIGHT}`}
          height={HEIGHT}
          role="img"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: the arrow keys read the points.
          tabIndex={0}
          aria-label={t("chart.label", {
            from: formatDateMedium(first.date),
            to: formatDateMedium(last.date),
            start: formatWeight(first.trendKg),
            end: formatWeight(last.trendKg),
          })}
          onPointerMove={point}
          onPointerDown={point}
          onPointerLeave={() => setActive(null)}
          onBlur={() => setActive(null)}
          onKeyDown={step}
        >
          {axis.map((value) => (
            <g key={value}>
              <line
                className="weight-chart__grid"
                x1={PAD.left}
                x2={width - PAD.right}
                y1={y(value)}
                y2={y(value)}
              />
              <text x={PAD.left - 8} y={y(value)} textAnchor="end" dominantBaseline="middle">
                {value.toLocaleString("fr-CA")}
              </text>
            </g>
          ))}
          {axisDates.map((date, index, dates) => (
            <text
              key={date}
              x={x(date)}
              y={HEIGHT - 6}
              textAnchor={
                dates.length === 1
                  ? "middle"
                  : index === 0
                    ? "start"
                    : index === dates.length - 1
                      ? "end"
                      : "middle"
              }
            >
              {formatAxisDate(date)}
            </text>
          ))}
          {active === null ? null : (
            <line
              className="weight-chart__cursor"
              x1={x(shown.date)}
              x2={x(shown.date)}
              y1={PAD.top}
              y2={HEIGHT - PAD.bottom}
            />
          )}
          {points.map((entry) => (
            <circle
              key={entry.date}
              className="weight-chart__dot"
              cx={x(entry.date)}
              cy={y(entry.weightKg)}
              r={points.length > 120 ? 2 : 3.5}
            />
          ))}
          <polyline
            className="weight-chart__trend"
            points={points
              .map((entry) => `${x(entry.date).toFixed(1)},${y(entry.trendKg).toFixed(1)}`)
              .join(" ")}
          />
          <circle
            className="weight-chart__marker"
            cx={x(shown.date)}
            cy={y(shown.trendKg)}
            r={4.5}
          />
        </svg>
      </div>
    </figure>
  );
};
