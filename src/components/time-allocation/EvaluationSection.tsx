import { useState } from "react";
import { useTranslation } from "react-i18next";
import { EVALUATION_TARGET } from "../../domain/time-allocation/evaluate";
import { formatDateMedium } from "../../lib/date";
import type { EvaluationReport } from "../../lib/time-allocation/service";
import { SectionCard } from "../SectionCard";

interface EvaluationSectionProps {
  disabled: boolean;
  evaluate: () => Promise<EvaluationReport>;
  describeError: (error: unknown) => string;
}

export const EvaluationSection = ({
  disabled,
  evaluate,
  describeError,
}: EvaluationSectionProps) => {
  const { t } = useTranslation("timeAllocation");
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<EvaluationReport | null>(null);
  const [error, setError] = useState("");
  const target = Math.round(EVALUATION_TARGET * 100);

  const run = async () => {
    setRunning(true);
    setError("");
    setReport(null);
    try {
      setReport(await evaluate());
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setRunning(false);
    }
  };

  return (
    <SectionCard title={t("evaluation.title")} subtitle={t("evaluation.subtitle", { target })}>
      <div className="form-actions">
        <button
          className="button"
          type="button"
          disabled={disabled || running}
          onClick={() => void run()}
        >
          {running ? t("evaluation.running") : t("evaluation.run")}
        </button>
      </div>
      {error ? <div className="banner banner--danger">{error}</div> : null}
      {report ? (
        <div role="status">
          {report.agreement === null ? (
            <p className="empty-copy">{t("evaluation.none")}</p>
          ) : (
            <>
              <p>
                <strong>
                  {t("evaluation.result", {
                    percent: Math.round(report.agreement * 100),
                    count: report.days.length,
                  })}
                </strong>{" "}
                {report.agreement >= EVALUATION_TARGET
                  ? t("evaluation.met")
                  : t("evaluation.unmet")}
              </p>
              <ul>
                {report.days.map((day) => (
                  <li key={day.date}>
                    {t("evaluation.day", {
                      date: formatDateMedium(day.date),
                      agree: day.agreeingSlots,
                      total: day.totalSlots,
                    })}
                  </li>
                ))}
              </ul>
            </>
          )}
          {report.failedDates.length > 0 ? (
            <p className="muted-copy">
              {t("evaluation.failed", { dates: report.failedDates.join(", ") })}
            </p>
          ) : null}
        </div>
      ) : null}
    </SectionCard>
  );
};
