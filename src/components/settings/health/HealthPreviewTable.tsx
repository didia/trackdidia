import { useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { HealthMetric } from "../../../domain/health";
import { formatDateShort } from "../../../lib/date";
import {
  formatSleepMinutes,
  type HealthPreviewCell,
  type HealthPreviewDay,
} from "../../../lib/health-sync";

const numberFormat = new Intl.NumberFormat("fr-CA", { maximumFractionDigits: 0 });

const formatCount = (value: number): string => numberFormat.format(value);

export interface HealthPreviewTableProps {
  days: HealthPreviewDay[];
  empty: boolean;
}

export const HealthPreviewTable = ({ days, empty }: HealthPreviewTableProps) => {
  const { t } = useTranslation("settings");
  const titleId = useId();

  const cell = <M extends HealthMetric>(
    entry: HealthPreviewCell<M>,
    format: (value: number) => string,
  ): ReactNode => {
    if (entry.value === null || entry.source === null) return t("health.preview.none");
    return (
      <>
        <strong>{format(entry.value as number)}</strong>{" "}
        <span className="tag-chip">{t(`health.sources.${entry.source}.name`)}</span>
        {entry.disagreement ? (
          <div className="field-card__helper">
            <span>{t("health.preview.disagreement")}</span>
            {entry.alternatives.map((alternative) => (
              <span key={alternative.source}>
                {" "}
                (
                {t("health.preview.alsoReported", {
                  source: t(`health.sources.${alternative.source}.name`),
                  value: format(alternative.value as number),
                })}
                )
              </span>
            ))}
          </div>
        ) : null}
      </>
    );
  };

  const sleep = (value: number): string => formatSleepMinutes(value) ?? "";
  const calories = (value: number): string => `${formatCount(value)} kcal`;

  return (
    <section className="field-card" aria-labelledby={titleId}>
      <h3 id={titleId} className="field-card__label">
        {t("health.preview.title")}
      </h3>
      {empty ? (
        <p className="empty-copy">{t("health.preview.empty")}</p>
      ) : (
        <div className="table-scroll">
          <table className="analytics-table">
            <caption className="field-card__helper">{t("health.preview.caption")}</caption>
            <thead>
              <tr>
                <th scope="col">{t("health.preview.day")}</th>
                <th scope="col">{t("health.preview.sleep")}</th>
                <th scope="col">{t("health.preview.steps")}</th>
                <th scope="col">{t("health.preview.calories")}</th>
              </tr>
            </thead>
            <tbody>
              {days.map((day) => (
                <tr key={day.date}>
                  <th scope="row">{formatDateShort(day.date)}</th>
                  <td>{cell(day.sleepMinutes, sleep)}</td>
                  <td>{cell(day.steps, formatCount)}</td>
                  <td>{cell(day.totalCalories, calories)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
