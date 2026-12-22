import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { useDailyEntry } from "../app/use-daily-entry";
import { EntrySummaryStrip } from "../components/EntrySummaryStrip";
import { MetricGrid } from "../components/MetricGrid";
import { PersistedTextarea, type PersistedTextareaHandle } from "../components/PersistedTextarea";
import { PreviousDayReviewCard } from "../components/PreviousDayReviewCard";
import { PrincipleChecklist } from "../components/PrincipleChecklist";
import { PageHeader } from "../components/PageHeader";
import { SectionCard } from "../components/SectionCard";
import {
  applyRoutineTransition,
  autoSuggestedMetricKeys,
  resolveMetricValue,
  updateMetric,
  updateNote,
  updatePrinciple,
} from "../domain/daily-entry";
import { morningMetricKeys, morningPrincipleKeys } from "../domain/definitions";
import { formatDateLong, getTodayDate } from "../lib/date";
import { addDays } from "../lib/date";
import { PageLoading } from "../components/PageLoading";

export const MorningRoutinePage = () => {
  const { t } = useTranslation("morning");
  const navigate = useNavigate();
  const { entry, loading, save, taskStats } = useDailyEntry(getTodayDate());
  const { entry: yesterday } = useDailyEntry(addDays(getTodayDate(), -1));
  const latestEntryRef = useRef(entry);
  const intentionRef = useRef<PersistedTextareaHandle>(null);
  latestEntryRef.current = entry;

  if (loading || !entry) {
    return <PageLoading label={t("loading")} />;
  }

  return (
    <div className="page">
      <PageHeader
        eyebrow={t("hero.eyebrow")}
        title={formatDateLong(entry.date)}
        copy={t("hero.copy")}
      />

      <EntrySummaryStrip entry={entry} />

      <SectionCard title={t("intention.title")} subtitle={t("intention.subtitle")}>
        {yesterday?.tomorrowFocus.trim() ? (
          <p className="quote-line">
            {t("intention.fromYesterday", { text: yesterday.tomorrowFocus.trim() })}
          </p>
        ) : null}
        <label className="note-field">
          <span className="note-field__label">{t("intention.label")}</span>
          <PersistedTextarea
            ref={intentionRef}
            rows={9}
            savedValue={entry.morningIntention}
            onPersist={(nextValue) => {
              void save((current) => updateNote(current, "morningIntention", nextValue));
            }}
            placeholder={t("intention.placeholder")}
          />
        </label>
      </SectionCard>

      <PreviousDayReviewCard date={addDays(getTodayDate(), -1)} />

      <SectionCard title={t("metrics.title")} subtitle={t("metrics.subtitle")}>
        <MetricGrid
          entry={entry}
          keys={[...morningMetricKeys]}
          onChange={(key, value) => void save((current) => updateMetric(current, key, value))}
        />
      </SectionCard>

      <SectionCard title={t("principles.title")} subtitle={t("principles.subtitle")}>
        <PrincipleChecklist
          entry={entry}
          keys={morningPrincipleKeys}
          onChange={(key, value) => void save((current) => updatePrinciple(current, key, value))}
        />
      </SectionCard>

      <SectionCard title={t("gtd.title")} subtitle={t("gtd.subtitle")}>
        <MetricGrid
          entry={entry}
          keys={["tachesDebut", "tachesAjoutes"]}
          suggestionKeys={[...autoSuggestedMetricKeys]}
          suggestedValues={{
            tachesDebut: taskStats?.tasksAtStart ?? resolveMetricValue(entry, "tachesDebut"),
            tachesAjoutes: taskStats?.tasksAdded ?? resolveMetricValue(entry, "tachesAjoutes"),
          }}
          onChange={(key, value) => void save((current) => updateMetric(current, key, value))}
        />
      </SectionCard>

      <div className="form-actions">
        <button
          className="button button--primary"
          type="button"
          onClick={async () => {
            const current = latestEntryRef.current;
            if (!current) {
              return;
            }
            intentionRef.current?.flush();
            const intention = intentionRef.current?.getDraft() ?? current.morningIntention;
            await save((latest) =>
              applyRoutineTransition(
                updateNote(latest, "morningIntention", intention),
                "complete_morning",
              ),
            );
            navigate("/");
          }}
        >
          {t("completeMorning")}
        </button>
      </div>
    </div>
  );
};
