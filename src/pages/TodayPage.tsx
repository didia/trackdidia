import { useProposalDecisions } from "../app/use-proposal-decisions";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useGtdExternalChangeRevision } from "../app/gtd-external-change";
import { useAppContext } from "../app/app-context";
import { useCoachPulse } from "../app/use-coach-pulse";
import { useLatestRequest } from "../app/use-latest-request";
import { useDailyEntry } from "../app/use-daily-entry";
import { usePastorVerse } from "../app/use-pastor-verse";
import { AssistantDecisions } from "../components/assistant/AssistantDecisions";
import { CommitmentsCard } from "../components/commitments/CommitmentsCard";
import { CoachPulsePanel } from "../components/CoachPulsePanel";
import { DailyTruthLine } from "../components/DailyTruthLine";
import { DayMoment } from "../components/DayMoment";
import { FamilyMomentsCard } from "../components/FamilyMomentsCard";
import { EntrySummaryStrip } from "../components/EntrySummaryStrip";
import { GettingStartedCard } from "../components/GettingStartedCard";
import { WeightRewardsCard } from "../components/WeightRewardsCard";
import { FinanceAlertsCard } from "../components/FinanceAlertsCard";
import { PastorVerseCard } from "../components/PastorVerseCard";
import { PersistedTextarea, type PersistedTextareaHandle } from "../components/PersistedTextarea";
import { PageHeader } from "../components/PageHeader";
import { ReviewReminders } from "../components/ReviewReminders";
import { SectionCard } from "../components/SectionCard";
import { TodayTasksCard } from "../components/TodayTasksCard";
import { DayPlanCard } from "../components/DayPlanCard";
import { FillDayLink } from "../components/time-allocation/FillDayLink";
import { resolveMetricValue, updateNote } from "../domain/daily-entry";
import { formatDateLong, formatDateTimeShort, getTodayDate } from "../lib/date";
import { formatTimestamp } from "../lib/format";
import { getQuoteOfTheDay } from "../lib/quote-of-the-day";
import { bucketLabelKeys } from "../lib/gtd/labels";
import type { DailyTaskBreakdown } from "../lib/storage/repository";
import { PageLoading } from "../components/PageLoading";

/** From this hour, closing the day is the next thing to do. */
const EVENING_HOUR = 17;

