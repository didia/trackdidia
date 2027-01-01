import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../../app/app-context";
import { useLatestRequest } from "../../app/use-latest-request";
import {
  createWeeklyCommitment,
  measuredHours,
  plannedHoursOf,
  summarizeBudget,
  yearPlanFor,
} from "../../domain/commitments";
import type { WeeklyCommitment, WeeklyCommitmentPatch } from "../../domain/types";
import { addDays, formatDateLong } from "../../lib/date";
import { SectionCard } from "../SectionCard";
import { SegmentedToggle } from "../SegmentedToggle";
import { CommitInput } from "./CommitInput";
import { NumberField } from "./NumberField";

interface Loaded {
  week: string;
  rows: WeeklyCommitment[];
  measured: Record<string, number>;
}

const hours = (value: number) => value.toLocaleString("fr-FR", { maximumFractionDigits: 2 });

/** One card per responsibility, under the hours the week really has. */
export const ResponsibilitiesCard = ({ weekStart }: { weekStart: string }) => {
  const { t } = useTranslation("commitments");
  const { repository, settings, calendarDay } = useAppContext();
  const past = addDays(weekStart, 6) < calendarDay;
  const [ahead, setAhead] = useState(false);
  const week = ahead && past ? addDays(weekStart, 7) : weekStart;
  // The first week of a year may start in December: its last day says which plan it follows.
  const plan = yearPlanFor(settings.yearPlans, addDays(week, 6));
  const lines = plan?.budget.filter(({ kind }) => kind === "work") ?? [];
  const hasLines = lines.length > 0;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const loadedRef = useRef(loaded);
  loadedRef.current = loaded;
  /** The latest write of each row: an earlier one answering late must not be shown over it. */
  const turns = useRef(new Map<string, number>());
  const [failed, setFailed] = useState(false);
  /** `week:line:field` of the writes that did not go through, until one does. */
  const [unsaved, setUnsaved] = useState<ReadonlySet<string>>(new Set());
  const { run, invalidate } = useLatestRequest();

  useEffect(() => {
    if (!hasLines) return;
    setFailed(false);
    void run(async (signal) => {
      try {
        const [rows, entries, tasks, projects] = await Promise.all([
          repository.listWeeklyCommitments(week),
          repository.listTimeEntries({ from: week, to: addDays(week, 6) }),
          repository.listTasks({ includeCompleted: true }),
          repository.listProjects(),
        ]);
        if (!signal.isLatest()) return;
        const budget = yearPlanFor(settings.yearPlans, addDays(week, 6))?.budget ?? [];
        setLoaded({ week, rows, measured: measuredHours(budget, entries, tasks, projects) });
      } catch {
        if (signal.isLatest()) setFailed(true);
      }
    });
    return invalidate;
  }, [hasLines, invalidate, repository, run, settings.yearPlans, week]);

  if (!plan || !hasLines) return null;
  const current = loaded?.week === week ? loaded : null;
  const rowOf = (lineId: string) => current?.rows.find((row) => row.lineId === lineId);
  const save = (lineId: string, change: WeeklyCommitmentPatch) => {
    const latest = loadedRef.current;
    if (!latest || latest.week !== week) return;
    const show = (row: WeeklyCommitment) => {
      const shown = loadedRef.current;
      if (!shown || shown.week !== week) return;
      const next = {
        ...shown,
        rows: [...shown.rows.filter((other) => other.lineId !== lineId), row],
      };
      loadedRef.current = next;
      setLoaded(next);
    };
    show({
      ...(latest.rows.find((other) => other.lineId === lineId) ??
        createWeeklyCommitment(week, lineId)),
      ...change,
    });
    const key = `${week}:${lineId}`;
    const turn = (turns.current.get(key) ?? 0) + 1;
    turns.current.set(key, turn);
    // Only what you changed is written; the card then shows what is stored, other writers included.
    const fields = Object.keys(change).map((field) => `${key}:${field}`);
    const mark = (missed: boolean) =>
      setUnsaved((current) => {
        const next = new Set(current);
        for (const field of fields) {
          if (missed) next.add(field);
          else next.delete(field);
        }
        return next;
      });
    repository.patchWeeklyCommitment(week, lineId, change).then(
      (stored) => {
        mark(false);
        if (turns.current.get(key) === turn) show(stored);
      },
      async () => {
        mark(true);
        // The card goes back to what is stored: nothing unsaved is shown as saved.
        const rows = await repository.listWeeklyCommitments(week).catch(() => latest.rows);
        if (turns.current.get(key) !== turn) return;
        show(rows.find((row) => row.lineId === lineId) ?? createWeeklyCommitment(week, lineId));
      },
    );
  };
  const budget = summarizeBudget(plan, current?.rows);

  return (
    <SectionCard
      title={t("week.title")}
      subtitle={t("week.subtitle", { date: formatDateLong(week) })}
      aside={
        past ? (
          <SegmentedToggle
            options={[
              { value: "reviewed", label: t("week.reviewed") },
              { value: "next", label: t("week.next") },
            ]}
            value={ahead ? "next" : "reviewed"}
            onChange={(value) => setAhead(value === "next")}
          />
        ) : undefined
      }
    >
      {budget.overloaded ? (
        <p className="banner" role="status">
          {budget.free < 0
            ? t("week.overbooked", { over: hours(-budget.free) })
            : t("week.overloaded", { free: hours(budget.free), min: hours(plan.minFreeHours) })}
        </p>
      ) : null}
      <p>
        {t("week.budget", { committed: hours(budget.committed), free: hours(budget.free) })}{" "}
        <span className="muted-copy">
          {t("week.detail", {
            work: hours(budget.work),
            proposed: hours(budget.proposed),
            life: hours(budget.life),
          })}
        </span>
      </p>
      {failed || [...unsaved].some((field) => field.startsWith(`${week}:`)) ? (
        <p role="alert">{t("week.saveError")}</p>
      ) : null}
      {current
        ? lines.map((line) => {
            const row = rowOf(line.id);
            const planned = plannedHoursOf(line, row);
            const measured = current.measured[line.id];
            const named = (field: string) => t("week.field", { field, name: line.label });
            return (
              <details key={`${week}-${line.id}`} className="goal-details">
                <summary>
                  <strong>{line.label}</strong>{" "}
                  <span className="muted-copy">
                    {row?.actualHours == null
                      ? `${hours(planned)} h`
                      : t("week.hoursShort", {
                          actual: hours(row.actualHours),
                          planned: hours(planned),
                        })}
                    {line.confirmed ? "" : ` · ${t("week.proposed")}`}
                    {row?.promisedResult ? ` · ${row.promisedResult}` : ""}
                  </span>
                </summary>
                {line.evidence ? <p className="muted-copy">{line.evidence}</p> : null}
                <div className="commitment-fields">
                  <NumberField
                    label={t("week.planned")}
                    name={named(t("week.planned"))}
                    value={row?.plannedHours ?? null}
                    placeholder={hours(line.hours)}
                    max={168}
                    onCommit={(plannedHours) => save(line.id, { plannedHours })}
                  />
                  <NumberField
                    label={t("week.actual")}
                    name={named(t("week.actual"))}
                    value={row?.actualHours ?? null}
                    max={168}
                    onCommit={(actualHours) => save(line.id, { actualHours })}
                  />
                </div>
                {measured ? (
                  <p className="muted-copy">
                    {t("week.measured", { hours: hours(measured) })}{" "}
                    <button
                      type="button"
                      className="button button--ghost"
                      onClick={() => save(line.id, { actualHours: measured })}
                    >
                      {t("week.useMeasured")}
                    </button>
                  </p>
                ) : null}
                {(["promisedResult", "blocker", "nextAction"] as const).map((field) => {
                  const label = t(
                    field === "promisedResult" ? "week.promised" : (`week.${field}` as const),
                  );
                  return (
                    <label key={field} className="stacked-field">
                      <span>{label}</span>
                      <CommitInput
                        type="text"
                        aria-label={named(label)}
                        value={row?.[field] ?? ""}
                        onCommit={(value) => save(line.id, { [field]: value })}
                      />
                    </label>
                  );
                })}
                <div className="commitment-row">
                  <span>{t("week.delivered")}</span>
                  <div
                    className="toggle-group"
                    role="group"
                    aria-label={named(t("week.delivered"))}
                  >
                    {([true, false] as const).map((value) => (
                      <button
                        key={String(value)}
                        type="button"
                        aria-pressed={row?.done === value}
                        className={`toggle${value ? "" : " toggle--muted"}${row?.done === value ? " toggle--active" : ""}`}
                        onClick={() => save(line.id, { done: row?.done === value ? null : value })}
                      >
                        {t(value ? "answer.yes" : "answer.no")}
                      </button>
                    ))}
                  </div>
                </div>
              </details>
            );
          })
        : null}
    </SectionCard>
  );
};
