import { useTranslation } from "react-i18next";
import { useAppContext } from "../../app/app-context";
import type { WorkHours } from "../../domain/day-plan";
import { SectionCard } from "../SectionCard";

const WEEK = [0, 1, 2, 3, 4, 5, 6] as const;

/** The hours a day plan may fill. */
export const DayPlanSection = () => {
  const { t } = useTranslation("settings");
  const { settings, updateSettings } = useAppContext();
  const hours = settings.workHours;
  const change = (part: Partial<WorkHours>) =>
    void updateSettings((current) => ({
      ...current,
      workHours: { ...current.workHours, ...part },
    }));

  return (
    <SectionCard title={t("dayPlan.title")} subtitle={t("dayPlan.subtitle")}>
      <fieldset className="stacked-field">
        <legend>{t("dayPlan.days")}</legend>
        <div className="task-card__contexts">
          {WEEK.map((day) => {
            const on = hours.days.includes(day);
            return (
              <button
                key={day}
                type="button"
                aria-pressed={on}
                className={`tag-chip${on ? " tag-chip--active" : ""}`}
                onClick={() =>
                  change({
                    days: on
                      ? hours.days.filter((other) => other !== day)
                      : [...hours.days, day].sort(),
                  })
                }
              >
                {t(`dayPlan.weekday.${day}`)}
              </button>
            );
          })}
        </div>
      </fieldset>
      <div className="settings-form">
        {(["start", "end"] as const).map((bound) => (
          <label className="stacked-field" key={bound}>
            <span>{t(`dayPlan.${bound}`)}</span>
            <input
              type="time"
              value={hours[bound]}
              onChange={(event) => {
                if (event.target.value) change({ [bound]: event.target.value });
              }}
            />
          </label>
        ))}
      </div>
      {hours.end <= hours.start ? (
        <p className="field-card__helper" role="alert">
          {t("dayPlan.invalid")}
        </p>
      ) : null}
    </SectionCard>
  );
};
