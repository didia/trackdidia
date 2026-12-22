import { useCallback, useEffect, useRef, useState } from "react";
import { useSessionState } from "../app/use-session-state";
import { useLatestValueSaver } from "../app/use-latest-value-saver";
import { diffDailyEntry } from "../domain/field-patch";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import {
  applyDailyPomodoroStats,
  applyRoutineTransition,
  applyDailyTaskStats,
  createEmptyDailyEntry,
  autoSuggestedMetricKeys,
  updateMetric,
  updateNote,
  updatePrinciple,
} from "../domain/daily-entry";
import { copyHealthSuggestions } from "../domain/health-suggestions";
import type { DailyEntry } from "../domain/types";
import { useAppContext } from "../app/app-context";
import { useOnHealthRevision } from "../app/use-on-health-revision";
import { EntrySummaryStrip } from "../components/EntrySummaryStrip";
import { PersistedTextarea } from "../components/PersistedTextarea";
import { HistoryCalendar } from "../components/HistoryCalendar";
import { MetricGrid } from "../components/MetricGrid";
import { PrincipleChecklist } from "../components/PrincipleChecklist";
import { JournalTabs } from "../components/JournalTabs";
import { PageHeader } from "../components/PageHeader";
import { SectionCard } from "../components/SectionCard";
import { FillDayLink } from "../components/time-allocation/FillDayLink";
import { formatDateLong, getTodayDate } from "../lib/date";
import { withHealthSuggestions } from "../lib/storage/health-days";
import { PageLoading } from "../components/PageLoading";

const AUTOSAVE_DELAY_MS = 600;

type DailyNoteKey = "morningIntention" | "nightReflection" | "tomorrowFocus";

