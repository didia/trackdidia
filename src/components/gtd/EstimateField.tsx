import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOptionalAppContext } from "../../app/app-context";
import {
  ESTIMATE_CHOICES,
  normalizeEstimate,
  suggestEstimateMinutes,
} from "../../domain/task-estimate";
import type { Task } from "../../domain/types";
import { addDays, getTodayDate } from "../../lib/date";
import { logDebug } from "../../lib/debug";

/** How far back focus time is read for the suggestion. */
const HISTORY_DAYS = 365;

interface EstimateFieldProps {
  task: Task;
  onChange: (minutes: number | null) => void;
}

/** The expected duration of a task: quick choices, any other number, and a suggestion when empty. */
export const EstimateField = ({ task, onChange }: EstimateFieldProps) => {
  const { t } = useTranslation("gtd");
  const repository = useOptionalAppContext()?.repository;
  const [suggestion, setSuggestion] = useState<number | null>(null);
  const value = task.estimateMinutes ?? null;
  const { id, projectId } = task;

  useEffect(() => {
    setSuggestion(null);
    if (!repository || !projectId || value !== null) return;
    let cancelled = false;
    const load = async () => {
      const today = getTodayDate();
      const [tasks, sessions] = await Promise.all([
        repository.listTasks({ projectId, includeCompleted: true }),
        repository.listPomodoroSessionsBetween(addDays(today, -HISTORY_DAYS), today),
      ]);
      if (!cancelled) setSuggestion(suggestEstimateMinutes({ id, projectId }, tasks, sessions));
    };
    void load().catch((error) =>
      logDebug("warn", "gtd.estimate", "Failed to suggest a duration", error),
    );
    return () => {
      cancelled = true;
    };
  }, [repository, id, projectId, value]);

  return (
    <fieldset className="stacked-field task-card__estimate">
      <legend>{t("task.estimate")}</legend>
      <div className="task-card__contexts">
        {ESTIMATE_CHOICES.map((minutes) => (
          <button
            key={minutes}
            type="button"
            aria-pressed={value === minutes}
            className={`tag-chip${value === minutes ? " tag-chip--active" : ""}`}
            onClick={() => onChange(value === minutes ? null : minutes)}
          >
            {t("task.estimateMinutes", { count: minutes })}
          </button>
        ))}
        <input
          type="number"
          min={1}
          step={5}
          aria-label={t("task.estimateOther")}
          placeholder={t("task.estimateOther")}
          value={value ?? ""}
          onChange={(event) => onChange(normalizeEstimate(event.target.value))}
        />
        {value === null && suggestion !== null ? (
          <button type="button" className="tag-chip" onClick={() => onChange(suggestion)}>
            {t("task.estimateSuggestion", { count: suggestion })}
          </button>
        ) : null}
      </div>
    </fieldset>
  );
};
