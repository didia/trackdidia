import { useEffect, useMemo, useState } from "react";
import { useSessionState } from "../app/use-session-state";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../app/app-context";
import { useGtdWorkspace } from "../app/use-gtd";
import { useTaskSelection } from "../app/use-task-selection";
import { BulkTaskToolbar } from "../components/BulkTaskToolbar";
import { GtdTaskList } from "../components/gtd/GtdTaskList";
import { PageHeader } from "../components/PageHeader";
import { SegmentedToggle } from "../components/SegmentedToggle";
import { WeekCalendar } from "../components/WeekCalendar";
import { SectionCard } from "../components/SectionCard";
import type { RecurringPreviewOccurrence, Task } from "../domain/types";
import {
  buildIsoFromLocalDateAndTime,
  formatDateLong,
  formatDateTimeShort,
  getTodayDate,
  toLocalTimeInputValue,
  formatDateShort,
} from "../lib/date";
import { isTaskScheduledForDate } from "../lib/gtd/shared";
import { addDays, getWeekStartSunday } from "../lib/date";
import { PageLoading } from "../components/PageLoading";

const UPCOMING_DAYS = 30;

/** Deadlines matter wherever the work sits, except in a project's queue. */
const showsDeadline = (task: Task) =>
  task.bucket === "scheduled" || task.bucket === "next_action" || task.bucket === "waiting_for";

interface DayGroup {
  date: string;
  plannedTasks: Task[];
  deadlineTasks: Task[];
}

