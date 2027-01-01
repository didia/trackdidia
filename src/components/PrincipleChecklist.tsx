import { useTranslation } from "react-i18next";
import type { PrincipleEvidence } from "../domain/assistant/principle-evidence";
import { useOptionalAppContext } from "../app/app-context";
import { isNotApplicable, plannedPrincipleKeys, yearPlanFor } from "../domain/commitments";
import { principlesFor } from "../domain/definitions";
import type { DailyEntry, PrincipleAnswer, PrincipleKey } from "../domain/types";
import { t as translate } from "../i18n";
import { PrincipleTrend, useRecentDays } from "./RecentTrend";

interface PrincipleChecklistProps {
  entry: DailyEntry;
  keys?: PrincipleKey[];
  /** Highlights one answer and says why; the tap that stores it stays the user's. */
  suggestions?: Partial<Record<PrincipleKey, PrincipleEvidence>>;
  onChange: (key: PrincipleKey, value: PrincipleAnswer) => void;
}

export const PrincipleChecklist = ({
  entry,
  keys,
  suggestions,
  onChange,
}: PrincipleChecklistProps) => {
  const { t } = useTranslation("common");
  const tracked = principlesFor(entry.date);
  const days = useRecentDays(entry);
  // Only what a year plan asks about can be marked as not applicable.
  const planned = plannedPrincipleKeys(
    yearPlanFor(useOptionalAppContext()?.settings.yearPlans ?? {}, entry.date),
  );
  const definitions = keys
    ? keys
        .map((key) => tracked.find((definition) => definition.key === key))
        .filter((definition): definition is (typeof tracked)[number] => Boolean(definition))
    : tracked;

  return (
    <div className="principle-list">
      {definitions.map((definition) => {
        const value = entry.principleChecks[definition.key];
        const label = translate(`${definition.key}.label`, { ns: "principles" });
        const notApplicable = isNotApplicable(entry, definition.key);
        const suggestion =
          value === null && !notApplicable ? suggestions?.[definition.key] : undefined;
        const suggested = (answer: boolean) =>
          suggestion?.answer === answer ? " toggle--suggested" : "";
        return (
          <div className="principle-item" key={definition.key}>
            <div>
              <h3>{label}</h3>
              <p>{translate(`${definition.key}.helper`, { ns: "principles" })}</p>
              <PrincipleTrend days={days} principle={definition.key} />
              {suggestion ? (
                <p className="principle-suggestion">
                  {t(`suggestion.${suggestion.reason}`, {
                    ...suggestion,
                    answer: t(suggestion.answer ? "boolean.yes" : "boolean.no"),
                  })}
                </p>
              ) : null}
            </div>
            <div className="toggle-group" role="group" aria-label={label}>
              <button
                type="button"
                aria-pressed={value === true}
                className={value === true ? "toggle toggle--active" : `toggle${suggested(true)}`}
                onClick={() => onChange(definition.key, true)}
              >
                {t("boolean.yes")}
              </button>
              <button
                type="button"
                aria-pressed={value === false}
                className={
                  value === false
                    ? "toggle toggle--active toggle--muted"
                    : `toggle toggle--muted${suggested(false)}`
                }
                onClick={() => onChange(definition.key, false)}
              >
                {t("boolean.no")}
              </button>
              {planned.has(definition.key) ? (
                <button
                  type="button"
                  aria-pressed={notApplicable}
                  className={`toggle toggle--ghost${notApplicable ? " toggle--active" : ""}`}
                  onClick={() => onChange(definition.key, notApplicable ? null : "not_applicable")}
                >
                  {t("boolean.notApplicable")}
                </button>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
};
