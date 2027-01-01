import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../../../app/app-context";
import {
  defaultHealthMergePreferences,
  type HealthMergePreferences,
  type HealthSource,
} from "../../../domain/health";
import {
  getGroupPrimarySource,
  HEALTH_PRECEDENCE_GROUP_IDS,
  HEALTH_PRECEDENCE_SOURCES,
  setGroupPrimarySource,
} from "../../../domain/health-precedence";

export interface HealthPrecedenceEditorProps {
  preferences: HealthMergePreferences;
  onSaved: () => Promise<void>;
}

export const HealthPrecedenceEditor = ({ preferences, onSaved }: HealthPrecedenceEditorProps) => {
  const { t } = useTranslation("settings");
  const { repository, notifyHealthDataChanged } = useAppContext();
  const titleId = useId();
  const [pending, setPending] = useState<HealthMergePreferences | null>(null);
  const [message, setMessage] = useState<"saved" | "saveError" | null>(null);
  const shown = pending ?? preferences;

  const save = async (next: HealthMergePreferences) => {
    setPending(next);
    setMessage(null);
    try {
      await repository.saveHealthMergePreferences(next);
      await onSaved();
      notifyHealthDataChanged();
      setMessage("saved");
    } catch {
      setMessage("saveError");
    } finally {
      setPending(null);
    }
  };

  return (
    <section className="field-card" aria-labelledby={titleId}>
      <h3 id={titleId} className="field-card__label">
        {t("health.precedence.title")}
      </h3>
      <p className="field-card__helper">{t("health.precedence.intro")}</p>
      {HEALTH_PRECEDENCE_GROUP_IDS.map((group) => {
        const primary = getGroupPrimarySource(shown, group);
        const hintId = `${titleId}-${group}`;
        return (
          <div key={group} className="stacked-field">
            <label className="stacked-field">
              <span>{t(`health.precedence.groups.${group}.label`)}</span>
              <select
                value={primary ?? ""}
                disabled={pending !== null}
                aria-describedby={hintId}
                onChange={(event) =>
                  void save(setGroupPrimarySource(shown, group, event.target.value as HealthSource))
                }
              >
                {primary === null ? (
                  <option value="" disabled>
                    {t("health.precedence.customOption")}
                  </option>
                ) : null}
                {HEALTH_PRECEDENCE_SOURCES.map((source) => (
                  <option key={source} value={source}>
                    {t(`health.sources.${source}.name`)}
                  </option>
                ))}
              </select>
            </label>
            <span id={hintId} className="field-card__helper">
              {primary === null
                ? t("health.precedence.custom")
                : t(`health.precedence.groups.${group}.default`)}
            </span>
          </div>
        );
      })}
      <div className="form-actions">
        <button
          className="button"
          type="button"
          disabled={pending !== null}
          onClick={() => void save(defaultHealthMergePreferences())}
        >
          {t("health.precedence.reset")}
        </button>
      </div>
      {message ? (
        <p role={message === "saveError" ? "alert" : "status"}>
          {t(`health.precedence.${message}`)}
        </p>
      ) : null}
    </section>
  );
};
