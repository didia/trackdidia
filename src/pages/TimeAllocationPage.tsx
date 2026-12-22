import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useSearchParams } from "react-router-dom";
import { useAppContext } from "../app/app-context";
import { useGtdExternalChangeRevision } from "../app/gtd-external-change";
import { useLatestRequest } from "../app/use-latest-request";
import { PageHeader } from "../components/PageHeader";
import { SectionCard } from "../components/SectionCard";
import { ConfirmedEntries } from "../components/time-allocation/ConfirmedEntries";
import { buildTargetOptions } from "../components/time-allocation/corrections";
import { type CorrectLine, DayProposalView } from "../components/time-allocation/DayProposalView";
import { EvaluationSection } from "../components/time-allocation/EvaluationSection";
import { buildNames, formatMinutes } from "../components/time-allocation/format";
import { RulesSection } from "../components/time-allocation/RulesSection";
import { buildEntryDrafts } from "../domain/time-allocation/drafts";
import { buildDayProposal } from "../domain/time-allocation/engine";
import { TimeEntryOverlapError } from "../domain/time-allocation/entries";
import type {
  AiSlotSuggestion,
  DayProposal,
  SlotOverride,
  TimeAllocationRule,
  TimeEntry,
} from "../domain/time-allocation/types";
import type { Project, Task } from "../domain/types";
import { addDays, formatDateLong } from "../lib/date";
import { formatUnknownError, logDebug } from "../lib/debug";
import { askAiResidue, isAiResidueAllowed, residueItems } from "../lib/time-allocation/ai-residue";
import { RescueTimeIntervalError } from "../lib/time-allocation/rescuetime-interval";
import {
  confirmProposal,
  evaluateRecentDays,
  HISTORY_DAYS,
  loadDay,
  type LoadedDay,
  MAX_PERIOD_DAYS,
  MissingRescueTimeKeyError,
  periodDates,
  todayInAccountZone,
} from "../lib/time-allocation/service";
import { AiProviderError } from "../lib/ai/gateway";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

interface DayState {
  date: string;
  status: "waiting" | "loading" | "ready" | "error";
  error: string;
  loaded: LoadedDay | null;
  overrides: Record<string, SlotOverride>;
  aiSuggestions: Record<string, AiSlotSuggestion>;
  notice: string;
  busy: "" | "confirm" | "ai";
}

const emptyDay = (date: string): DayState => ({
  date,
  status: "waiting",
  error: "",
  loaded: null,
  overrides: {},
  aiSuggestions: {},
  notice: "",
  busy: "",
});

const writtenCount = (proposal: DayProposal): number =>
  buildEntryDrafts(proposal, { keepEvidence: false }).length;

