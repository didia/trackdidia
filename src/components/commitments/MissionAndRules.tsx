import { useTranslation } from "react-i18next";
import type { YearPlan } from "../../domain/types";

/** On demand: there when needed, out of the way the rest of the day. */
export const MissionAndRules = ({ plan }: { plan: YearPlan }) => {
  const { t } = useTranslation("commitments");
  if (!plan.mission.trim() && plan.rules.length === 0) return null;
  return (
    <details className="goal-details">
      <summary>{t("day.mission")}</summary>
      {plan.mission.trim() ? <p className="commitment-mission">{plan.mission}</p> : null}
      {plan.rules.length > 0 ? (
        <ul>
          {plan.rules.map((rule) => (
            <li key={rule}>{rule}</li>
          ))}
        </ul>
      ) : null}
    </details>
  );
};
