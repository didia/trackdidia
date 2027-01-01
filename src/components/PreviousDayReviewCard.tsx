import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../app/app-context";
import { useDailyEntry } from "../app/use-daily-entry";
import {
  autoSuggestedMetricKeys,
  findMissingMetricKeys,
  findUnansweredPrincipleKeys,
  updateMetric,
  updateNote,
  updatePrinciple,
} from "../domain/daily-entry";
import { applyDailyEntryPatch, diffDailyEntry, isEmptyPatch } from "../domain/field-patch";
import { copyHealthSuggestions } from "../domain/health-suggestions";
import type { DailyEntry, MetricKey, PrincipleKey } from "../domain/types";
import { formatDateLong } from "../lib/date";
import { MetricGrid } from "./MetricGrid";
import { PersistedTextarea } from "./PersistedTextarea";
import { PrincipleChecklist } from "./PrincipleChecklist";
import { SectionCard } from "./SectionCard";

interface MissingFields {
  metricKeys: MetricKey[];
  principleKeys: PrincipleKey[];
  nightReflection: boolean;
}

interface PreviousDayReviewCardProps {
  date: string;
}

export const PreviousDayReviewCard = ({ date }: PreviousDayReviewCardProps) => {
  const { t } = useTranslation("today");
  const { entry, loading, save } = useDailyEntry(date);
  const { repository, settings, updateSettings } = useAppContext();
  // On first launch there is no yesterday to finish: wait for a day the app has actually seen.
  const [hasHistory, setHasHistory] = useState(false);
  const [draft, setDraft] = useState<DailyEntry | null>(null);
  // The day as the draft started, to tell what was filled in here from what changed elsewhere.
  const [original, setOriginal] = useState<DailyEntry | null>(null);
  const [missing, setMissing] = useState<MissingFields | null>(null);

  useEffect(() => {
    let cancelled = false;
    void repository.listDailyEntries(10).then((entries) => {
      if (!cancelled) {
        setHasHistory(entries.some((item) => item.date <= date));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [date, repository]);

  useEffect(() => {
    if (draft !== null || !entry) {
      return;
    }

    setDraft(entry);
    setOriginal(entry);
    setMissing({
      metricKeys: findMissingMetricKeys(entry),
      principleKeys: findUnansweredPrincipleKeys(entry),
      nightReflection: entry.nightReflection.trim() === "",
    });
  }, [draft, entry]);

  if (!hasHistory || loading || !entry || settings.previousDayReviewDoneDate === date) {
    return null;
  }

  if (!draft || !original || !missing) {
    return null;
  }

  const hasNothingMissing =
    missing.metricKeys.length === 0 &&
    missing.principleKeys.length === 0 &&
    !missing.nightReflection;

  if (hasNothingMissing) {
    return null;
  }

  const handleSave = async () => {
    // Only what was filled in here goes over the day as it is now.
    const patch = diffDailyEntry(original, draft);
    if (!isEmptyPatch(patch)) {
      await save((current) => applyDailyEntryPatch(current, patch));
    }

    await updateSettings((current) => ({ ...current, previousDayReviewDoneDate: date }));
  };

  return (
    <SectionCard
      title={t("previousDay.title")}
      subtitle={t("previousDay.subtitle", { date: formatDateLong(date) })}
    >
      <div className="section-stack">
        {missing.metricKeys.length > 0 ? (
          <MetricGrid
            // The draft is frozen on first load; suggestions follow the latest read.
            entry={copyHealthSuggestions(draft, entry)}
            keys={missing.metricKeys}
            suggestionKeys={[...autoSuggestedMetricKeys]}
            suggestedValues={draft.suggestedMetrics}
            onChange={(key, value) => setDraft(updateMetric(draft, key, value))}
          />
        ) : null}

        {missing.principleKeys.length > 0 ? (
          <PrincipleChecklist
            entry={draft}
            keys={missing.principleKeys}
            onChange={(key, value) => setDraft(updatePrinciple(draft, key, value))}
          />
        ) : null}

        {missing.nightReflection ? (
          <label className="stacked-field">
            <span>{t("previousDay.nightReflection")}</span>
            <PersistedTextarea
              rows={4}
              debounceMs={0}
              savedValue={draft.nightReflection}
              onPersist={(value) => setDraft(updateNote(draft, "nightReflection", value))}
            />
          </label>
        ) : null}

        <div className="form-actions">
          <button
            className="button button--primary"
            type="button"
            onClick={() => void handleSave()}
          >
            {t("previousDay.save")}
          </button>
        </div>
      </div>
    </SectionCard>
  );
};
