import { useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useAppContext } from "../app/app-context";
import { notifyGtdExternalChange } from "../app/gtd-external-change";
import { useGtdWorkspace } from "../app/use-gtd";
import { selectTodayTasks } from "../domain/today-tasks";
import { GtdTaskList } from "./gtd/GtdTaskList";
import { SectionCard } from "./SectionCard";

/** The work of the day, first on the Today page. */
export const TodayTasksCard = ({ date }: { date: string }) => {
  const { t } = useTranslation("today");
  const { pomodoro } = useAppContext();
  const workspace = useGtdWorkspace();
  const { late, today } = useMemo(
    () => selectTodayTasks(workspace.tasks, workspace.taskEvents, date),
    [date, workspace.taskEvents, workspace.tasks],
  );
  // Completing or removing a task here changes the day's counts further down the page, which
  // reload on the same signal as outside writes. Ids only, so that reload cannot re-trigger it.
  const activeIds = workspace.tasks.map((task) => task.id).join("\n");
  const previousIds = useRef<string | null>(null);
  useEffect(() => {
    if (workspace.loading) {
      return;
    }
    if (previousIds.current !== null && previousIds.current !== activeIds) {
      notifyGtdExternalChange();
    }
    previousIds.current = activeIds;
  }, [activeIds, workspace.loading]);

  const activeTaskId =
    pomodoro.state.activeSession?.kind === "focus"
      ? (pomodoro.state.activeSession.activeTaskId ?? null)
      : null;
  const groups = [
    { key: "late", title: t("tasks.late"), tasks: late },
    { key: "today", title: t("tasks.today"), tasks: today },
  ].filter((group) => group.tasks.length > 0);

  return (
    <SectionCard title={t("tasks.title")}>
      {workspace.loading ? null : groups.length === 0 ? (
        <p className="empty-copy">{t("tasks.empty")}</p>
      ) : (
        groups.map((group) => (
          <section key={group.key} className="today-tasks__group">
            <h3 className="schedule-section__title">{group.title}</h3>
            <GtdTaskList
              tasks={group.tasks}
              workspace={workspace}
              showBucket={false}
              onFocusPomodoro={async (taskId) => {
                await pomodoro.focusOnTask(taskId);
              }}
              activePomodoroTaskId={activeTaskId}
            />
          </section>
        ))
      )}
      <div className="section-actions">
        <Link className="button" to="/next-actions">
          {t("gtd.openNextActions")}
        </Link>
      </div>
    </SectionCard>
  );
};
