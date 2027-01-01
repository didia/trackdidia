import { useTranslation } from "react-i18next";
import { buildEntrySummary, deriveStatusLabel, isPrincipleAnswered } from "../domain/daily-entry";
import { principlesFor } from "../domain/definitions";
import type { DailyEntry } from "../domain/types";
import { formatPercent } from "../lib/format";

export const EntrySummaryStrip = ({ entry }: { entry: DailyEntry }) => {
  const { t } = useTranslation("today");
  const summary = buildEntrySummary(entry);

  return (
    <div className="summary-strip">
      <article className="summary-pill">
        <span>{t("summary.status")}</span>
        <strong>{deriveStatusLabel(entry.status)}</strong>
      </article>
      {/* A score on unanswered principles reads as failure, so count answers until the day closes. */}
      <article className="summary-pill">
        <span>{entry.status === "closed" ? t("summary.discipline") : t("summary.principles")}</span>
        <strong>
          {entry.status === "closed"
            ? formatPercent(summary.disciplineScore)
            : t("summary.answered", {
                count: principlesFor(entry.date).filter(({ key }) =>
                  isPrincipleAnswered(entry, key),
                ).length,
                total: principlesFor(entry.date).length,
              })}
        </strong>
      </article>
      <article className="summary-pill">
        <span>{t("summary.tasksCompleted")}</span>
        <strong>{formatPercent(summary.taskCompletionPercent)}</strong>
      </article>
    </div>
  );
};