export const TodayPage = () => {
  const { t } = useTranslation("today");
  const today = getTodayDate();
  const { entry, loading, save, applyProposal } = useDailyEntry(today);
  const { repository, settings, updateSettings, browserPreview, pomodoro, pulseRevision } =
    useAppContext();
  // The star changes how often a quote returns, not today's line.
  const [quoteOfTheDay] = useState(() => getQuoteOfTheDay(new Date(), settings.favoriteQuotes));
  const liked = settings.favoriteQuotes.includes(quoteOfTheDay.quote);
  const toggleQuote = () =>
    void updateSettings((current) => ({
      ...current,
      favoriteQuotes: current.favoriteQuotes.includes(quoteOfTheDay.quote)
        ? current.favoriteQuotes.filter((text) => text !== quoteOfTheDay.quote)
        : [...current.favoriteQuotes, quoteOfTheDay.quote],
    }));
  const pastorVerse = usePastorVerse(today, settings, repository, updateSettings);
  const {
    result: coachResult,
    loading: coachLoading,
    refresh: loadCoach,
    setResult: setCoachResult,
  } = useCoachPulse({ date: entry?.date, entry, stance: "open", pulseRevision });
  const [taskBreakdown, setTaskBreakdown] = useState<DailyTaskBreakdown | null>(null);
  const [openTaskPanel, setOpenTaskPanel] = useState<"added" | "completed" | null>(null);
  const entryRef = useRef(entry);
  const morningIntentionRef = useRef<PersistedTextareaHandle>(null);
  const breakdownRequest = useLatestRequest();
  const externalGtdRevision = useGtdExternalChangeRevision();
  entryRef.current = entry;

  useEffect(() => {
    if (!entry) {
      return;
    }

    void breakdownRequest.run(async (signal) => {
      const breakdown = await repository.getDailyTaskBreakdown(entry.date);
      if (signal.isLatest()) {
        setTaskBreakdown(breakdown);
      }
    });

    return breakdownRequest.invalidate;
  }, [breakdownRequest, entry, repository, externalGtdRevision]);

  const decisions = useProposalDecisions(coachResult, setCoachResult, {
    onAccept: async (proposal) => {
      const currentEntry = entryRef.current;
      if (!currentEntry) return {};
      const applied = await applyProposal(proposal);
      if (
        applied.proposal &&
        applied.dailyNote &&
        applied.dailyNote.field === "morningIntention" &&
        entryRef.current?.date === currentEntry.date
      )
        morningIntentionRef.current?.setDraft(applied.dailyNote.text);
      return applied;
    },
  });

  if (loading || !entry) {
    return <PageLoading label={t("loading")} />;
  }

  // Morning asks for the intention, evening for the reflection; the other stays one line.
  const evening = new Date().getHours() >= EVENING_HOUR;

  const visibleTasks =
    openTaskPanel === "added"
      ? (taskBreakdown?.addedTasks ?? [])
      : openTaskPanel === "completed"
        ? (taskBreakdown?.completedTasks ?? [])
        : [];
  const completedPomodoroCount = pomodoro.sessions.filter(
    (session) => session.kind === "focus" && session.status === "completed",
  ).length;
  const totalFocusedSeconds = pomodoro.taskSummaries.reduce(
    (sum, summary) => sum + summary.totalSeconds,
    0,
  );
  const totalFocusedHours = (totalFocusedSeconds / 3600).toFixed(1);
  const completedPomodoroTasks = (taskBreakdown?.completedTasks ?? []).filter((task) =>
    pomodoro.taskSummaries.some((summary) => summary.taskId === task.id),
  );

  return (
    <div className="page">
      <PageHeader
        eyebrow={t("hero.eyebrow")}
        title={formatDateLong(entry.date)}
        copy={t("hero.copy")}
        actions={
          <>
            <Link
              className={`button${entry.status === "not_started" ? " button--primary" : ""}`}
              to="/routine-matin"
            >
              {t("hero.openMorning")}
            </Link>
            <Link
              className={`button${
                entry.status === "morning_done" && new Date().getHours() >= EVENING_HOUR
                  ? " button--primary"
                  : ""
              }`}
              to="/fermeture-soir"
            >
              {t("hero.closeEvening")}
            </Link>
            <FillDayLink date={entry.date} />
          </>
        }
      />

      <p className="quote-line">
        « {quoteOfTheDay.quote} » <small>{quoteOfTheDay.author}</small>
        <button
          type="button"
          className="quote-star"
          aria-label={t("quote.favorite")}
          aria-pressed={liked}
          onClick={toggleQuote}
        >
          {liked ? "★" : "☆"}
        </button>
      </p>

      {browserPreview ? <div className="banner">{t("banner.browserPreview")}</div> : null}

      <CommitmentsCard entry={entry} save={save} />

      <DayMoment entry={entry} />

      <GettingStartedCard />

      <EntrySummaryStrip entry={entry} />

      <DailyTruthLine date={entry.date} />

      <TodayTasksCard date={entry.date} />

      <DayPlanCard date={entry.date} />

      <FamilyMomentsCard />

      <WeightRewardsCard />

      <FinanceAlertsCard />

      <ReviewReminders date={entry.date} />

      {settings.aiPastorEnabled ? (
        <PastorVerseCard
          title={t("pastor.title")}
          result={pastorVerse.result}
          loading={pastorVerse.loading}
          regenerating={pastorVerse.regenerating}
          settings={settings}
          aiConfigured={pastorVerse.aiConfigured}
          onRegenerate={() => void pastorVerse.regenerate()}
          onRetryWith={(provider) => void pastorVerse.regenerate(provider)}
          onAddToCatalog={() => void pastorVerse.addToCatalog()}
          addingToCatalog={pastorVerse.addingToCatalog}
          addedToCatalog={pastorVerse.addedToCatalog}
          addToCatalogError={pastorVerse.addToCatalogError}
        />
      ) : null}

      <CoachPulsePanel
        title={t("coachTitle")}
        result={coachResult}
        loading={coachLoading}
        settings={settings}
        autoloadAi
        onRegenerate={() => void loadCoach({ trigger: "explicit", bypassCache: true })}
        onRetryWith={(provider) =>
          void loadCoach({ trigger: "explicit", bypassCache: true, provider })
        }
        decisions={decisions}
      />

      <AssistantDecisions date={entry.date} />

      <SectionCard title={t("state.title")}>
        <div className="note-stack">
          <details className="note-fold" open={!evening}>
            <summary>
              <span className="note-field__label">{t("state.morningIntention")}</span>
              <span className="note-fold__preview">{entry.morningIntention.split("\n")[0]}</span>
            </summary>
            <PersistedTextarea
              aria-label={t("state.morningIntention")}
              ref={morningIntentionRef}
              rows={7}
              savedValue={entry.morningIntention}
              onPersist={(nextValue) => {
                void save((current) => updateNote(current, "morningIntention", nextValue));
              }}
              placeholder={t("state.morningPlaceholder")}
            />
          </details>
          <details className="note-fold" open={evening}>
            <summary>
              <span className="note-field__label">{t("state.nightReflection")}</span>
              <span className="note-fold__preview">{entry.nightReflection.split("\n")[0]}</span>
            </summary>
            <PersistedTextarea
              aria-label={t("state.nightReflection")}
              rows={7}
              savedValue={entry.nightReflection}
              onPersist={(nextValue) => {
                void save((current) => updateNote(current, "nightReflection", nextValue));
              }}
              placeholder={t("state.nightPlaceholder")}
            />
          </details>
        </div>
        <div className="status-grid">
          <article className="status-card">
            <span>{t("state.updatedAt")}</span>
            <strong>{formatTimestamp(entry.updatedAt)}</strong>
          </article>
        </div>
      </SectionCard>

      <SectionCard title={t("progress.title")}>
        <div className="pomodoro-widget__summary">
          <article className="status-card">
            <span>{t("pomodoro.completedCount")}</span>
            <strong>{completedPomodoroCount}</strong>
          </article>
          <article className="status-card">
            <span>{t("pomodoro.focusedHours")}</span>
            <strong>{t("pomodoro.hoursUnit", { n: totalFocusedHours })}</strong>
          </article>
          <article className="status-card">
            <span>{t("pomodoro.tasksCompleted")}</span>
            <strong>{completedPomodoroTasks.length}</strong>
          </article>
        </div>

        {completedPomodoroTasks.length > 0 ? (
          <div className="daily-task-panel">
            <strong>{t("pomodoro.completedPanelTitle")}</strong>
            <div className="pomodoro-history__segments">
              {completedPomodoroTasks.map((task) => (
                <span key={task.id} className="tag-chip">
                  {task.title}
                </span>
              ))}
            </div>
          </div>
        ) : null}

        <div className="status-grid">
          <article className="status-card">
            <span>{t("gtd.start")}</span>
            <strong>{resolveMetricValue(entry, "tachesDebut") ?? 0}</strong>
          </article>
          <button
            className={`status-card status-card--interactive${openTaskPanel === "added" ? " status-card--active" : ""}`}
            type="button"
            onClick={() => setOpenTaskPanel((current) => (current === "added" ? null : "added"))}
            aria-expanded={openTaskPanel === "added"}
          >
            <span>{t("gtd.added")}</span>
            <strong>{resolveMetricValue(entry, "tachesAjoutes") ?? 0}</strong>
          </button>
          <button
            className={`status-card status-card--interactive${openTaskPanel === "completed" ? " status-card--active" : ""}`}
            type="button"
            onClick={() =>
              setOpenTaskPanel((current) => (current === "completed" ? null : "completed"))
            }
            aria-expanded={openTaskPanel === "completed"}
          >
            <span>{t("gtd.completed")}</span>
            <strong>{resolveMetricValue(entry, "tachesRealises") ?? 0}</strong>
          </button>
          <article className="status-card">
            <span>{t("gtd.remaining")}</span>
            <strong>{resolveMetricValue(entry, "tachesFin") ?? 0}</strong>
          </article>
        </div>

        {openTaskPanel ? (
          <div className="daily-task-panel">
            <div className="daily-task-panel__header">
              <div>
                <strong>
                  {openTaskPanel === "added"
                    ? t("gtd.addedPanelTitle")
                    : t("gtd.completedPanelTitle")}
                </strong>
                <p>{t("gtd.panelCount", { count: visibleTasks.length })}</p>
              </div>
              <button
                className="button button--ghost"
                type="button"
                onClick={() => setOpenTaskPanel(null)}
              >
                {t("gtd.panelClose")}
              </button>
            </div>

            {visibleTasks.length === 0 ? (
              <p className="empty-copy">{t("gtd.panelEmpty")}</p>
            ) : (
              <div className="daily-task-list">
                {visibleTasks.map((task) => (
                  <article key={`${openTaskPanel}-${task.id}`} className="daily-task-item">
                    <strong>{task.title}</strong>
                    <span>
                      {t(bucketLabelKeys[task.bucket])}
                      {task.scheduledFor ? ` • ${formatDateTimeShort(task.scheduledFor)}` : ""}
                    </span>
                  </article>
                ))}
              </div>
            )}
          </div>
        ) : null}
      </SectionCard>
    </div>
  );
};
