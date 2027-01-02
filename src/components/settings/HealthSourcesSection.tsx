/**
 * Settings "Données de santé": connect and manage Oura / Google Health / RENPHO, choose the merge
 * precedence and preview the last days. All rules live in `src/domain/health*` and
 * `src/lib/health-sync/`; see docs/health-sources.md#settings.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../../app/app-context";
import { useAsyncResource } from "../../app/use-latest-request";
import { HEALTH_SOURCES, type HealthSource } from "../../domain/health";
import { latestHealthValues } from "../../domain/health-latest";
import { addDays } from "../../lib/date";
import {
  buildHealthPreviewDays,
  getHealthSectionGate,
  healthPreviewRange,
  type HealthClientIds,
  type HealthProviders,
  readHealthClientIds,
} from "../../lib/health-sync";
import { OAUTH_LOCALHOST_REDIRECT_URI } from "../../lib/oauth/loopback-authorization";
import { SectionCard } from "../SectionCard";
import { HealthLatestValues } from "./health/HealthLatestValues";
import { HealthPrecedenceEditor } from "./health/HealthPrecedenceEditor";
import { HealthPreviewTable } from "./health/HealthPreviewTable";
import { HealthSourceCard } from "./health/HealthSourceCard";

/** How far back a metric's last value is looked for. */
const LATEST_DAYS = 30;

export interface HealthSourcesSectionProps {
  /** Test seams; default to the real provider clients and the OS credential vault. */
  providers?: HealthProviders;
  readClientIds?: () => Promise<HealthClientIds>;
}

const HealthSourcesContent = ({
  providers,
  readClientIds = readHealthClientIds,
}: HealthSourcesSectionProps) => {
  const { t } = useTranslation("settings");
  const { repository, calendarDay, healthRevision, healthSyncState } = useAppContext();
  const [connectingSource, setConnectingSource] = useState<HealthSource | null>(null);

  // Reloads after a sync (automatic ones included), a connect or disconnect, and a new day.
  const key = `${healthRevision}|${healthSyncState.lastRun?.finishedAt ?? ""}|${calendarDay}`;
  const { data, error, reload } = useAsyncResource(
    key,
    async () => {
      const [connections, preferences, records, clientIds] = await Promise.all([
        repository.listHealthConnections(),
        repository.getHealthMergePreferences(),
        repository.listHealthDailyRecords({
          from: addDays(calendarDay, -(LATEST_DAYS - 1)),
          to: calendarDay,
        }),
        readClientIds(),
      ]);
      return { connections, preferences, records, clientIds };
    },
    { refreshing: true },
  );

  const loadError = error ? (
    <div className="banner" role="alert">
      {t("health.loadError")}{" "}
      <button type="button" className="button" onClick={() => void reload()}>
        {t("health.retry")}
      </button>
    </div>
  ) : null;

  if (!data) {
    return loadError ?? <div className="banner">{t("health.loading")}</div>;
  }

  return (
    <div className="section-stack">
      {loadError}
      <p className="field-card__helper">{t("health.privacy")}</p>
      <div className="settings-form">
        <label className="stacked-field">
          <span>{t("health.redirectUri")}</span>
          <input type="text" readOnly value={OAUTH_LOCALHOST_REDIRECT_URI} />
        </label>
        <p className="field-card__helper">{t("health.redirectUriHint")}</p>
      </div>

      {HEALTH_SOURCES.map((source) => {
        const connection = data.connections.find((entry) => entry.source === source);
        return connection ? (
          <HealthSourceCard
            key={source}
            connection={connection}
            savedClientId={data.clientIds[source]}
            savedReadAccount={source === "renpho" ? data.clientIds.renphoReadAccount : null}
            providers={providers}
            connectLocked={connectingSource !== null && connectingSource !== source}
            onConnectingChange={(connecting) => setConnectingSource(connecting ? source : null)}
            onChanged={reload}
          />
        ) : null;
      })}

      <HealthLatestValues
        values={latestHealthValues(
          data.records,
          addDays(calendarDay, -(LATEST_DAYS - 1)),
          calendarDay,
          data.preferences,
        )}
        connections={data.connections}
        providers={providers}
        locked={connectingSource !== null}
        onConnectingChange={setConnectingSource}
        onChanged={reload}
      />
      <HealthPrecedenceEditor preferences={data.preferences} onSaved={reload} />
      <HealthPreviewTable
        days={buildHealthPreviewDays(data.records, calendarDay, data.preferences)}
        empty={!data.records.some((record) => record.date >= healthPreviewRange(calendarDay).from)}
      />
    </div>
  );
};

export const HealthSourcesSection = (props: HealthSourcesSectionProps) => {
  const { t } = useTranslation("settings");
  const { browserPreview, deviceProfile, healthSyncAvailable } = useAppContext();
  const gate = getHealthSectionGate({
    browserPreview,
    personalProfile: deviceProfile === "personal",
    syncAvailable: healthSyncAvailable,
  });

  return (
    <SectionCard title={t("health.title")} subtitle={t("health.subtitle")}>
      {gate ? (
        <div className="banner">{t(`health.${gate}`)}</div>
      ) : (
        <HealthSourcesContent {...props} />
      )}
    </SectionCard>
  );
};
