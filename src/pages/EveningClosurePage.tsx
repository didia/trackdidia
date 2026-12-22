import { useProposalDecisions } from "../app/use-proposal-decisions";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../app/app-context";
import { useCoachPulse } from "../app/use-coach-pulse";
import { useDailyEntry } from "../app/use-daily-entry";
import { useEngagement } from "../app/use-engagement";
import { useEveningPrep } from "../app/use-evening-prep";
import { AssistantDecisions } from "../components/assistant/AssistantDecisions";
import { CoachPulsePanel } from "../components/CoachPulsePanel";
import { DayRecap } from "../components/DayRecap";
import { MissedRun } from "../components/evening/MissedRun";
import { KnownFacts, MissingFacts, OpenWork } from "../components/evening/PreparedSections";
import { EntrySummaryStrip } from "../components/EntrySummaryStrip";
import { MetricGrid } from "../components/MetricGrid";
import { PersistedTextarea, type PersistedTextareaHandle } from "../components/PersistedTextarea";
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
import { metricDefinitions, principleDefinitions } from "../domain/definitions";
import type { MetricKey, PrincipleKey } from "../domain/types";
import { formatDateLong, getTodayDate } from "../lib/date";
import { closedEvening, openedEvening } from "../domain/assistant/measures";
import { logDebug } from "../lib/debug";
import { EveningFinanceCard } from "../components/finance/EveningFinanceCard";
import { DayTime } from "../components/evening/DayTime";
import { PageLoading } from "../components/PageLoading";