export const TimeAllocationPage = () => {
  const { t } = useTranslation("timeAllocation");
  const { repository, settings, browserPreview, calendarDay } = useAppContext();
  const [searchParams, setSearchParams] = useSearchParams();
  const today = todayInAccountZone(settings);
  const queryDate = searchParams.get("date");
  const initialDate = queryDate && DATE_PATTERN.test(queryDate) ? queryDate : today;

  const [date, setDate] = useState(initialDate);
  const [from, setFrom] = useState(() => addDays(initialDate, -6));
  const [to, setTo] = useState(initialDate);
  const [days, setDays] = useState<DayState[]>([]);
  const [running, setRunning] = useState(false);
  const [rules, setRules] = useState<TimeAllocationRule[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [selected, setSelected] = useState<{ date: string; entries: TimeEntry[] } | null>(null);
  const [pageError, setPageError] = useState("");
  const latestRun = useLatestRequest();
  const latestSelected = useLatestRequest();
  const dateRef = useRef(date);
  dateRef.current = date;
  const externalGtdRevision = useGtdExternalChangeRevision();
  const autoRunDone = useRef(false);
  const dayLoads = useRef(new Map<string, number>());

  const hasKey = settings.rescuetimeApiKey.trim().length > 0;
  const timeZone = settings.timeAllocationTimeZone;

  const describeError = useCallback(
    (error: unknown): string => {
      if (error instanceof MissingRescueTimeKeyError) return t("errors.missingKey");
      if (error instanceof RescueTimeIntervalError) {
        return t(`errors.${error.code}`, { status: error.status ?? "?" });
      }
      logDebug("warn", "time-allocation", "Operation failed", formatUnknownError(error));
      return t("errors.unknown");
    },
    [t],
  );

  const updateDay = useCallback((day: string, change: (current: DayState) => DayState) => {
    setDays((current) => current.map((item) => (item.date === day ? change(item) : item)));
  }, []);

  /** Starts a load of a day: the returned check turns false once a newer one starts. */
  const claimDay = useCallback((day: string) => {
    const load = (dayLoads.current.get(day) ?? 0) + 1;
    dayLoads.current.set(day, load);
    return () => dayLoads.current.get(day) === load;
  }, []);

  const reloadReference = useCallback(async () => {
    const [nextProjects, nextTasks, nextRules] = await Promise.all([
      repository.listProjects(),
      repository.listTasks({ includeCompleted: true }),
      repository.listTimeAllocationRules(),
    ]);
    setProjects(nextProjects);
    setTasks(nextTasks);
    setRules(nextRules);
  }, [repository]);

  useEffect(() => {
    void reloadReference().catch((error) => setPageError(describeError(error)));
  }, [reloadReference, externalGtdRevision, describeError]);

  // Reads the date from a ref: a delete started on another date must not bring that date back.
  const reloadSelectedEntries = useCallback(
    () =>
      latestSelected.run(async (signal) => {
        const requested = dateRef.current;
        if (!DATE_PATTERN.test(requested)) return;
        const entries = await repository.listTimeEntries({ from: requested, to: requested });
        if (signal.isLatest()) setSelected({ date: requested, entries });
      }),
    [repository, latestSelected],
  );

  useEffect(() => {
    if (!DATE_PATTERN.test(date)) return;
    void reloadSelectedEntries().catch((error) => setPageError(describeError(error)));
  }, [reloadSelectedEntries, date, describeError]);

  /** Re-reads what is stored for every loaded day, without asking RescueTime again. */
  const refreshStored = useCallback(async () => {
    const fresh = await Promise.all(
      days
        .filter((day) => day.loaded)
        .map(async (day) => {
          const [entries, history] = await Promise.all([
            repository.listTimeEntries({
              from: addDays(day.date, -1),
              to: addDays(day.date, 1),
            }),
            repository.listTimeEntries({
              from: addDays(day.date, -HISTORY_DAYS),
              to: today > day.date ? today : day.date,
            }),
          ]);
          return { date: day.date, entries, history };
        }),
    );
    setDays((current) =>
      current.map((day) => {
        const found = fresh.find((item) => item.date === day.date);
        if (!found || !day.loaded) return day;
        const input = { ...day.loaded.input, entries: found.entries, history: found.history };
        return { ...day, loaded: { ...day.loaded, input } };
      }),
    );
    await reloadSelectedEntries();
  }, [days, repository, today, reloadSelectedEntries]);

  const runDays = useCallback(
    async (dates: string[]) => {
      if (!hasKey || dates.length === 0) return;
      setPageError("");
      setRunning(true);
      setDays(dates.map(emptyDay));
      // Retries still waiting for these days are now out of date.
      for (const day of dates) claimDay(day);
      await latestRun.run(async (signal) => {
        // One day at a time: RescueTime is rate limited and one failure must not lose the others.
        for (const [index, day] of dates.entries()) {
          updateDay(day, (current) => ({ ...current, status: "loading" }));
          try {
            const loaded = await loadDay(repository, settings, day);
            if (!signal.isLatest()) return;
            updateDay(day, (current) => ({ ...current, status: "ready", loaded }));
          } catch (error) {
            if (!signal.isLatest()) return;
            const message = describeError(error);
            // A refused key fails every remaining day the same way.
            const fatal =
              error instanceof MissingRescueTimeKeyError ||
              (error instanceof RescueTimeIntervalError && error.code === "auth");
            const failed = fatal ? dates.slice(index) : [day];
            setDays((current) =>
              current.map((item) =>
                failed.includes(item.date) ? { ...item, status: "error", error: message } : item,
              ),
            );
            if (fatal) break;
          }
        }
        setRunning(false);
      });
      await reloadReference().catch((error) => setPageError(describeError(error)));
    },
    [hasKey, latestRun, claimDay, updateDay, repository, settings, describeError, reloadReference],
  );

  // "Remplir ma journée" on a day view lands here with `run=1`.
  useEffect(() => {
    if (searchParams.get("run") !== "1" || autoRunDone.current) return;
    autoRunDone.current = true;
    const next = new URLSearchParams(searchParams);
    next.delete("run");
    setSearchParams(next, { replace: true });
    void runDays([initialDate]);
  }, [searchParams]);

  const retryDay = async (day: string) => {
    const isCurrent = claimDay(day);
    updateDay(day, (current) => ({ ...current, status: "loading", error: "" }));
    try {
      const loaded = await loadDay(repository, settings, day);
      if (!isCurrent()) return;
      updateDay(day, (current) => ({ ...current, status: "ready", loaded }));
    } catch (error) {
      if (!isCurrent()) return;
      updateDay(day, (current) => ({
        ...current,
        status: "error",
        error: describeError(error),
      }));
    }
  };

  const proposals = useMemo(() => {
    const result = new Map<string, DayProposal>();
    for (const day of days) {
      if (day.status !== "ready" || !day.loaded) continue;
      result.set(
        day.date,
        buildDayProposal(
          { ...day.loaded.input, rules },
          { overrides: day.overrides, aiSuggestions: day.aiSuggestions },
        ),
      );
    }
    return result;
  }, [days, rules]);

  const names = useMemo(() => buildNames(projects, tasks), [projects, tasks]);

  const optionsFor = (day: DayState) => {
    const dayTasks = new Set(day.loaded?.input.dayTaskIds ?? []);
    return buildTargetOptions(
      projects,
      tasks.filter((task) => task.status === "active" || dayTasks.has(task.id)),
    );
  };

  const correct =
    (day: string): CorrectLine =>
    (slotStarts, override, rule) => {
      updateDay(day, (current) => ({
        ...current,
        notice: "",
        overrides: {
          ...current.overrides,
          ...Object.fromEntries(slotStarts.map((start) => [start, override])),
        },
      }));
      if (!rule) return;
      void repository
        .saveTimeAllocationRule(rule)
        .then(reloadReference)
        .catch((error) => {
          logDebug("warn", "time-allocation", "Rule save failed", formatUnknownError(error));
          setPageError(t("errors.save"));
        });
    };

  const confirmDay = async (day: string, proposal: DayProposal) => {
    updateDay(day, (current) => ({ ...current, notice: "", error: "" }));
    try {
      const saved = await confirmProposal(repository, settings, proposal);
      updateDay(day, (current) => ({
        ...current,
        overrides: {},
        aiSuggestions: {},
        notice: t("day.saved", { count: saved.length }),
      }));
    } catch (error) {
      logDebug("warn", "time-allocation", "Confirmation failed", formatUnknownError(error));
      updateDay(day, (current) => ({
        ...current,
        error: t(error instanceof TimeEntryOverlapError ? "errors.overlap" : "errors.confirm"),
      }));
    }
  };

  const confirmDays = async (targets: { date: string; proposal: DayProposal }[]) => {
    const dates = new Set(targets.map((target) => target.date));
    const setBusy = (value: DayState["busy"]) =>
      setDays((current) =>
        current.map((day) => (dates.has(day.date) ? { ...day, busy: value } : day)),
      );
    // Busy until the stored entries are re-read: until then the preview is out of date.
    setBusy("confirm");
    try {
      for (const target of targets) {
        await confirmDay(target.date, target.proposal);
      }
      await refreshStored();
    } catch (error) {
      setPageError(describeError(error));
    } finally {
      setBusy("");
    }
  };

  const askAi = async (day: DayState, proposal: DayProposal) => {
    updateDay(day.date, (current) => ({ ...current, busy: "ai", notice: "", error: "" }));
    try {
      const suggestions = await askAiResidue(settings, proposal, day.loaded?.input.projects ?? []);
      updateDay(day.date, (current) => ({
        ...current,
        busy: "",
        aiSuggestions: { ...current.aiSuggestions, ...suggestions },
        notice: t(Object.keys(suggestions).length > 0 ? "day.aiDone" : "day.aiNothing"),
      }));
    } catch (error) {
      // The provider's message is not logged: it may quote the request.
      logDebug(
        "warn",
        "time-allocation",
        "AI suggestion failed",
        error instanceof Error ? error.name : "unknown",
      );
      const reason = error instanceof AiProviderError ? ` ${error.message}` : "";
      updateDay(day.date, (current) => ({
        ...current,
        busy: "",
        error: `${t("errors.ai")}${reason}`,
      }));
    }
  };

  const storedChange = async (change: () => Promise<unknown>) => {
    setPageError("");
    try {
      await change();
      await refreshStored();
    } catch (error) {
      logDebug("warn", "time-allocation", "Change failed", formatUnknownError(error));
      setPageError(t("errors.save"));
    }
  };

  const entriesList = (entries: TimeEntry[]) => (
    <ConfirmedEntries
      entries={entries}
      timeZone={timeZone}
      names={names}
      onDelete={(id) => void storedChange(() => repository.deleteTimeEntry(id))}
      onUndoBatch={(batchId) => void storedChange(() => repository.deleteTimeEntryBatch(batchId))}
    />
  );

  const confirmable = days.flatMap((day) => {
    const proposal = proposals.get(day.date);
    return proposal && writtenCount(proposal) > 0 ? [{ date: day.date, proposal }] : [];
  });
  const busy = days.some((day) => day.busy !== "");
  const period = DATE_PATTERN.test(from) && DATE_PATTERN.test(to) ? periodDates(from, to) : [];
  const periodCapped = period.length === MAX_PERIOD_DAYS && addDays(from, MAX_PERIOD_DAYS - 1) < to;
  const aiAllowed = isAiResidueAllowed(settings);

  return (
    <div className="page">
      <PageHeader eyebrow={t("hero.eyebrow")} title={t("hero.title")} copy={t("hero.copy")} />

      {browserPreview ? <div className="banner">{t("controls.browserPreview")}</div> : null}
      {hasKey ? null : (
        <div className="banner" role="alert">
          {t("controls.missingKey")}{" "}
          <Link to="/parametres?section=connexions">{t("controls.openSettings")}</Link>
        </div>
      )}
      {pageError ? (
        <div className="banner banner--danger" role="alert">
          {pageError}
        </div>
      ) : null}

      <SectionCard title={t("controls.title")} subtitle={t("controls.subtitle")}>
        <div className="allocation-controls">
          <label className="stacked-field">
            <span>{t("controls.date")}</span>
            <input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
          </label>
          <button
            className="button button--primary"
            type="button"
            disabled={!hasKey || running || busy || !DATE_PATTERN.test(date)}
            onClick={() => void runDays([date])}
          >
            {t("fillDay")}
          </button>
        </div>
        <div className="allocation-controls">
          <label className="stacked-field">
            <span>{t("controls.from")}</span>
            <input type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
          </label>
          <label className="stacked-field">
            <span>{t("controls.to")}</span>
            <input type="date" value={to} onChange={(event) => setTo(event.target.value)} />
          </label>
          <button
            className="button"
            type="button"
            disabled={!hasKey || running || busy || period.length === 0}
            onClick={() => void runDays(period)}
          >
            {t("fillPeriod")}
          </button>
        </div>
        {from && to && from > to ? (
          <p className="field-error">{t("controls.invalidPeriod")}</p>
        ) : null}
        {periodCapped ? (
          <p className="muted-copy">{t("controls.periodCapped", { count: MAX_PERIOD_DAYS })}</p>
        ) : null}
        <p className="muted-copy">{t("controls.timeZone", { zone: timeZone })}</p>
      </SectionCard>

      {days.length > 1 && confirmable.length > 0 ? (
        <div className="form-actions">
          <button
            className="button button--primary"
            type="button"
            disabled={running || busy}
            onClick={() => void confirmDays(confirmable)}
          >
            {t("day.confirmAll")}
          </button>
        </div>
      ) : null}

      {days.map((day) => {
        const proposal = proposals.get(day.date);
        const loaded = day.loaded;
        const count = proposal ? writtenCount(proposal) : 0;
        const blockMinutes = proposal?.blocks.reduce((sum, block) => sum + block.minutes, 0) ?? 0;
        const corrected = Object.keys(day.overrides).length > 0;

        return (
          <SectionCard
            key={day.date}
            title={formatDateLong(day.date)}
            subtitle={
              proposal
                ? t(proposal.mode === "recent" ? "day.modeRecent" : "day.modePast")
                : undefined
            }
          >
            {day.status === "waiting" ? <p className="empty-copy">{t("day.waiting")}</p> : null}
            {day.status === "loading" ? <p role="status">{t("day.loading")}</p> : null}
            {day.error ? (
              <div className="banner banner--danger" role="alert">
                {day.error}
              </div>
            ) : null}
            {day.status === "error" ? (
              <div className="form-actions">
                <button className="button" type="button" onClick={() => void retryDay(day.date)}>
                  {t("day.retry")}
                </button>
              </div>
            ) : null}
            {day.notice ? (
              <div className="banner" role="status">
                {day.notice}
              </div>
            ) : null}
            {loaded && loaded.failedRepos.length > 0 ? (
              <div className="banner">
                {t("day.failedRepos", { repos: loaded.failedRepos.join(", ") })}
              </div>
            ) : null}

            {proposal && loaded ? (
              <>
                {proposal.reconciliation.importedSeconds === 0 ? (
                  <p className="empty-copy">{t("day.empty")}</p>
                ) : (
                  // A correction made while saving would be dropped with the saved snapshot.
                  <fieldset className="allocation-fieldset" disabled={day.busy === "confirm"}>
                    <DayProposalView
                      proposal={proposal}
                      names={names}
                      options={optionsFor(day)}
                      onCorrect={correct(day.date)}
                    />
                  </fieldset>
                )}

                <div className="form-actions allocation-day__actions">
                  <button
                    className="button button--primary"
                    type="button"
                    disabled={count === 0 || busy}
                    onClick={() => void confirmDays([{ date: day.date, proposal }])}
                  >
                    {day.busy === "confirm"
                      ? t("day.confirming")
                      : count === 0
                        ? t("day.nothingToConfirm")
                        : proposal.blocks.length === 0
                          ? t("day.confirmIgnores")
                          : t("day.confirm", {
                              count: proposal.blocks.length,
                              duration: formatMinutes(blockMinutes),
                            })}
                  </button>
                  {corrected ? (
                    <button
                      className="button"
                      type="button"
                      disabled={day.busy === "confirm"}
                      onClick={() =>
                        updateDay(day.date, (current) => ({ ...current, overrides: {} }))
                      }
                    >
                      {t("day.resetCorrections")}
                    </button>
                  ) : null}
                  {aiAllowed && residueItems(proposal).length > 0 ? (
                    <button
                      className="button"
                      type="button"
                      disabled={busy}
                      onClick={() => void askAi(day, proposal)}
                    >
                      {day.busy === "ai" ? t("day.askingAi") : t("day.askAi")}
                    </button>
                  ) : null}
                </div>
                {aiAllowed && residueItems(proposal).length > 0 ? (
                  <p className="muted-copy">{t("day.aiNotice")}</p>
                ) : null}

                <h3>{t("entries.title")}</h3>
                {entriesList(loaded.input.entries.filter((entry) => entry.date === day.date))}
              </>
            ) : null}
          </SectionCard>
        );
      })}

      {days.some((day) => day.date === date && day.status === "ready") ||
      !DATE_PATTERN.test(date) ? null : (
        <SectionCard title={t("entries.titleFor", { date: formatDateLong(date) })}>
          {selected?.date === date ? (
            entriesList(selected.entries)
          ) : (
            <p role="status">{t("entries.loading")}</p>
          )}
        </SectionCard>
      )}

      <RulesSection
        rules={rules}
        names={names}
        onToggle={(rule) =>
          void storedChange(async () => {
            await repository.saveTimeAllocationRule({ ...rule, enabled: !rule.enabled });
            await reloadReference();
          })
        }
        onDelete={(id) =>
          void storedChange(async () => {
            await repository.deleteTimeAllocationRule(id);
            await reloadReference();
          })
        }
      />

      <EvaluationSection
        key={calendarDay}
        disabled={!hasKey}
        evaluate={() => evaluateRecentDays(repository, settings)}
        describeError={describeError}
      />
    </div>
  );
};
