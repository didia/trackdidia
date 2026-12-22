import { Link } from "react-router-dom";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../app/app-context";
import { useGtdWorkspace } from "../app/use-gtd";
import { useSessionState } from "../app/use-session-state";
import { isRelationshipDrawTask } from "../lib/relationship-draws";
import { useTaskSelection } from "../app/use-task-selection";
import { BulkTaskToolbar } from "../components/BulkTaskToolbar";
import { GtdHealthStrip } from "../components/gtd/GtdHealthStrip";
import { GtdTaskList } from "../components/gtd/GtdTaskList";
import { PageHeader } from "../components/PageHeader";
import { QuickAddForm } from "../components/QuickAddForm";
import { ContextFilterChips } from "../components/ContextFilterChips";
import { SectionCard } from "../components/SectionCard";
import type { Task } from "../domain/types";
import { getTodayDate } from "../lib/date";
import { effectiveTaskContextIds } from "../lib/gtd/engine";
import { nextActionAgeDays } from "../lib/gtd/next-action-age";
import { PageLoading } from "../components/PageLoading";

export type NextActionSortMode = "created" | "updated" | "deadline_asc" | "deadline_desc";

export const sortNextActionTasks = (tasks: Task[], sortMode: NextActionSortMode): Task[] =>
  [...tasks].sort((left, right) => {
    if (sortMode === "created") {
      return left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id);
    }
    if (sortMode === "updated") {
      return right.updatedAt.localeCompare(left.updatedAt);
    }
    const leftKey = left.deadline ?? (sortMode === "deadline_asc" ? "9999-12-31" : "0000-01-01");
    const rightKey = right.deadline ?? (sortMode === "deadline_asc" ? "9999-12-31" : "0000-01-01");
    return sortMode === "deadline_asc"
      ? leftKey.localeCompare(rightKey)
      : rightKey.localeCompare(leftKey);
  });

