import { useTranslation } from "react-i18next";
import type { TimeAllocationRule } from "../../domain/time-allocation/types";
import { SectionCard } from "../SectionCard";
import { type Names, targetLabel } from "./format";

interface RulesSectionProps {
  rules: readonly TimeAllocationRule[];
  names: Names;
  onToggle: (rule: TimeAllocationRule) => void;
  onDelete: (id: string) => void;
}

export const RulesSection = ({ rules, names, onToggle, onDelete }: RulesSectionProps) => {
  const { t } = useTranslation("timeAllocation");

  return (
    <SectionCard title={t("rules.title")} subtitle={t("rules.subtitle")}>
      {rules.length === 0 ? (
        <p className="empty-copy">{t("rules.empty")}</p>
      ) : (
        <ul className="allocation-lines">
          {rules.map((rule) => (
            <li key={rule.id} className="allocation-entry">
              <strong>
                {t(`correct.field.${rule.field}`)} : {rule.pattern}
              </strong>
              <span>
                {rule.action === "ignore"
                  ? t("rules.ignore")
                  : t("rules.assign", { target: targetLabel(names, rule) })}
              </span>
              {rule.enabled ? null : <span className="muted-copy">{t("rules.disabled")}</span>}
              <button className="button button--ghost" type="button" onClick={() => onToggle(rule)}>
                {rule.enabled ? t("rules.disable") : t("rules.enable")}
              </button>
              <button
                className="button button--ghost"
                type="button"
                onClick={() => onDelete(rule.id)}
              >
                {t("rules.delete")}
              </button>
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
};
