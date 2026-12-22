import { useTranslation } from "react-i18next";
import { principlesFor } from "../domain/definitions";
import type { DailyEntry, PrincipleKey } from "../domain/types";
import { t as translate } from "../i18n";
import { PrincipleTrend, useRecentDays } from "./RecentTrend";

interface PrincipleChecklistProps {
  entry: DailyEntry;
  keys?: PrincipleKey[];
  onChange: (key: PrincipleKey, value: boolean) => void;
}

export const PrincipleChecklist = ({ entry, keys, onChange }: PrincipleChecklistProps) => {
  const { t } = useTranslation("common");
  const tracked = principlesFor(entry.date);
  const days = useRecentDays(entry);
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
        return (
          <div className="principle-item" key={definition.key}>
            <div>
              <h3>{label}</h3>
              <p>{translate(`${definition.key}.helper`, { ns: "principles" })}</p>
              <PrincipleTrend days={days} principle={definition.key} />
            </div>
            <div className="toggle-group" role="group" aria-label={label}>
              <button
                type="button"
                aria-pressed={value === true}
                className={value === true ? "toggle toggle--active" : "toggle"}
                onClick={() => onChange(definition.key, true)}
              >
                {t("boolean.yes")}
              </button>
              <button
                type="button"
                aria-pressed={value === false}
                className={
                  value === false ? "toggle toggle--active toggle--muted" : "toggle toggle--muted"
                }
                onClick={() => onChange(definition.key, false)}
              >
                {t("boolean.no")}
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
};