export const EveningClosurePage = () => {
  const { t } = useTranslation("evening");
  const [recap, setRecap] = useState(false);
  const { settings, triggerHealthSync, updateSettings } = useAppContext();
  const { entry, loading, save, applyProposal } = useDailyEntry(getTodayDate());
  const {
    result: coachResult,
    loading: coachLoading,
    waiting: coachWaiting,
    refresh: loadCoach,
    setResult: setCoachResult,
  } = useCoachPulse({ date: entry?.date, entry, stance: "close" });
  const latestEntryRef = useRef(entry);
  const nightReflectionRef = useRef<PersistedTextareaHandle>(null);
  const tomorrowFocusRef = useRef<PersistedTextareaHandle>(null);
  latestEntryRef.current = entry;
  const prepared = settings.assistantLoopsEnabled;
  // After days without closing one, the evening asks for one line and nothing else.
  const engagement = useEngagement();
  const [showAll, setShowAll] = useState(false);
  // Decided once, at the first reading: the page never folds while you are filling it.
  const [lapsed, setLapsed] = useState<boolean | null>(null);
  if (lapsed === null && engagement !== undefined) {
    setLapsed(engagement?.state === "not_logging");
  }
  const short = prepared && lapsed === true && !showAll;
  const { prep, reload: reloadPrep } = useEveningPrep(entry, prepared);
  // Health read again as the prepared evening opens. The page does not wait for it: what arrives
  // later updates through the health revision.
  useEffect(() => {
    if (prepared) void triggerHealthSync({ force: false });
  }, [prepared, triggerHealthSync]);
  // Timed from the first opening to the closing, for "Bilan de l'assistant". On this device only.
  const openedDate = prepared && entry && entry.status !== "closed" ? entry.date : null;
  const timed = settings.eveningTimings.some((timing) => timing.date === openedDate);
  useEffect(() => {
    if (!openedDate || timed) return;
    void updateSettings((current) => ({
      ...current,
      eveningTimings: openedEvening(current.eveningTimings, openedDate, new Date().toISOString()),
    })).catch((error) => logDebug("warn", "evening.timing", "Failed to note the opening", error));
  }, [openedDate, timed, updateSettings]);
  // What was already answered when the page opened stays folded; frozen so an answer given now
  // does not make its row jump away.
  const answeredAtOpenRef = useRef<{
    date: string;
    keys: PrincipleKey[];
    metrics: MetricKey[];
  } | null>(null);
  if (entry && answeredAtOpenRef.current?.date !== entry.date) {
    answeredAtOpenRef.current = {
      date: entry.date,
      keys: principleDefinitions
        .filter(({ key }) => entry.principleChecks[key] != null)
        .map(({ key }) => key),
      metrics: metricDefinitions
        .filter(({ key }) => resolveMetricValue(entry, key) != null)
        .map(({ key }) => key),
    };
  }

  const decisions = useProposalDecisions(coachResult, setCoachResult, {
    onAccept: async (proposal) => {
      const currentEntry = latestEntryRef.current;
      if (!currentEntry) return {};
      const applied = await applyProposal(proposal);
      if (
        applied.proposal &&
        applied.dailyNote &&
        applied.dailyNote.field === "tomorrowFocus" &&
        latestEntryRef.current?.date === currentEntry.date
      )
        tomorrowFocusRef.current?.setDraft(applied.dailyNote.text);
      return applied;
    },
  });

  // Waits for the first reading, so that the page does not fold once it is shown.
  if (loading || !entry || (prepared && engagement === undefined)) {
    return <PageLoading label={t("loading")} />;
  }

  const foldedKeys = answeredAtOpenRef.current?.keys ?? [];
  const openKeys = principleDefinitions
    .map(({ key }) => key)
    .filter((key) => !foldedKeys.includes(key));

  const setMetric = (key: MetricKey, value: number | null) =>
    void save((current) => updateMetric(current, key, value));
  const setPrinciple = (key: PrincipleKey, value: boolean | null) =>
    void save((current) => updatePrinciple(current, key, value));
  const knownMetrics = answeredAtOpenRef.current?.metrics ?? [];
  const suggestedFocus = prep?.defaultFocus;

  if (recap) {
    return (
      <div className="page">
        <PageHeader eyebrow={t("hero.eyebrow")} title={formatDateLong(entry.date)} />
        <DayRecap entry={entry} onEdit={() => setRecap(false)} />
      </div>
    );
  }

  const closeDay = async () => {
    const current = latestEntryRef.current;
    if (!current) {
      return;
    }
    nightReflectionRef.current?.flush();
    tomorrowFocusRef.current?.flush();
    const night = nightReflectionRef.current?.getDraft() ?? current.nightReflection;
    const tomorrow = tomorrowFocusRef.current?.getDraft() ?? current.tomorrowFocus;
    await save((latest) =>
      applyRoutineTransition(
        updateNote(updateNote(latest, "nightReflection", night), "tomorrowFocus", tomorrow),
        "close_day",
      ),
    );
    if (prepared) {
      void updateSettings((latest) => ({
        ...latest,
        eveningTimings: closedEvening(
          latest.eveningTimings,
          current.date,
          new Date().toISOString(),
        ),
      })).catch((error) => logDebug("warn", "evening.timing", "Failed to note the closing", error));
    }
    setRecap(true);
    window.scrollTo?.(0, 0);
  };

  if (short) {
    return (
      <div className="page">
        <PageHeader eyebrow={t("hero.eyebrow")} title={formatDateLong(entry.date)} />
        <SectionCard title={t("prep.short.title")}>
          <p>
            {prep
              ? t("prep.short.line", {
                  tasks: prep.known.completed.length,
                  focus: prep.known.focusSessions,
                })
              : null}
          </p>
          <label className="note-field">
            <span className="note-field__label">{t("prep.short.question")}</span>
            <PersistedTextarea
              ref={nightReflectionRef}
              rows={3}
              savedValue={entry.nightReflection}
              onPersist={(nextValue) => {
                void save((current) => updateNote(current, "nightReflection", nextValue));
              }}
            />
          </label>
        </SectionCard>
        <div className="form-actions">
          <button className="button button--primary" type="button" onClick={closeDay}>
            {t("closeDay")}
          </button>
          <button className="button button--ghost" type="button" onClick={() => setShowAll(true)}>
            {t("prep.short.all")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      <PageHeader
        eyebrow={t("hero.eyebrow")}
        title={formatDateLong(entry.date)}
        copy={t("hero.copy")}
      />

      <EntrySummaryStrip entry={entry} />

      {prepared ? <MissedRun date={entry.date} /> : null}

      <CoachPulsePanel
        title={t("coachTitle")}
        result={coachResult}
        loading={coachLoading}
        settings={settings}
        autoloadAi
        waiting={coachWaiting}
        onRequestCoach={() => void loadCoach({ trigger: "explicit" })}
        onRegenerate={() => void loadCoach({ trigger: "explicit", bypassCache: true })}
        decisions={decisions}
      />

      {prepared ? (
        <>
          <KnownFacts
            prep={prep}
            entry={entry}
            metricKeys={knownMetrics}
            principleKeys={foldedKeys}
            onMetric={setMetric}
            onPrinciple={setPrinciple}
          />
          <MissingFacts
            entry={entry}
            evidence={prep?.evidence}
            metricKeys={metricDefinitions
              .map(({ key }) => key)
              .filter((key) => !knownMetrics.includes(key))}
            principleKeys={openKeys}
            onMetric={setMetric}
            onPrinciple={setPrinciple}
          />
        </>
      ) : null}

      <AssistantDecisions date={entry.date} />

      {prepared && prep ? (
        <>
          <OpenWork prep={prep} onChanged={reloadPrep} />
          <DayTime date={entry.date} />
          <EveningFinanceCard />
        </>
      ) : null}

      {prepared ? null : (
        <>
          <SectionCard title={t("metrics.title")} subtitle={t("metrics.subtitle")}>
            <MetricGrid
              entry={entry}
              suggestionKeys={[...autoSuggestedMetricKeys]}
              suggestedValues={entry.suggestedMetrics}
              onChange={setMetric}
            />
          </SectionCard>

          <SectionCard
            title={t("principles.title")}
            subtitle={t("principles.progress", {
              count: principleDefinitions.filter(({ key }) => entry.principleChecks[key] != null)
                .length,
              total: principleDefinitions.length,
            })}
          >
            {openKeys.length === 0 ? (
              <p className="empty-copy">{t("principles.allAnswered")}</p>
            ) : (
              <PrincipleChecklist entry={entry} keys={openKeys} onChange={setPrinciple} />
            )}
            {foldedKeys.length > 0 ? (
              <details className="answered-principles">
                <summary>{t("principles.answered", { count: foldedKeys.length })}</summary>
                <PrincipleChecklist entry={entry} keys={foldedKeys} onChange={setPrinciple} />
              </details>
            ) : null}
          </SectionCard>
        </>
      )}

      <SectionCard title={t("closure.title")} subtitle={t("closure.subtitle")}>
        <div className="note-stack">
          <label className="note-field">
            <span className="note-field__label">{t("closure.nightReflection")}</span>
            <PersistedTextarea
              ref={nightReflectionRef}
              rows={9}
              savedValue={entry.nightReflection}
              onPersist={(nextValue) => {
                void save((current) => updateNote(current, "nightReflection", nextValue));
              }}
              placeholder={t("closure.nightPlaceholder")}
            />
          </label>
          <label className="note-field">
            <span className="note-field__label">{t("closure.tomorrowFocus")}</span>
            <PersistedTextarea
              ref={tomorrowFocusRef}
              rows={9}
              savedValue={entry.tomorrowFocus}
              onPersist={(nextValue) => {
                void save((current) => updateNote(current, "tomorrowFocus", nextValue));
              }}
              placeholder={t("closure.tomorrowPlaceholder")}
            />
          </label>
          {suggestedFocus && !entry.tomorrowFocus.trim() ? (
            <button
              type="button"
              className="button button--ghost"
              onClick={() => {
                // Through the field's own save, so it follows later changes to the note.
                tomorrowFocusRef.current?.setDraft(suggestedFocus.task.title);
                tomorrowFocusRef.current?.flush();
              }}
            >
              {t(`prep.focus.${suggestedFocus.reason}`, { title: suggestedFocus.task.title })}
            </button>
          ) : null}
        </div>
      </SectionCard>

      <div className="form-actions">
        <button className="button button--primary" type="button" onClick={closeDay}>
          {t("closeDay")}
        </button>
      </div>
    </div>
  );
};
