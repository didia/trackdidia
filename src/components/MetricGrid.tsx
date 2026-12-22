import { useState } from "react";
import { useTranslation } from "react-i18next";
import { resolveMetricValue } from "../domain/daily-entry";
import { metricsFor } from "../domain/definitions";
import { HEALTH_SOURCE_LABELS } from "../domain/health-suggestions";
import type { DailyEntry, MetricKey, SuggestedMetrics } from "../domain/types";
import { t as translate } from "../i18n";
import { MetricTrend, useRecentDays } from "./RecentTrend";

interface MetricGridProps {
  entry: DailyEntry;
  keys?: MetricKey[];
  suggestedValues?: SuggestedMetrics;
  suggestionKeys?: MetricKey[];
  onChange: (key: MetricKey, value: number | null) => void;
}

export const MetricGrid = ({
  entry,
  keys,
  suggestedValues,
  suggestionKeys = [],
  onChange,
}: MetricGridProps) => {
  const { t } = useTranslation("metrics");
  const definitions = keys
    ? keys.flatMap((key) => {
        const definition = metricsFor(entry.date).find((item) => item.key === key);
        return definition ? [definition] : [];
      })
    : metricsFor(entry.date);
  const suggestionSet = new Set(suggestionKeys);
  const days = useRecentDays(entry);
  // Fields the person chose to type over; keyed by date so it never carries to another day.
  const [correcting, setCorrecting] = useState<ReadonlySet<string>>(new Set());

  return (
    <div className="metric-grid">
      {definitions.map((definition) => {
        // Provenance is shown only while the health value is the one in effect.
        const health =
          entry.metrics[definition.key] == null
            ? entry.healthSuggestions?.[definition.key]
            : undefined;
        const suggested = suggestionSet.has(definition.key) || health !== undefined;

        const fieldId = `${entry.date}:${definition.key}`;
        const label = translate(`${definition.key}.label`, { ns: "metrics" });
        const unit = definition.unit
          ? translate(`${definition.key}.unit`, { ns: "metrics" })
          : null;
        const known =
          entry.metrics[definition.key] == null && suggested
            ? (suggestedValues?.[definition.key] ?? resolveMetricValue(entry, definition.key))
            : null;
        // A value the app already has reads as a fact, not as a box left to fill.
        const asFact = known !== null && known !== undefined && !correcting.has(fieldId);
        const Card = asFact ? "div" : "label";

        return (
          <Card key={definition.key} className="field-card">
            <span className="field-card__label">{label}</span>
            <span className="field-card__helper">
              {translate(`${definition.key}.helper`, { ns: "metrics" })}
              {suggested ? t("suggestionHint") : ""}
            </span>
            {health ? (
              <span className="field-card__helper">
                {t("healthSource", { source: HEALTH_SOURCE_LABELS[health.source] })}
                {health.disagreement ? ` ${t("healthDisagreement")}` : ""}
              </span>
            ) : null}
            <MetricTrend days={days} metric={definition.key} />
            <div className="field-card__control">
              {asFact ? (
                <>
                  <strong className="field-card__fact" data-testid={`fact-${definition.key}`}>
                    {known}
                  </strong>
                  {unit ? <small>{unit}</small> : null}
                  <button
                    type="button"
                    className="field-card__correct"
                    aria-label={t("correctAria", { label })}
                    onClick={() => setCorrecting((current) => new Set(current).add(fieldId))}
                  >
                    {t("correct")}
                  </button>
                </>
              ) : (
                <>
                  <input
                    type="number"
                    value={entry.metrics[definition.key] ?? ""}
                    min={definition.min}
                    max={definition.max}
                    step={definition.step ?? 1}
                    placeholder={suggested ? String(known ?? "") : undefined}
                    onChange={(event) => {
                      const value = event.target.value.trim();
                      onChange(definition.key, value === "" ? null : Number(value));
                    }}
                  />
                  {unit ? <small>{unit}</small> : null}
                </>
              )}
            </div>
          </Card>
        );
      })}
    </div>
  );
};
