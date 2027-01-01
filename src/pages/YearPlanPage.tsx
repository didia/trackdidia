import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../app/app-context";
import { CommitInput } from "../components/commitments/CommitInput";
import { NumberField } from "../components/commitments/NumberField";
import { PlanImport } from "../components/commitments/PlanImport";
import { PageHeader } from "../components/PageHeader";
import { PersistedTextarea } from "../components/PersistedTextarea";
import { SectionCard } from "../components/SectionCard";
import { stampAfter, summarizeBudget, yearPlanFor } from "../domain/commitments";
import type { YearPlan } from "../domain/types";
import { t as translate } from "../i18n";

const LISTS = [
  { field: "rules", label: "plan.rules" },
  { field: "reviewQuestions", label: "plan.questions" },
  { field: "frictionTags", label: "plan.frictionTags" },
] as const;

const monthName = (index: number) =>
  new Date(2027, index, 1).toLocaleDateString("fr-FR", { month: "short" });
const hours = (value: number) => value.toLocaleString("fr-FR", { maximumFractionDigits: 2 });
const replaceAt = <T,>(items: readonly T[], index: number, value: T): T[] =>
  items.map((item, other) => (other === index ? value : item));

/** The plan of a year: every number and word of it can be changed here. */
export const YearPlanPage = () => {
  const { t } = useTranslation("commitments");
  const { settings, updateSettings, calendarDay } = useAppContext();
  const thisYear = calendarDay.slice(0, 4);
  const nextYear = String(Number(thisYear) + 1);
  const [year, setYear] = useState(() =>
    !settings.yearPlans[thisYear] && settings.yearPlans[nextYear] ? nextYear : thisYear,
  );
  const plan = yearPlanFor(settings.yearPlans, `${year}-01-01`);

  // The first change to a year copies the plan it was following, as for the lists of principles.
  const save = (change: (current: YearPlan) => Partial<YearPlan>) =>
    void updateSettings((all) => {
      const current = yearPlanFor(all.yearPlans, `${year}-01-01`);
      return current
        ? {
            ...all,
            yearPlans: {
              ...all.yearPlans,
              [year]: {
                ...current,
                ...change(current),
                updatedAt: stampAfter(all.yearPlans[year]?.updatedAt),
              },
            },
          }
        : all;
    });
  const budget = plan ? summarizeBudget(plan) : null;

  const months = (
    name: string,
    values: readonly number[],
    max: number,
    onCommit: (index: number, value: number) => void,
  ) => (
    <fieldset className="commitment-months">
      <legend>{name}</legend>
      {values.map((value, index) => (
        <NumberField
          key={monthName(index)}
          label={monthName(index)}
          name={t("plan.month", { name, month: monthName(index) })}
          value={value}
          max={max}
          onCommit={(next) => onCommit(index, next ?? 0)}
        />
      ))}
    </fieldset>
  );

  return (
    <div className="page">
      <PageHeader eyebrow={t("plan.eyebrow")} title={t("plan.title", { year })} />
      <label className="stacked-field">
        <span>{t("plan.year")}</span>
        <select value={year} onChange={(event) => setYear(event.target.value)}>
          {/* Every year with a plan stays reachable, and the one being edited is always listed. */}
          {[...new Set([thisYear, nextYear, year, ...Object.keys(settings.yearPlans)])]
            .sort()
            .map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
        </select>
      </label>

      {!plan ? <p className="empty-copy">{t("plan.empty")}</p> : null}

      {plan && budget ? (
        <div key={year} className="section-stack">
          <SectionCard title={t("plan.mission")}>
            <PersistedTextarea
              aria-label={t("plan.mission")}
              rows={6}
              savedValue={plan.mission}
              onPersist={(mission) => save(() => ({ mission }))}
            />
            {LISTS.map(({ field, label }) => (
              <details key={field} className="goal-details">
                <summary>{t(label)}</summary>
                <PersistedTextarea
                  aria-label={t(label)}
                  rows={Math.max(4, plan[field].length + 1)}
                  savedValue={plan[field].join("\n")}
                  onPersist={(value) =>
                    save(() => ({
                      [field]: value
                        .split("\n")
                        .map((line) => line.trim())
                        .filter(Boolean),
                    }))
                  }
                  debounceMs={60_000}
                />
              </details>
            ))}
          </SectionCard>

          <SectionCard title={t("plan.commitments")}>
            {plan.commitments.map((commitment) => (
              <details key={commitment.id} className="goal-details">
                <summary>{commitment.label}</summary>
                {(["label", "what", "when", "dueTime"] as const).map((field) => (
                  <label key={field} className="stacked-field">
                    <span>{t(`plan.${field}`)}</span>
                    <CommitInput
                      type={field === "dueTime" ? "time" : "text"}
                      value={commitment[field]}
                      onCommit={(value) => {
                        // A commitment without a name could not be read back.
                        if (field === "label" && !value) return;
                        save((current) => ({
                          commitments: current.commitments.map((other) =>
                            other.id === commitment.id ? { ...other, [field]: value } : other,
                          ),
                        }));
                      }}
                    />
                  </label>
                ))}
              </details>
            ))}
          </SectionCard>

          <SectionCard title={t("plan.months")}>
            {months(t("plan.adherence"), plan.adherenceTargets, 100, (index, value) =>
              save((current) => ({
                adherenceTargets: replaceAt(current.adherenceTargets, index, value),
              })),
            )}
            {plan.aims.map((aim) => (
              <div key={aim.key}>
                {months(
                  t("plan.aims", { name: translate(`${aim.key}.label`, { ns: "principles" }) }),
                  aim.months,
                  7,
                  (index, value) =>
                    save((current) => ({
                      aims: current.aims.map((other) =>
                        other.key === aim.key
                          ? { ...other, months: replaceAt(other.months, index, value) }
                          : other,
                      ),
                    })),
                )}
              </div>
            ))}
          </SectionCard>

          <SectionCard title={t("plan.budget")}>
            <p className={budget.overloaded ? "banner" : undefined}>
              {t("week.budget", { committed: hours(budget.committed), free: hours(budget.free) })}
            </p>
            <ul className="commitment-list">
              {plan.budget.map((line) => {
                const change = (patch: Partial<typeof line>) =>
                  save((current) => ({
                    budget: current.budget.map((other) =>
                      other.id === line.id ? { ...other, ...patch } : other,
                    ),
                  }));
                return (
                  <li key={line.id} className="commitment-row">
                    <span>
                      {line.label}
                      {line.evidence ? <small> {line.evidence}</small> : null}
                    </span>
                    <NumberField
                      label="h"
                      name={t("plan.hours", { name: line.label })}
                      value={line.hours}
                      max={168}
                      onCommit={(value) => change({ hours: value ?? 0 })}
                    />
                    {line.kind === "work" ? (
                      <input
                        type="checkbox"
                        aria-label={t("plan.confirmed", { name: line.label })}
                        title={t("plan.confirmed", { name: line.label })}
                        checked={line.confirmed}
                        onChange={(event) => change({ confirmed: event.target.checked })}
                      />
                    ) : null}
                  </li>
                );
              })}
            </ul>
            <NumberField
              label={t("plan.minFree")}
              value={plan.minFreeHours}
              max={168}
              onCommit={(value) => save(() => ({ minFreeHours: value ?? 0 }))}
            />
          </SectionCard>
        </div>
      ) : null}

      <PlanImport onImported={setYear} />
    </div>
  );
};
