import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../../app/app-context";
import { useLatestRequest } from "../../app/use-latest-request";
import { principlesInList, yearListFor } from "../../domain/definitions";
import type { AnnualGoal, WeeklyCommitment } from "../../domain/types";
import {
  applyYearPlanSettings,
  parseYearPlanFile,
  type YearPlanFile,
} from "../../domain/year-plan-file";
import { buildWeekDates } from "../../domain/weekly-review";
import { SectionCard } from "../SectionCard";

interface Preview {
  file: YearPlanFile;
  goals: AnnualGoal[];
  weeks: WeeklyCommitment[];
}

/** Brings a plan in after showing what it changes. What already exists is never written over. */
export const PlanImport = ({ onImported }: { onImported: (year: string) => void }) => {
  const { t } = useTranslation("commitments");
  const { repository, settings, updateSettings } = useAppContext();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [onlyPlanned, setOnlyPlanned] = useState(true);
  const [message, setMessage] = useState<{ text: string; failed: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const { run } = useLatestRequest();

  // A file chosen while another is still being read takes its place.
  const read = (selected: File | undefined) => {
    if (!selected) return;
    setMessage(null);
    setPreview(null);
    void run(async (signal) => {
      const content = await selected.text();
      if (!signal.isLatest()) return;
      const parsed = parseYearPlanFile(content, settings);
      if ("error" in parsed) {
        const text = t(`plan.import.error.${parsed.error}`, {
          detail: parsed.detail ?? "",
        });
        setMessage({ text, failed: true });
        return;
      }
      const { file } = parsed;
      const [goals, ...stored] = await Promise.all([
        repository.listAnnualGoals(),
        ...[...new Set(file.weeks.map((row) => buildWeekDates(row.weekStartDate)))].map((week) =>
          repository.listWeeklyCommitments(week),
        ),
      ]);
      const goalIds = new Set(goals.map(({ id }) => id));
      const rowIds = new Set(
        stored.flat().map(({ weekStartDate, lineId }) => `${weekStartDate}:${lineId}`),
      );
      if (!signal.isLatest()) return;
      setPreview({
        file,
        goals: file.goals.filter(({ id }) => !goalIds.has(id)),
        weeks: file.weeks.filter(
          ({ weekStartDate, lineId }) => !rowIds.has(`${buildWeekDates(weekStartDate)}:${lineId}`),
        ),
      });
    });
  };

  const apply = async ({ file, goals, weeks }: Preview) => {
    setBusy(true);
    try {
      // The plan last: until it is there, nothing of it shows, and a second run finishes the rest.
      // What was written since the preview is skipped by the write itself.
      let skipped = 0;
      for (const goal of goals) {
        if (!(await repository.createAnnualGoalIfAbsent(goal))) skipped += 1;
      }
      for (const row of weeks) {
        if (!(await repository.createWeeklyCommitmentIfAbsent(row))) skipped += 1;
      }
      await updateSettings((current) => applyYearPlanSettings(current, file, { onlyPlanned }));
      setPreview(null);
      const done = t("plan.import.done");
      setMessage({
        text: skipped > 0 ? `${done} ${t("plan.import.skipped", { count: skipped })}` : done,
        failed: false,
      });
      onImported(file.year);
    } catch {
      setMessage({ text: t("plan.import.failed"), failed: true });
    } finally {
      setBusy(false);
    }
  };

  const hiddenNames = preview
    ? principlesInList(
        yearListFor(settings.yearLists, preview.file.year, settings.principles),
      ).flatMap(({ key, label }) => (preview.file.principles.hidden.includes(key) ? [label] : []))
    : [];

  return (
    <SectionCard title={t("plan.import.title")} subtitle={t("plan.import.subtitle")}>
      <label className="stacked-field">
        <span>{t("plan.import.file")}</span>
        <input
          type="file"
          accept=".json,application/json"
          disabled={busy}
          onChange={(event) => {
            const file = event.target.files?.[0];
            // Cleared so that choosing the same file again is seen.
            event.target.value = "";
            read(file);
          }}
        />
      </label>
      {message ? <p role={message.failed ? "alert" : "status"}>{message.text}</p> : null}
      {preview ? (
        <div className="section-stack">
          <p>
            {t("plan.import.found", {
              year: preview.file.year,
              commitments: preview.file.plan.commitments.length,
              lines: preview.file.plan.budget.length,
            })}
          </p>
          {settings.yearPlans[preview.file.year] ? (
            <p className="banner">{t("plan.import.replaces", { year: preview.file.year })}</p>
          ) : null}
          <p>
            {preview.goals.length > 0
              ? t("plan.import.goals", {
                  titles: preview.goals.map(({ title }) => title).join(" ; "),
                })
              : t("plan.import.goalsNone")}
          </p>
          {preview.weeks.length > 0 ? (
            <p>{t("plan.import.weeks", { count: preview.weeks.length })}</p>
          ) : null}
          {hiddenNames.length > 0 ? (
            <label className="switch-row">
              <input
                type="checkbox"
                checked={onlyPlanned}
                onChange={(event) => setOnlyPlanned(event.target.checked)}
              />
              <span>
                {t("plan.import.onlyPlanned", {
                  year: preview.file.year,
                  names: hiddenNames.join(", "),
                })}
              </span>
            </label>
          ) : null}
          <div className="form-actions">
            <button
              type="button"
              className="button button--primary"
              disabled={busy}
              onClick={() => void apply(preview)}
            >
              {t("plan.import.apply")}
            </button>
          </div>
        </div>
      ) : null}
    </SectionCard>
  );
};
