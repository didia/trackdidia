import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useAppContext } from "../app/app-context";
import { notifyGtdExternalChange } from "../app/gtd-external-change";
import { useGtdWorkspace } from "../app/use-gtd";
import { prioritiesFor } from "../domain/priorities";
import { selectTodayTasks } from "../domain/today-tasks";
import { GtdTaskList } from "./gtd/GtdTaskList";
import { SectionCard } from "./SectionCard";

const MAX_PRIORITIES = 3;

/** The work of the day, first on the Today page. */
export const TodayTasksCard = ({ date }: { date: string }) => {
  const { t } = useTranslation("today");
  const { pomodoro, settings, updateSettings } = useAppContext();
  const workspace = useGtdWorkspace();
  const [picking, setPicking] = useState(false);
  const { late, today, followUps } = useMemo(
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

  const priorityIds = prioritiesFor(settings, date);
  const priorities = priorityIds.flatMap((id) => workspace.tasks.filter((task) => task.id === id));
  const candidates = workspace.tasks.filter(
    (task) => task.bucket === "next_action" || priorityIds.includes(task.id),
  );
  const togglePriority = (id: string) => {
    // Only tasks still open count towards the three; those already done stay picked, so that the
    // day can say how many of them were.
    const open = priorities.map((task) => task.id);
    const closed = priorityIds.filter((other) => !open.includes(other));
    const next = open.includes(id)
      ? open.filter((other) => other !== id)
      : [...open, id].slice(0, MAX_PRIORITIES);
    void updateSettings((current) => ({
      ...current,
      todayPriorities: { date, taskIds: [...closed, ...next] },
    }));
  };

  const activeTaskId =
    pomodoro.state.activeSession?.kind === "focus"
      ? (pomodoro.state.activeSession.activeTaskId ?? null)
      : null;
  const notPriority = (task: { id: string }) => !priorityIds.includes(task.id);
  const groups = [
    { key: "priorities", title: t("tasks.priorities"), tasks: priorities },
    { key: "late", title: t("tasks.late"), tasks: late.filter(notPriority) },
    { key: "today", title: t("tasks.today"), tasks: today.filter(notPriority) },
    { key: "followUps", title: t("tasks.followUps"), tasks: followUps.filter(notPriority) },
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
      {candidates.length > 0 ? (
        <div className="priority-picker">
          {/* The list is built only while open, so titles are not repeated on the page. */}
          <button
            type="button"
            className="button button--ghost"
            aria-expanded={picking}
            onClick={() => setPicking(!picking)}
          >
            {t("tasks.choose", { count: priorities.length, max: MAX_PRIORITIES })}
          </button>
          {picking ? (
            <ul>
              {candidates.map((task) => (
                <li key={task.id}>
                  <label className="switch-row">
                    <input
                      type="checkbox"
                      checked={priorityIds.includes(task.id)}
                      disabled={
                        !priorityIds.includes(task.id) && priorities.length >= MAX_PRIORITIES
                      }
                      onChange={() => togglePriority(task.id)}
                    />
                    <span>{task.title}</span>
                  </label>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      <div className="section-actions">
        <Link className="button" to="/next-actions">
          {t("gtd.openNextActions")}
        </Link>
      </div>
    </SectionCard>
  );
};