export const HistoryPage = () => {
  const { t } = useTranslation("history");
  const { repository } = useAppContext();
  const [searchParams] = useSearchParams();
  const dateFromQuery = searchParams.get("date");
  const [entries, setEntries] = useState<DailyEntry[]>([]);
  // The day last opened is kept until tomorrow; a `?date=` link wins over it.
  const [keptDate, keepDate] = useSessionState(`history.date.${getTodayDate()}`, getTodayDate());
  const [selectedDate, setSelectedDate] = useState(
    dateFromQuery && /^\d{4}-\d{2}-\d{2}$/.test(dateFromQuery) ? dateFromQuery : keptDate,
  );
  const [selectedEntry, setSelectedEntry] = useState<DailyEntry | null>(null);

  const loadEntries = async () => {
    const list = await repository.listDailyEntries(90);
    setEntries(list);
  };

  const readEntry = async (date: string): Promise<DailyEntry> => {
    const [existing, stats, pomodoroStats] = await Promise.all([
      repository.getDailyEntry(date),
      repository.computeDailyTaskStats(date),
      repository.computeDailyPomodoroStats(date),
    ]);
    // `getDailyEntry` already returns suggested metrics; only a day with no row needs them applied.
    if (existing) {
      return existing;
    }
    const [synthesized] = await withHealthSuggestions(repository, [
      applyDailyPomodoroStats(
        applyDailyTaskStats(createEmptyDailyEntry(date), stats),
        pomodoroStats,
      ),
    ]);
    return synthesized as DailyEntry;
  };

  // Metric, principle and status edits are saved shortly after the last change, and always before
  // another day is opened, so a click on another date can never drop them.
  const pendingEntryRef = useRef<DailyEntry | null>(null);
  const saveTimerRef = useRef<number | null>(null);

  const persistEntry = useCallback(
    async (value: DailyEntry, base?: DailyEntry) => {
      if (base) await repository.patchDailyEntry(value.date, diffDailyEntry(base, value));
      else await repository.saveDailyEntry(value);
    },
    [repository],
  );
  // Serialized per day, and sends only the fields changed on this screen.
  const saver = useLatestValueSaver<string, DailyEntry>(persistEntry);

  // A failed write stays dirty in the saver: it is retried when its day is opened again.
  const keepDraft = (error: unknown) =>
    console.warn("[Trackdidia][app.history] Enregistrement en échec", error);

  const flushPendingEntry = async () => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const pending = pendingEntryRef.current;
    if (!pending) {
      return;
    }
    pendingEntryRef.current = null;
    await saver.set(pending.date, pending).catch(keepDraft);
    await loadEntries();
  };

  const commitEntry = (next: DailyEntry) => {
    saver.remember(next.date, next);
    setSelectedEntry(next);
    pendingEntryRef.current = next;
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = window.setTimeout(() => void flushPendingEntry(), AUTOSAVE_DELAY_MS);
  };

  const loadEntry = async (date: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return;
    }

    await flushPendingEntry();
    await saver.settled(date).catch(() => undefined);
    if (saver.isDirty(date)) await saver.run(date, () => saver.flush(date)).catch(keepDraft);
    setSelectedDate(date);
    keepDate(date);
    const loadVersion = saver.version(date);
    const loaded = await readEntry(date);
    // An edit made during the read, or left behind by a failed save, stays on screen.
    const keepLocal = saver.version(date) !== loadVersion || saver.isDirty(date);
    if (!keepLocal) saver.hydrate(date, loaded);
    const local = keepLocal ? saver.get(date) : undefined;
    setSelectedEntry(local ? copyHealthSuggestions(local, loaded) : loaded);
  };

  const persistNoteDraft = (key: DailyNoteKey, value: string) => {
    if (!selectedEntry) return;
    const next = updateNote(selectedEntry, key, value);
    saver.remember(next.date, next);
    setSelectedEntry(next);
  };

  const saveNoteOnBlur = async (key: DailyNoteKey, value: string) => {
    const current = selectedEntry;
    if (!current) {
      return;
    }

    const next = updateNote(current, key, value);
    setSelectedEntry(next);
    // This save already carries any pending metric edit; an older snapshot must not overwrite it.
    pendingEntryRef.current = null;
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    await saver.set(next.date, next).catch(keepDraft);
    await loadEntries();
  };

  useEffect(() => {
    void loadEntries();
    void loadEntry(selectedDate);
  }, [repository]);

  // Leaving the page flushes whatever is still waiting for its delay.
  const flushOnUnmountRef = useRef(flushPendingEntry);
  flushOnUnmountRef.current = flushPendingEntry;
  useEffect(() => () => void flushOnUnmountRef.current(), []);

  // Only the suggestions are refreshed: edits not saved yet stay as typed.
  useOnHealthRevision(() => {
    const date = selectedEntry?.date;
    if (!date) {
      return;
    }
    void readEntry(date).then((fresh) =>
      setSelectedEntry((current) =>
        current?.date === fresh.date ? copyHealthSuggestions(current, fresh) : current,
      ),
    );
  });

  if (!selectedEntry) {
    return <PageLoading label={t("loading")} />;
  }

  return (
    <div className="page">
      <PageHeader eyebrow={t("hero.eyebrow")} title={t("hero.title")} copy={t("hero.copy")} />

      <JournalTabs />

      <SectionCard title={t("picker.title")} subtitle={t("picker.subtitle")}>
        <div className="history-toolbar">
          <label className="stacked-field">
            <span>{t("picker.dateLabel")}</span>
            <input
              aria-label={t("picker.dateLabel")}
              type="date"
              value={selectedDate}
              onChange={(event) => setSelectedDate(event.target.value)}
            />
          </label>
          <button className="button" type="button" onClick={() => void loadEntry(selectedDate)}>
            {t("picker.load")}
          </button>
        </div>

        {entries.length === 0 ? (
          <p className="empty-copy">{t("picker.empty")}</p>
        ) : (
          <HistoryCalendar
            entries={entries}
            selectedDate={selectedDate}
            onSelect={(date) => void loadEntry(date)}
          />
        )}
      </SectionCard>

      <SectionCard
        title={formatDateLong(selectedEntry.date)}
        subtitle={t("editor.subtitle")}
        aside={<FillDayLink date={selectedEntry.date} />}
      >
        <EntrySummaryStrip entry={selectedEntry} />

        <div className="journal-grid">
          <label className="stacked-field">
            <span>{t("editor.morningIntention")}</span>
            <PersistedTextarea
              key={`${selectedEntry.date}-morningIntention`}
              rows={3}
              debounceMs={0}
              savedValue={selectedEntry.morningIntention}
              onPersist={(value) => persistNoteDraft("morningIntention", value)}
              onBlur={(event) => {
                void saveNoteOnBlur("morningIntention", event.currentTarget.value);
              }}
            />
          </label>
          <label className="stacked-field">
            <span>{t("editor.nightReflection")}</span>
            <PersistedTextarea
              key={`${selectedEntry.date}-nightReflection`}
              rows={3}
              debounceMs={0}
              savedValue={selectedEntry.nightReflection}
              onPersist={(value) => persistNoteDraft("nightReflection", value)}
              onBlur={(event) => {
                void saveNoteOnBlur("nightReflection", event.currentTarget.value);
              }}
            />
          </label>
          <label className="stacked-field">
            <span>{t("editor.tomorrowFocus")}</span>
            <PersistedTextarea
              key={`${selectedEntry.date}-tomorrowFocus`}
              rows={3}
              debounceMs={0}
              savedValue={selectedEntry.tomorrowFocus}
              onPersist={(value) => persistNoteDraft("tomorrowFocus", value)}
              onBlur={(event) => {
                void saveNoteOnBlur("tomorrowFocus", event.currentTarget.value);
              }}
            />
          </label>
        </div>
      </SectionCard>

      <SectionCard title={t("metrics.title")} subtitle={t("metrics.subtitle")}>
        <MetricGrid
          entry={selectedEntry}
          suggestionKeys={[...autoSuggestedMetricKeys]}
          suggestedValues={selectedEntry.suggestedMetrics}
          onChange={(key, value) => commitEntry(updateMetric(selectedEntry, key, value))}
        />
      </SectionCard>

      <SectionCard title={t("principles.title")} subtitle={t("principles.subtitle")}>
        <PrincipleChecklist
          entry={selectedEntry}
          onChange={(key, value) => commitEntry(updatePrinciple(selectedEntry, key, value))}
        />
      </SectionCard>

      <div className="form-actions">
        <button
          className="button button--primary"
          type="button"
          onClick={async () => {
            pendingEntryRef.current = selectedEntry;
            await flushPendingEntry();
          }}
        >
          {t("actions.save")}
        </button>
        <button
          className="button"
          type="button"
          onClick={() => commitEntry(applyRoutineTransition(selectedEntry, "reopen_day"))}
        >
          {t("actions.reopen")}
        </button>
        <button
          className="button"
          type="button"
          onClick={() => commitEntry(applyRoutineTransition(selectedEntry, "close_day"))}
        >
          {t("actions.close")}
        </button>
      </div>
    </div>
  );
};
