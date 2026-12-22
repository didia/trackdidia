import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useAppContext } from "../app/app-context";
import { findIdleGoals, type IdleGoal } from "../domain/goal-projects";
import { addDays } from "../lib/date";
import { SectionCard } from "./SectionCard";

/** Goals linked to a project that did not move this week. Hidden when there is none. */
export const IdleGoalsCard = ({ weekStartDate }: { weekStartDate: string }) => {
  const { t } = useTranslation("reviews");
  const { repository, settings } = useAppContext();
  const [idle, setIdle] = useState<IdleGoal[]>([]);
  const links = settings.goalProjectLinks;

  useEffect(() => {
    let cancelled = false;
    setIdle([]);
    if (Object.keys(links).length === 0) {
      return;
    }
    const days = Array.from({ length: 7 }, (_, index) => addDays(weekStartDate, index));
    void Promise.all([
      repository.listAnnualGoals(),
      repository.listProjects(),
      repository.listTasks({ includeCompleted: true, status: "completed" }),
      Promise.all(days.map((day) => repository.listPomodoroTaskSummaries(day))),
    ]).then(([goals, projects, completedTasks, focus]) => {
      if (!cancelled) {
        setIdle(
          findIdleGoals({
            goals,
            links,
            projects,
            completedTasks,
            focus: focus.flat(),
            startDate: weekStartDate,
            endDate: days[6],
          }),
        );
      }
    });
    return () => {
      cancelled = true;
    };
  }, [links, repository, weekStartDate]);

  return idle.length === 0 ? null : (
    <SectionCard title={t("weekly.idleGoals.title")} subtitle={t("weekly.idleGoals.subtitle")}>
      <ul className="focus-lines">
        {idle.map((goal) => (
          <li key={goal.goalId}>
            <span>{goal.goalTitle}</span>
            <Link to={`/projects/${goal.projectId}`}>{goal.projectTitle}</Link>
          </li>
        ))}
      </ul>
    </SectionCard>
  );
};
