import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../../app/app-context";
import { useAsyncResource } from "../../app/use-latest-request";
import { savedMinutes, summarizeAiTrials, yearPlanFor } from "../../domain/commitments";
import type { AiTrial } from "../../domain/types";
import { addDays } from "../../lib/date";
import { SectionCard } from "../SectionCard";

const NUMBERS = ["estimated", "handsOn", "interruptions", "elapsed"] as const;
type Draft = Record<"category" | "passed" | (typeof NUMBERS)[number], string>;
const emptyDraft: Draft = {
  category: "",
  estimated: "",
  handsOn: "",
  interruptions: "",
  elapsed: "",
  passed: "",
};
const minutes = (value: string): number | null =>
  value.trim() === "" ? null : Math.max(0, Math.round(Number(value)));

/** Did AI give attention back? Minutes estimated against minutes really spent, over four weeks. */
export const AiTrialsCard = ({ weekStart }: { weekStart: string }) => {
  const { t } = useTranslation("commitments");
  const { repository, settings } = useAppContext();
  const enabled = yearPlanFor(settings.yearPlans, addDays(weekStart, 6)) !== null;
  const { data, reload } = useAsyncResource(
    weekStart,
    () =>
      enabled ? repository.listAiTrials(addDays(weekStart, -21), weekStart) : Promise.resolve([]),
    { refreshing: true },
  );
  const [draft, setDraft] = useState(emptyDraft);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [failed, setFailed] = useState(false);
  if (!enabled) return null;

  const trials = data ?? [];
  const week = trials.filter((trial) => trial.weekStartDate === weekStart);
  const summary = summarizeAiTrials(trials);
  const add = async () => {
    if (savingRef.current) return;
    const now = new Date().toISOString();
    const trial: AiTrial = {
      id: `ai-trial:${crypto.randomUUID()}`,
      weekStartDate: weekStart,
      category: draft.category.trim(),
      estimatedMinutes: minutes(draft.estimated),
      handsOnMinutes: minutes(draft.handsOn),
      interruptions: minutes(draft.interruptions),
      elapsedMinutes: minutes(draft.elapsed),
      passedReview: draft.passed === "" ? null : draft.passed === "yes",
      createdAt: now,
      updatedAt: now,
    };
    // One write at a time: a second tap would record the same task twice.
    savingRef.current = true;
    setSaving(true);
    setFailed(false);
    try {
      await repository.saveAiTrial(trial);
      setDraft(emptyDraft);
      await reload();
    } catch {
      setFailed(true);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <SectionCard title={t("ai.title")} subtitle={t("ai.subtitle")}>
      {summary.count > 0 ? (
        <p>
          {t("ai.summary", {
            count: summary.count,
            minutes: summary.savedMinutes,
            passed: summary.passed,
            reviewed: summary.reviewed,
          })}
        </p>
      ) : null}
      <details className="goal-details">
        <summary>{t("ai.add")}</summary>
        {week.length === 0 ? <p className="empty-copy">{t("ai.empty")}</p> : null}
        <ul className="commitment-list">
          {week.map((trial) => {
            const saved = savedMinutes(trial);
            return (
              <li key={trial.id} className="commitment-row">
                <span>
                  {trial.category}{" "}
                  <small>
                    {t("ai.line", {
                      estimated: trial.estimatedMinutes ?? "—",
                      handsOn: trial.handsOnMinutes ?? "—",
                    })}
                  </small>
                </span>
                <strong>{saved === null ? "—" : t("ai.saved", { minutes: saved })}</strong>
                <button
                  type="button"
                  className="button button--ghost"
                  aria-label={t("ai.remove", { name: trial.category })}
                  onClick={() => void repository.deleteAiTrial(trial.id).then(reload)}
                >
                  ×
                </button>
              </li>
            );
          })}
        </ul>
        <form
          className="commitment-fields"
          onSubmit={(event) => {
            event.preventDefault();
            if (draft.category.trim()) void add();
          }}
        >
          <label className="stacked-field">
            <span>{t("ai.category")}</span>
            <input
              type="text"
              disabled={saving}
              value={draft.category}
              onChange={(event) => setDraft({ ...draft, category: event.target.value })}
            />
          </label>
          {NUMBERS.map((field) => (
            <label key={field} className="stacked-field">
              <span>{t(`ai.${field}`)}</span>
              <input
                type="number"
                min={0}
                disabled={saving}
                value={draft[field]}
                onChange={(event) => setDraft({ ...draft, [field]: event.target.value })}
              />
            </label>
          ))}
          <label className="stacked-field">
            <span>{t("ai.passed")}</span>
            <select
              disabled={saving}
              value={draft.passed}
              onChange={(event) => setDraft({ ...draft, passed: event.target.value })}
            >
              <option value="">—</option>
              <option value="yes">{t("answer.yes")}</option>
              <option value="no">{t("answer.no")}</option>
            </select>
          </label>
          <button type="submit" className="button" disabled={saving || !draft.category.trim()}>
            {t("ai.add")}
          </button>
        </form>
        {failed ? <p role="alert">{t("ai.saveError")}</p> : null}
        <p className="muted-copy">{t("ai.note")}</p>
      </details>
    </SectionCard>
  );
};
