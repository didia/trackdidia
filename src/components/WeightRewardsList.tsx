import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../app/app-context";
import { claimWeightReward } from "../domain/weight-milestones";
import { formatDateMedium } from "../lib/date";
import { formatExactWeight } from "../lib/format";

/** The rewards won and not enjoyed yet. Renders nothing when there is none. */
export const WeightRewardsList = () => {
  const { t } = useTranslation("weight");
  const { settings, updateSettings, calendarDay } = useAppContext();
  const [failed, setFailed] = useState(false);
  const waiting = (settings.weightMilestones?.unlocked ?? []).filter(
    ({ claimedOn }) => claimedOn === null,
  );
  if (waiting.length === 0) return null;

  const claim = (weightKg: number) => {
    setFailed(false);
    updateSettings((current) => ({
      ...current,
      weightMilestones:
        current.weightMilestones &&
        claimWeightReward(current.weightMilestones, weightKg, calendarDay),
    })).catch(() => setFailed(true));
  };

  return (
    <>
      <ul className="weight-rewards" aria-label={t("rewards.title")}>
        {waiting.map(({ weightKg, reward, reachedOn }) => {
          const weight = formatExactWeight(weightKg);
          return (
            <li key={weightKg}>
              <div>
                <strong>{reward}</strong>
                <span>{t("rewards.waiting", { weight, date: formatDateMedium(reachedOn) })}</span>
              </div>
              <button
                type="button"
                className="button"
                aria-label={t("rewards.claimLabel", { reward, weight })}
                onClick={() => claim(weightKg)}
              >
                {t("rewards.claim")}
              </button>
            </li>
          );
        })}
      </ul>
      {failed ? (
        <p className="field-error" role="alert">
          {t("rewards.failed")}
        </p>
      ) : null}
    </>
  );
};
