import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../../../app/app-context";
import type { HealthConnection, HealthMetric, HealthSource } from "../../../domain/health";
import type { LatestHealthValue } from "../../../domain/health-latest";
import {
  collectHealthConnectNotes,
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
  "weight",
] as const satisfies readonly HealthMetric[];

const numberFormat = new Intl.NumberFormat("fr-CA", { maximumFractionDigits: 0 });
const weightFormat = new Intl.NumberFormat("fr-CA", { maximumFractionDigits: 1 });

export interface HealthLatestValuesProps {
  values: LatestHealthValue[];
  connections: HealthConnection[];
  providers?: HealthProviders;
  /** A consent flow is already open on one of the cards. */
  locked: boolean;
  onConnectingChange: (source: HealthSource | null) => void;
  onChanged: () => Promise<unknown>;
}

/** Each value with its age, and one button for every source that stopped answering. */
export const HealthLatestValues = ({
  values,
  connections,
  providers,
  locked,
  onConnectingChange,
  onChanged,
}: HealthLatestValuesProps) => {
  const { t } = useTranslation("settings");
  const { repository, notifyHealthDataChanged } = useAppContext();
  const titleId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notes, setNotes] = useState<string[]>([]);
  // A source you turned off stays off: reconnecting it here would turn it back on. RENPHO is left to
  // its own card, which says what a new login does to the phone app.
  const expired = connections.filter(
    (connection) =>
      connection.needsReconnect && connection.enabled && connection.source !== "renpho",
  );

  const reconnect = async () => {
    setBusy(true);
    setError("");
    setNotes([]);
    try {
      // One after the other: each opens a consent page.
      for (const { source } of expired) {
        onConnectingChange(source);
        const result = await connectHealthSource(source, {}, { repository, providers });
        if (!result.ok) {
          setError(result.message);
          break;
        }
        const added = collectHealthConnectNotes(result, source);
        setNotes((current) => [...current, ...added]);
      }
      await onChanged();
      notifyHealthDataChanged();
    } finally {
      onConnectingChange(null);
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
          <button
            type="button"
            className="button"
            disabled={busy || locked}
            onClick={() => void reconnect()}
          >
            {t("health.latest.reconnect")}
          </button>
        </div>
      ) : null}
      {error ? (
        <div className="banner" role="alert">
          {error}
        </div>
      ) : null}
      {notes.length > 0 ? (
        <div className="banner">
          <ul>
            {notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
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
                        : (metric === "weight" ? weightFormat : numberFormat).format(
                            latest.value as number,
                          )}
                    </strong>
                    <span className="muted-copy">
                      {t("health.latest.age", { count: latest.ageDays })} ·{" "}
                      {t(`health.sources.${latest.source}.name`)}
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
