import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { SlotOverride, TimeAllocationRuleInput } from "../../domain/time-allocation/types";
import type { Matcher, TargetOption } from "./corrections";

interface CorrectionControlsProps {
  /** Time range of the line, for accessible labels. */
  time: string;
  /** Selected option value; empty when the line is unassigned. */
  value: string;
  options: readonly TargetOption[];
  matchers: readonly Matcher[];
  onCorrect: (override: SlotOverride, rule: TimeAllocationRuleInput | null) => void;
}

const overrideFor = (option: TargetOption): SlotOverride => ({
  kind: "assign",
  ...option.target,
});

/**
 * One-click correction of a line. With "always apply" unticked, picking a target or "Ignorer"
 * applies at once; ticked, the matcher is chosen first and "Appliquer la règle" saves it.
 */
export const CorrectionControls = ({
  time,
  value,
  options,
  matchers,
  onCorrect,
}: CorrectionControlsProps) => {
  const { t } = useTranslation("timeAllocation");
  const [always, setAlways] = useState(false);
  const [matcherIndex, setMatcherIndex] = useState(0);
  const [editedPattern, setEditedPattern] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);

  const matcher = matchers[matcherIndex] ?? matchers[0];
  const pattern = editedPattern ?? matcher?.pattern ?? "";
  const selected = chosen ?? value;
  const selectedOption = options.find((option) => option.value === selected);

  const rule = (override: SlotOverride): TimeAllocationRuleInput | null => {
    if (!always || !matcher || !pattern.trim()) return null;
    return {
      field: matcher.field,
      pattern: pattern.trim(),
      action: override.kind === "ignore" ? "ignore" : "assign",
      projectId: override.kind === "assign" ? override.projectId : null,
      taskId: override.kind === "assign" ? override.taskId : null,
    };
  };
  const apply = (override: SlotOverride) => {
    onCorrect(override, rule(override));
    setChosen(null);
    setAlways(false);
    setEditedPattern(null);
  };

  return (
    <div className="allocation-correct">
      <div className="allocation-correct__row">
        <select
          aria-label={t("correct.target", { time })}
          value={selected}
          onChange={(event) => {
            setChosen(event.target.value);
            const option = options.find((item) => item.value === event.target.value);
            if (option && !always) apply(overrideFor(option));
          }}
        >
          <option value="" disabled>
            {t("correct.choose")}
          </option>
          {(["projects", "tasks"] as const).map((group) => (
            <optgroup key={group} label={t(`correct.${group}`)}>
              {options
                .filter((option) => option.group === group)
                .map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
            </optgroup>
          ))}
        </select>
        <button className="button" type="button" onClick={() => apply({ kind: "ignore" })}>
          {always ? t("correct.ignoreAlways") : t("correct.ignore")}
        </button>
        {matchers.length > 0 ? (
          <label className="switch-row">
            <input
              type="checkbox"
              checked={always}
              onChange={(event) => setAlways(event.target.checked)}
            />
            <span>{t("correct.always")}</span>
          </label>
        ) : null}
      </div>
      {always && matcher ? (
        <div className="allocation-correct__row">
          <label className="allocation-correct__field">
            <span>{t("correct.matcher")}</span>
            <select
              value={matcherIndex}
              onChange={(event) => {
                setMatcherIndex(Number(event.target.value));
                setEditedPattern(null);
              }}
            >
              {matchers.map((item, index) => (
                <option key={`${item.field}:${item.pattern}`} value={index}>
                  {t(`correct.field.${item.field}`)} : {item.pattern}
                </option>
              ))}
            </select>
          </label>
          <label className="allocation-correct__field">
            <span>{t("correct.pattern")}</span>
            <input value={pattern} onChange={(event) => setEditedPattern(event.target.value)} />
          </label>
          <button
            className="button button--primary"
            type="button"
            disabled={!selectedOption || !pattern.trim()}
            onClick={() => selectedOption && apply(overrideFor(selectedOption))}
          >
            {t("correct.applyRule")}
          </button>
        </div>
      ) : null}
    </div>
  );
};
