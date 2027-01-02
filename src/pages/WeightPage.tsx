import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useAppContext } from "../app/app-context";
import { useAsyncResource } from "../app/use-latest-request";
import { PageHeader } from "../components/PageHeader";
import { PageLoading } from "../components/PageLoading";
import { SectionCard } from "../components/SectionCard";
import { SegmentedToggle } from "../components/SegmentedToggle";
import { WeightChart } from "../components/WeightChart";
import { WeightMilestonesCard } from "../components/WeightMilestonesCard";
import { HEALTH_FULL_HISTORY_FROM } from "../domain/health";
import { buildWeightTrend, weightPointsFromRecords } from "../domain/weight-trend";
import { addDays, formatDateMedium } from "../lib/date";
import { formatWeight, formatWeightChange } from "../lib/format";

const RANGES = ["month", "quarter", "year", "all"] as const;
type Range = (typeof RANGES)[number];
const RANGE_DAYS: Record<Range, number | null> = { month: 30, quarter: 91, year: 365, all: null };

/** The weight and its smoothed trend. Every rule lives in `src/domain/weight-trend.ts`. */
export const WeightPage = () => {
  const { t } = useTranslation("weight");
  const {
    repository,
    calendarDay,
    healthRevision,
    healthSyncAvailable,
    healthSyncState,
    triggerHealthSync,
  } = useAppContext();
  const [range, setRange] = useState<Range>("quarter");
  const { data, error, reload } = useAsyncResource(
    `${healthRevision}|${healthSyncState.lastRun?.finishedAt ?? ""}|${calendarDay}`,
    async () => {
      const [records, preferences, connection] = await Promise.all([
        repository.listHealthDailyRecords({ from: HEALTH_FULL_HISTORY_FROM, to: calendarDay }),
        repository.getHealthMergePreferences(),
        repository.getHealthConnection("renpho"),
      ]);
      // Smoothed over the whole history first: a range only hides the days before it.
      return {
        trend: buildWeightTrend(weightPointsFromRecords(records, preferences)),
        connection,
      };
    },
    { refreshing: true },
  );

  if (!data && !error) return <PageLoading label={t("loading")} />;

  const trend = data?.trend ?? [];
  const latest = trend[trend.length - 1];
  const change = latest?.weeklyChangeKg ?? null;
  const days = RANGE_DAYS[range];
  const from = days === null ? "" : addDays(calendarDay, -(days - 1));
  const shown = trend.filter((point) => point.date >= from);
  const connection = data?.connection;
  const syncing = healthSyncState.status === "running";

  return (
    <div className="page">
      <PageHeader
        eyebrow={t("hero.eyebrow")}
        title={t("hero.title")}
        copy={t("hero.copy")}
        actions={
          healthSyncAvailable && connection?.connected && connection.enabled ? (
            <button
              type="button"
              className="button"
              disabled={syncing || connection.needsReconnect}
              onClick={() => void triggerHealthSync({ force: true, sources: ["renpho"] })}
            >
              {t(syncing ? "syncing" : "sync")}
            </button>
          ) : undefined
        }
      />

      {error ? (
        <div className="banner weight-banner" role="alert">
          <p>{t("loadError")}</p>
          <button className="button" type="button" onClick={() => void reload()}>
            {t("retry")}
          </button>
        </div>
      ) : null}
      {connection?.needsReconnect ? (
        <div className="banner weight-banner" role="status">
          <p>{t("needsReconnect")}</p>
          <Link className="button" to="/parametres?section=connexions">
            {t("empty.link")}
          </Link>
        </div>
      ) : connection?.lastError ? (
        <div className="banner" role="status">
          {connection.lastError}
        </div>
      ) : null}

      {data && !latest ? (
        <SectionCard title={t("empty.title")}>
          <p>{t("empty.copy")}</p>
          <Link className="button" to="/parametres?section=connexions">
            {t("empty.link")}
          </Link>
        </SectionCard>
      ) : null}

      {latest ? (
        <>
          <SectionCard title={t("summary.title")}>
            <dl className="weight-summary">
              <div className="weight-summary__main">
                <dt>{t("summary.trend")}</dt>
                <dd>
                  <strong>{formatWeight(latest.trendKg)}</strong>
                  <span>{t("summary.trendAt", { date: formatDateMedium(latest.date) })}</span>
                </dd>
              </div>
              <div>
                <dt>{t("summary.rate")}</dt>
                <dd>
                  <strong>
                    {change === null
                      ? t("summary.rateNone")
                      : t("summary.rateUnit", { value: formatWeightChange(change) })}
                  </strong>
                  {change === null ? null : <span>{t("summary.rateHint")}</span>}
                </dd>
              </div>
              <div>
                <dt>{t("summary.latest")}</dt>
                <dd>
                  <strong>{formatWeight(latest.weightKg)}</strong>
                  <span>{formatDateMedium(latest.date)}</span>
                </dd>
              </div>
            </dl>
          </SectionCard>

          <WeightMilestonesCard latest={latest} />

          <SectionCard title={t("chart.title")}>
            <div className="weight-range">
              <SegmentedToggle
                options={RANGES.map((value) => ({ value, label: t(`chart.ranges.${value}`) }))}
                value={range}
                onChange={setRange}
              />
            </div>
            {shown.length > 0 ? (
              <>
                <WeightChart key={range} points={shown} />
                <details>
                  <summary>{t("table.show")}</summary>
                  <table className="weight-table">
                    <caption className="visually-hidden">{t("table.caption")}</caption>
                    <thead>
                      <tr>
                        <th scope="col">{t("table.date")}</th>
                        <th scope="col">{t("table.weight")}</th>
                        <th scope="col">{t("table.trend")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...shown].reverse().map((point) => (
                        <tr key={point.date}>
                          <th scope="row">{formatDateMedium(point.date)}</th>
                          <td>{formatWeight(point.weightKg)}</td>
                          <td>{formatWeight(point.trendKg)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </details>
              </>
            ) : (
              <p className="muted-copy">{t("chart.none")}</p>
            )}
            <p className="field-card__helper">{t("chart.method")}</p>
          </SectionCard>
        </>
      ) : null}
    </div>
  );
};
