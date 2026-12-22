import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../app/app-context";
import { buildFocusByProject, type ProjectFocus } from "../domain/weekly-focus";
import { addDays, formatSecondsCompact } from "../lib/date";
import { SectionCard } from "./SectionCard";

/** Where the week's focus time went. Hidden for a week without any. */
export const WeeklyFocusCard = ({ weekStartDate }: { weekStartDate: string }) => {
  const { t } = useTranslation("reviews");
  const { repository } = useAppContext();
  const [rows, setRows] = useState<ProjectFocus[]>([]);

  useEffect(() => {
    let cancelled = false;
    setRows([]);
    const days = Array.from({ length: 7 }, (_, index) => addDays(weekStartDate, index));
    void Promise.all([
      Promise.all(days.map((day) => repository.listPomodoroTaskSummaries(day))),
      repository.listProjects(),
    ]).then(([summaries, projects]) => {
      if (!cancelled) setRows(buildFocusByProject(summaries, projects));
    });
    return () => {
      cancelled = true;
    };
  }, [repository, weekStartDate]);

  if (rows.length === 0) {
    return null;
  }

  return (
    <SectionCard title={t("weekly.focus.title")} subtitle={t("weekly.focus.subtitle")}>
      <ul className="focus-lines">
        {rows.map((row) => (
          <li key={row.projectId ?? "none"}>
            <span>{row.title ?? t("weekly.focus.noProject")}</span>
            <strong>{formatSecondsCompact(row.totalSeconds)}</strong>
          </li>
        ))}
      </ul>
    </SectionCard>
  );
};
