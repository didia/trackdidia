import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../../../app/app-context";
import type { HealthConnection, HealthMetric } from "../../../domain/health";
import type { LatestHealthValue } from "../../../domain/health-latest";
import {
  connectHealthSource,
  formatSleepMinutes,
  type HealthProviders,
} from "../../../lib/health-sync";

const SHOWN = [
  "sleepDuration",
  "sleepScore",
  "readinessScore",
  "hrv",
  "restingHeartRate",
  "steps",
  "activeCalories",
  "totalCalories",
] as const satisfies readonly HealthMetric[];

const numberFormat = new Intl.NumberFormat("fr-CA", { maximumFractionDigits: 0 });

export interface HealthLatestValuesProps {
  values: LatestHealthValue[];
  connections: HealthConnection[];
  providers?: HealthProviders;
  onChanged: () => Promise<unknown>;
}

/** Each value with its age, and one button for every source that stopped answering. */
export const HealthLatestValues = ({
  values,
  connections,
  providers,
  onChanged,
}: HealthLatestValuesProps) => {
  const { t } = useTranslation("settings");
  const { repository, notifyHealthDataChanged } = useAppContext();
  const titleId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const expired = connections.filter((connection) => connection.needsReconnect);

  const reconnect = async () => {
    setBusy(true);
    setError("");
    try {
      // One after the other: each opens a consent page.
      for (const { source } of expired) {
        const result = await connectHealthSource(source, {}, { repository, providers });
        if (!result.ok) {
          setError(result.message);
          break;
        }
      }
      await onChanged();
      notifyHealthDataChanged();
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="field-card" aria-labelledby={titleId}>
      <h3 id={titleId} className="field-card__label">
        {t("health.latest.title")}
      </h3>
      {expired.length > 0 ? (
        <div className="banner" role="status">
          {t("health.latest.expired", {
            sources: expired.map(({ source }) => t(`health.sources.${source}.name`)).join(", "),
          })}{" "}
          <button type="button" className="button" disabled={busy} onClick={() => void reconnect()}>
            {t("health.latest.reconnect")}
          </button>
        </div>
      ) : null}
      {error ? (
        <div className="banner" role="alert">
          {error}
        </div>
      ) : null}
      <dl className="presence-list">
        {SHOWN.map((metric) => {
          const latest = values.find((value) => value.metric === metric)?.latest;
          return (
            <div key={metric}>
              <dt>{t(`health.latest.metrics.${metric}`)}</dt>
              <dd>
                {latest ? (
                  <>
                    <strong>
                      {metric === "sleepDuration"
                        ? formatSleepMinutes(latest.value as number)
                        : numberFormat.format(latest.value as number)}
                    </strong>
                    <span className="muted-copy">
                      {t("health.latest.age", { count: latest.ageDays })}
                    </span>
                  </>
                ) : (
                  <span className="muted-copy">{t("health.latest.none")}</span>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
};