export const ScheduledPage = () => {
  const { t } = useTranslation("gtd");
  const { repository } = useAppContext();
  const workspace = useGtdWorkspace();
  const { tasks, loading, completeTasks, cancelTasks, moveTasksToBucket } = workspace;
  const [selectedDate, setSelectedDate] = useSessionState(
    `scheduled.date.${getTodayDate()}`,
    getTodayDate(),
  );
  // Anything due today or earlier has already moved to Next Actions, so today is empty by design:
  // open on what is coming instead.
  const [viewMode, setViewMode] = useSessionState<"upcoming" | "day" | "week">(
    "scheduled.view",
    "upcoming",
  );
  const [showPlanned, setShowPlanned] = useSessionState("scheduled.planned", true);
  const [showDeadlines, setShowDeadlines] = useSessionState("scheduled.deadlines", true);
  const [previewOccurrences, setPreviewOccurrences] = useState<RecurringPreviewOccurrence[]>([]);

  // Only bucket === "scheduled" populates these groups: `scheduledFor`/`deadline` are
  // display/sort data for that bucket, never a reason to surface a task from another
  // bucket (in particular, Planned tasks with a reused scheduledFor or deadline).
  const plannedTasks = useMemo(
    () => tasks.filter((task) => isTaskScheduledForDate(task, selectedDate)),
    [selectedDate, tasks],
  );
  const deadlineTasks = useMemo(
    () => tasks.filter((task) => showsDeadline(task) && task.deadline === selectedDate),
    [selectedDate, tasks],
  );
  const weekStartDate = useMemo(() => getWeekStartSunday(selectedDate), [selectedDate]);
  const weekDates = useMemo(
    () => Array.from({ length: 7 }, (_, index) => addDays(weekStartDate, index)),
    [weekStartDate],
  );

  const weekTasksByDate = useMemo(
    () =>
      weekDates.map((date) => ({
        date,
        plannedTasks: tasks.filter((task) => isTaskScheduledForDate(task, date)),
        deadlineTasks: tasks.filter((task) => showsDeadline(task) && task.deadline === date),
      })),
    [tasks, weekDates],
  );

  const today = getTodayDate();
  const upcomingGroups = useMemo(
    () =>
      Array.from({ length: UPCOMING_DAYS }, (_, index) => addDays(today, index + 1)).map(
        (date) => ({
          date,
          plannedTasks: tasks.filter((task) => isTaskScheduledForDate(task, date)),
          deadlineTasks: tasks.filter((task) => showsDeadline(task) && task.deadline === date),
        }),
      ),
    [tasks, today],
  );

  const displayedTasks = useMemo(() => {
    if (viewMode === "upcoming") {
      const grouped = upcomingGroups.flatMap((group) => [
        ...(showPlanned ? group.plannedTasks : []),
        ...(showDeadlines ? group.deadlineTasks : []),
      ]);
      return [...new Map(grouped.map((task) => [task.id, task])).values()];
    }

    if (viewMode === "day") {
      const grouped = [
        ...(showPlanned ? plannedTasks : []),
        ...(showDeadlines ? deadlineTasks : []),
      ];
      return [...new Map(grouped.map((task) => [task.id, task])).values()];
    }

    const grouped = weekTasksByDate.flatMap((group) => [
      ...(showPlanned ? group.plannedTasks : []),
      ...(showDeadlines ? group.deadlineTasks : []),
    ]);
    return [...new Map(grouped.map((task) => [task.id, task])).values()];
  }, [
    deadlineTasks,
    plannedTasks,
    showDeadlines,
    showPlanned,
    upcomingGroups,
    viewMode,
    weekTasksByDate,
  ]);
  const selection = useTaskSelection(displayedTasks.map((task) => task.id));

  useEffect(() => {
    let cancelled = false;

    const loadPreviews = async () => {
      const nextPreviews = await repository.listRecurringPreviewOccurrences(
        viewMode === "upcoming" ? today : selectedDate,
        addDays(viewMode === "upcoming" ? today : selectedDate, UPCOMING_DAYS),
      );
      if (!cancelled) {
        setPreviewOccurrences(nextPreviews);
      }
    };

    void loadPreviews();

    return () => {
      cancelled = true;
    };
  }, [repository, selectedDate, today, viewMode]);

  const previewForDate = (date: string) =>
    previewOccurrences.filter((preview) => preview.dueDate === date);
  const scheduledPreviews = previewForDate(selectedDate);

  const renderDayGroup = (group: DayGroup) => (
    <section key={group.date} className="schedule-day-group">
      <header className="schedule-day-group__header">
        <h3>{formatDateLong(group.date)}</h3>
        <span>
          {t("scheduled.weekDay.count", {
            count:
              (showPlanned ? group.plannedTasks.length : 0) +
              (showDeadlines ? group.deadlineTasks.length : 0),
          })}
        </span>
      </header>

      {(showPlanned ? group.plannedTasks.length : 0) === 0 &&
      (showDeadlines ? group.deadlineTasks.length : 0) === 0 &&
      previewForDate(group.date).length === 0 ? (
        <p className="empty-copy">{t("scheduled.weekDay.empty")}</p>
      ) : (
        <div className="schedule-day-split">
          {showPlanned ? (
            <section className="schedule-section">
              <h4 className="schedule-section__title">{t("scheduled.section.planned")}</h4>
              {group.plannedTasks.length === 0 ? (
                <p className="empty-copy">{t("scheduled.weekDay.sectionEmpty")}</p>
              ) : (
                <GtdTaskList
                  tasks={group.plannedTasks}
                  workspace={workspace}
                  selection={selection}
                />
              )}
            </section>
          ) : null}

          {showDeadlines ? (
            <section className="schedule-section">
              <h4 className="schedule-section__title">{t("scheduled.section.deadlines")}</h4>
              {group.deadlineTasks.length === 0 ? (
                <p className="empty-copy">{t("scheduled.weekDay.sectionEmpty")}</p>
              ) : (
                <GtdTaskList
                  tasks={group.deadlineTasks}
                  workspace={workspace}
                  selection={selection}
                />
              )}
            </section>
          ) : null}

          {previewForDate(group.date).map((preview) => (
            <article key={preview.id} className="task-card task-card--preview">
              <div className="task-card__summary">
                <div className="task-card__toggle">
                  <span className="task-card__title">{preview.title}</span>
                  <span className="task-card__meta-row">
                    <span className="task-card__bucket">{t("scheduled.preview.badge")}</span>
                    <span className="task-card__context-copy">
                      {preview.targetBucket === "next_action"
                        ? t("scheduled.preview.toNextActions")
                        : t("scheduled.preview.toScheduled")}
                    </span>
                    {preview.scheduledFor ? (
                      <span
                        className={`task-card__date-pill${preview.status === "overdue_preview" ? " task-card__date-pill--overdue" : ""}`}
                      >
                        {formatDateTimeShort(preview.scheduledFor)}
                      </span>
                    ) : null}
                  </span>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );

  return (
    <div className="page">
      <PageHeader
        eyebrow={t("scheduled.hero.eyebrow")}
        title={t("scheduled.hero.title")}
        copy={t("scheduled.hero.copy")}
      />

      <SectionCard title={t("scheduled.range.title")} subtitle={t("scheduled.range.subtitle")}>
        <div className="history-toolbar">
          {viewMode === "upcoming" ? null : (
            <label className="stacked-field">
              <span>{t("scheduled.range.dateLabel")}</span>
              <input
                type="date"
                value={selectedDate}
                onChange={(event) => setSelectedDate(event.target.value)}
              />
            </label>
          )}
          <div className="stacked-field">
            <span>{t("scheduled.range.viewLabel")}</span>
            <SegmentedToggle
              options={[
                { value: "upcoming", label: t("scheduled.range.view.upcoming") },
                { value: "day", label: t("scheduled.range.view.day") },
                { value: "week", label: t("scheduled.range.view.week") },
              ]}
              value={viewMode}
              onChange={setViewMode}
            />
          </div>
          <div className="stacked-field">
            <span>{t("scheduled.range.includeLabel")}</span>
            <div className="tag-row">
              <button
                type="button"
                aria-pressed={showPlanned}
                className={`tag-chip${showPlanned ? " tag-chip--active" : ""}`}
                onClick={() => setShowPlanned(!showPlanned)}
              >
                {t("scheduled.include.planned")}
              </button>
              <button
                type="button"
                aria-pressed={showDeadlines}
                className={`tag-chip${showDeadlines ? " tag-chip--active" : ""}`}
                onClick={() => setShowDeadlines(!showDeadlines)}
              >
                {t("scheduled.include.deadlines")}
              </button>
            </div>
          </div>
        </div>
      </SectionCard>

      <SectionCard
        title={
          viewMode === "upcoming"
            ? t("scheduled.list.title.upcoming")
            : viewMode === "day"
              ? t("scheduled.list.title.day")
              : t("scheduled.list.title.week")
        }
        subtitle={
          viewMode === "upcoming"
            ? t("scheduled.list.subtitleUpcoming", {
                count: displayedTasks.length,
                previews: upcomingGroups.reduce(
                  (total, group) => total + previewForDate(group.date).length,
                  0,
                ),
                days: UPCOMING_DAYS,
              })
            : viewMode === "day"
              ? t("scheduled.list.subtitleDay", {
                  count: displayedTasks.length,
                  planned: plannedTasks.length,
                  deadlines: deadlineTasks.length,
                  previews: scheduledPreviews.length,
                  date: formatDateShort(selectedDate),
                })
              : t("scheduled.list.subtitleWeek", {
                  count: displayedTasks.length,
                  previews: weekDates.reduce(
                    (total, date) => total + previewForDate(date).length,
                    0,
                  ),
                  start: formatDateShort(weekStartDate),
                  end: formatDateShort(weekDates[6]),
                })
        }
      >
        {viewMode === "week" ? null : (
          <BulkTaskToolbar
            selectedCount={selection.selectedCount}
            totalCount={displayedTasks.length}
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
        )}

        {loading ? (
          <PageLoading inline label={t("scheduled.loading")} />
        ) : displayedTasks.length === 0 &&
          (viewMode === "upcoming"
            ? upcomingGroups.every((group) => previewForDate(group.date).length === 0)
            : viewMode === "week"
              ? weekDates.every((date) => previewForDate(date).length === 0)
              : scheduledPreviews.length === 0) ? (
          <p className="empty-copy">
            {viewMode === "upcoming"
              ? t("scheduled.empty.upcoming", { days: UPCOMING_DAYS })
              : viewMode === "day"
                ? t("scheduled.empty.day")
                : t("scheduled.empty.week")}
          </p>
        ) : viewMode === "day" ? (
          <div className="schedule-day-split">
            {showPlanned ? (
              <section className="schedule-section">
                <h3 className="schedule-section__title">{t("scheduled.section.planned")}</h3>
                {plannedTasks.length === 0 ? (
                  <p className="empty-copy">{t("scheduled.section.plannedEmpty")}</p>
                ) : (
                  <GtdTaskList tasks={plannedTasks} workspace={workspace} selection={selection} />
                )}
              </section>
            ) : null}

            {showDeadlines ? (
              <section className="schedule-section">
                <h3 className="schedule-section__title">{t("scheduled.section.deadlines")}</h3>
                {deadlineTasks.length === 0 ? (
                  <p className="empty-copy">{t("scheduled.section.deadlinesEmpty")}</p>
                ) : (
                  <GtdTaskList tasks={deadlineTasks} workspace={workspace} selection={selection} />
                )}
              </section>
            ) : null}

            {scheduledPreviews.map((preview) => (
              <article key={preview.id} className="task-card task-card--preview">
                <div className="task-card__summary">
                  <div className="task-card__toggle">
                    <span className="task-card__title">{preview.title}</span>
                    <span className="task-card__meta-row">
                      <span className="task-card__bucket">{t("scheduled.preview.badge")}</span>
                      <span className="task-card__context-copy">
                        {preview.targetBucket === "next_action"
                          ? t("scheduled.preview.toNextActions")
                          : t("scheduled.preview.toScheduled")}
                      </span>
                      {preview.scheduledFor ? (
                        <span
                          className={`task-card__date-pill${preview.status === "overdue_preview" ? " task-card__date-pill--overdue" : ""}`}
                        >
                          {formatDateTimeShort(preview.scheduledFor)}
                        </span>
                      ) : null}
                    </span>
                  </div>
                </div>
              </article>
            ))}
          </div>
        ) : viewMode === "week" ? (
          <WeekCalendar
            days={weekTasksByDate.map((group) => ({
              date: group.date,
              planned: showPlanned ? group.plannedTasks : [],
              deadlines: showDeadlines ? group.deadlineTasks : [],
              previews: previewForDate(group.date),
            }))}
            today={today}
            onOpenDay={(date) => {
              setSelectedDate(date);
              setViewMode("day");
            }}
            onReschedule={(task, date) => {
              const scheduledFor = buildIsoFromLocalDateAndTime(
                date,
                toLocalTimeInputValue(task.scheduledFor) || "09:00",
                task.scheduledFor,
              );
              void workspace.saveTask({ ...task, scheduledFor });
            }}
          />
        ) : (
          <div className="schedule-week">
            {upcomingGroups
              .filter(
                (group) =>
                  (showPlanned && group.plannedTasks.length > 0) ||
                  (showDeadlines && group.deadlineTasks.length > 0) ||
                  previewForDate(group.date).length > 0,
              )
              .map(renderDayGroup)}
          </div>
        )}
      </SectionCard>
    </div>
  );
};