export const NextActionsPage = () => {
  const { t } = useTranslation("gtd");
  const { calendarDay, pomodoro } = useAppContext();
  const workspace = useGtdWorkspace();
  const {
    tasks,
    projects,
    contexts,
    taskEvents,
    loading,
    createTask,
    completeTasks,
    cancelTasks,
    moveTasksToBucket,
  } = workspace;
  const [selectedContextId, setSelectedContextId] = useSessionState("next.context", "all");
  const [title, setTitle] = useState("");
  const [deadlineFilter, setDeadlineFilter] = useSessionState<
    "all" | "with" | "without" | "today" | "overdue"
  >("next.deadline", "all");
  const [sortMode, setSortMode] = useSessionState<NextActionSortMode>("next.sort", "created");

  // A remembered context can be deleted meanwhile; fall back to everything.
  const contextId =
    selectedContextId !== "all" && !loading && !contexts.some((c) => c.id === selectedContextId)
      ? "all"
      : selectedContextId;

  const nextActionTasks = useMemo(() => {
    const todayDate = getTodayDate();

    const base = tasks
      .filter((task) => task.bucket === "next_action" && !isRelationshipDrawTask(task))
      .filter((task) =>
        contextId === "all" ? true : effectiveTaskContextIds(task, projects).includes(contextId),
      )
      .filter((task) => {
        if (deadlineFilter === "all") {
          return true;
        }
        if (deadlineFilter === "with") {
          return Boolean(task.deadline);
        }
        if (deadlineFilter === "without") {
          return !task.deadline;
        }
        if (!task.deadline) {
          return false;
        }
        if (deadlineFilter === "today") {
          return task.deadline === todayDate;
        }
        return new Date(`${task.deadline}T23:59:59`).getTime() < Date.now();
      });

    return sortNextActionTasks(base, sortMode);
  }, [contextId, deadlineFilter, projects, sortMode, tasks]);
  // In the default order, what is overdue or due today goes first under its own heading. An explicit
  // sort choice is left as chosen.
  const groups = useMemo(() => {
    const todayDate = getTodayDate();
    const isUrgent = (task: Task) =>
      sortMode === "created" && task.deadline !== null && task.deadline <= todayDate;
    return [
      { key: "urgent" as const, tasks: nextActionTasks.filter(isUrgent) },
      { key: "rest" as const, tasks: nextActionTasks.filter((task) => !isUrgent(task)) },
    ].filter((group) => group.tasks.length > 0);
  }, [nextActionTasks, sortMode]);
  const ageByTaskId = useMemo(() => {
    const ages = new Map<string, number>();
    for (const task of nextActionTasks) {
      ages.set(task.id, nextActionAgeDays(task, taskEvents, calendarDay));
    }
    return ages;
  }, [calendarDay, nextActionTasks, taskEvents]);
  const selection = useTaskSelection(nextActionTasks.map((task) => task.id));

  return (
    <div className="page">
      <PageHeader
        eyebrow={t("nextActions.hero.eyebrow")}
        title={t("nextActions.hero.title")}
        copy={t("nextActions.hero.copy")}
      />

      <GtdHealthStrip revision={tasks} />

      <div className="list-toolbar">
        <QuickAddForm
          value={title}
          onChange={setTitle}
          placeholder={t("nextActions.add.placeholder")}
          buttonLabel={t("nextActions.add.button")}
          onSubmit={async () => {
            await createTask({ title, bucket: "next_action" });
            setTitle("");
          }}
        />

        <div className="list-toolbar__filters">
          <ContextFilterChips
            contexts={contexts}
            value={contextId}
            onChange={setSelectedContextId}
            allLabel={t("nextActions.contextFilter.all")}
          />
          <div className="list-toolbar__selects">
            <label className="stacked-field">
              <span>{t("nextActions.deadlines.filterLabel")}</span>
              <select
                value={deadlineFilter}
                onChange={(event) => setDeadlineFilter(event.target.value as typeof deadlineFilter)}
              >
                <option value="all">{t("nextActions.deadlines.filter.all")}</option>
                <option value="with">{t("nextActions.deadlines.filter.with")}</option>
                <option value="without">{t("nextActions.deadlines.filter.without")}</option>
                <option value="today">{t("nextActions.deadlines.filter.today")}</option>
                <option value="overdue">{t("nextActions.deadlines.filter.overdue")}</option>
              </select>
            </label>
            <label className="stacked-field">
              <span>{t("nextActions.deadlines.sortLabel")}</span>
              <select
                value={sortMode}
                onChange={(event) => setSortMode(event.target.value as typeof sortMode)}
              >
                <option value="created">{t("nextActions.deadlines.sort.created")}</option>
                <option value="deadline_asc">{t("nextActions.deadlines.sort.asc")}</option>
                <option value="deadline_desc">{t("nextActions.deadlines.sort.desc")}</option>
                <option value="updated">{t("nextActions.deadlines.sort.updated")}</option>
              </select>
            </label>
          </div>
        </div>
      </div>

      <SectionCard
        title={t("nextActions.list.title")}
        subtitle={t("nextActions.list.subtitle", { count: nextActionTasks.length })}
      >
        <BulkTaskToolbar
          selectedCount={selection.selectedCount}
          totalCount={nextActionTasks.length}
          allSelected={selection.allSelected}
          onToggleAll={selection.toggleAll}
          onClear={selection.clearSelection}
          onComplete={async () => {
            await completeTasks(selection.selectedTaskIds);
            selection.clearSelection();
          }}
          onRemove={async () => {
            await cancelTasks(selection.selectedTaskIds);
            selection.clearSelection();
          }}
          onMove={async (bucket) => {
            const result = await moveTasksToBucket(selection.selectedTaskIds, bucket);
            selection.clearSelection();
            return result;
          }}
        />

        {loading ? (
          <PageLoading inline label={t("nextActions.loading")} />
        ) : nextActionTasks.length === 0 ? (
          <div className="empty-state">
            <p className="empty-copy">{t("nextActions.empty")}</p>
            <Link className="button" to="/inbox">
              {t("nextActions.emptyAction")}
            </Link>
          </div>
        ) : (
          groups.map((group) => (
            <section key={group.key} className="today-tasks__group">
              {groups.length > 1 ? (
                <h3 className="schedule-section__title">{t(`nextActions.groups.${group.key}`)}</h3>
              ) : null}
              <GtdTaskList
                tasks={group.tasks}
                workspace={workspace}
                selection={selection}
                showBucket={false}
                nextActionAgeDays={ageByTaskId}
                onFocusPomodoro={async (taskId) => {
                  await pomodoro.focusOnTask(taskId);
                }}
                activePomodoroTaskId={
                  pomodoro.state.activeSession?.kind === "focus"
                    ? (pomodoro.state.activeSession.activeTaskId ?? null)
                    : null
                }
              />
            </section>
          ))
        )}
      </SectionCard>
    </div>
  );
};
