import { useEffect, useMemo, useState } from "react";
import { useSessionState } from "../app/use-session-state";
import { useTranslation } from "react-i18next";
import { Link, useParams } from "react-router-dom";
import { useAppContext } from "../app/app-context";
import { useGtdWorkspace } from "../app/use-gtd";
import { GtdTaskList, type GtdTaskListWorkspace } from "../components/gtd/GtdTaskList";
import { PageHeader } from "../components/PageHeader";
import { QuickAddForm } from "../components/QuickAddForm";
import { ContextFilterChips } from "../components/ContextFilterChips";
import { SegmentedToggle } from "../components/SegmentedToggle";
import { SectionCard } from "../components/SectionCard";
import { lastActivityByProject, staleDays } from "../domain/project-activity";
import type { Project, ProjectStatus, Task } from "../domain/types";
import { buildIsoFromLocalDateAndTime, formatDurationSince } from "../lib/date";
import { formatAssociationCopy } from "../lib/gtd/engine";
import { sortedActivePlannedTasks } from "../lib/gtd/planned";
import { createEntityId, nowIso } from "../lib/gtd/shared";
import { RichTextarea } from "../components/RichTextarea";
import { PageLoading } from "../components/PageLoading";

const projectStatusKey = {
  active: "active",
  on_hold: "onHold",
  completed: "completed",
  cancelled: "cancelled",
} as const;

type ProjectStatusFilter = "open" | "all" | ProjectStatus;

const projectStatusFilterValues: ProjectStatusFilter[] = [
  "open",
  "active",
  "on_hold",
  "completed",
  "cancelled",
  "all",
];

const projectStatusFilterKey: Record<
  ProjectStatusFilter,
  "open" | "active" | "onHold" | "completed" | "cancelled" | "all"
> = {
  open: "open",
  active: "active",
  on_hold: "onHold",
  completed: "completed",
  cancelled: "cancelled",
  all: "all",
};

export const ProjectsPage = () => {
  const { t } = useTranslation("gtd");
  const { projectId } = useParams();
  const workspace = useGtdWorkspace();
  const { tasks, projects, contexts, loading, saveProject } = workspace;
  const [title, setTitle] = useState("");
  const [selectedContextId, setSelectedContextId] = useSessionState(
    "projects.selectedContextId",
    "all",
  );
  const [statusFilter, setStatusFilter] = useSessionState<ProjectStatusFilter>(
    "projects.statusFilter",
    "open",
  );
  const [query, setQuery] = useSessionState("projects.query", "");
  const { repository } = useAppContext();
  const [completedTasks, setCompletedTasks] = useState<Task[]>([]);

  // Finishing a task removes it from `tasks`, so re-read the completed ones alongside it.
  useEffect(() => {
    let cancelled = false;
    void repository.listTasks({ includeCompleted: true, status: "completed" }).then((items) => {
      if (!cancelled) setCompletedTasks(items);
    });
    return () => {
      cancelled = true;
    };
  }, [repository, tasks]);

  const lastActivity = useMemo(
    () => lastActivityByProject(projects, [...tasks, ...completedTasks]),
    [projects, tasks, completedTasks],
  );

  const activeTasksByProject = useMemo(() => {
    const map = new Map<string, Task[]>();

    tasks
      .filter((task) => task.status === "active" && task.projectId && task.bucket !== "planned")
      .forEach((task) => {
        const existing = map.get(task.projectId!) ?? [];
        existing.push(task);
        map.set(task.projectId!, existing);
      });

    return map;
  }, [tasks]);

  // Search/context filtering must also match a project whose only eligible active task is
  // Planned (visibly shown in the project's card): unlike `activeTasksByProject`, this map
  // is not used for the ordinary task list/count and therefore keeps Planned tasks in.
  const searchableTasksByProject = useMemo(() => {
    const map = new Map<string, Task[]>();

    tasks
      .filter((task) => task.status === "active" && task.projectId)
      .forEach((task) => {
        const existing = map.get(task.projectId!) ?? [];
        existing.push(task);
        map.set(task.projectId!, existing);
      });

    return map;
  }, [tasks]);

  const plannedTasksByProject = useMemo(() => {
    const map = new Map<string, Task[]>();

    for (const project of projects) {
      const ordered = sortedActivePlannedTasks(tasks, project.id);
      if (ordered.length > 0) {
        map.set(project.id, ordered);
      }
    }

    return map;
  }, [projects, tasks]);

  const visibleProjects = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase();

    return projects
      .filter((project) => {
        const relatedTasks = searchableTasksByProject.get(project.id) ?? [];

        const matchesStatus =
          statusFilter === "all"
            ? true
            : statusFilter === "open"
              ? project.status === "active" || project.status === "on_hold"
              : project.status === statusFilter;

        if (!matchesStatus) {
          return false;
        }

        if (selectedContextId !== "all") {
          const contextPool = new Set([
            ...project.contextIds,
            ...relatedTasks.flatMap((task) => task.contextIds),
          ]);

          if (!contextPool.has(selectedContextId)) {
            return false;
          }
        }

        if (!normalizedQuery) {
          return true;
        }

        const projectContextNames = project.contextIds
          .map((contextId) => contexts.find((context) => context.id === contextId)?.name ?? "")
          .join(" ");

        const taskTitles = relatedTasks.map((task) => task.title).join(" ");

        return [project.title, project.notes, projectContextNames, taskTitles]
          .join(" ")
          .toLocaleLowerCase()
          .includes(normalizedQuery);
      })
      .sort((left, right) => {
        const leftRank =
          left.status === "active"
            ? 0
            : left.status === "on_hold"
              ? 1
              : left.status === "completed"
                ? 2
                : 3;
        const rightRank =
          right.status === "active"
            ? 0
            : right.status === "on_hold"
              ? 1
              : right.status === "completed"
                ? 2
                : 3;

        if (leftRank !== rightRank) {
          return leftRank - rightRank;
        }

        return (
          (lastActivity.get(right.id) ?? 0) - (lastActivity.get(left.id) ?? 0) ||
          left.title.localeCompare(right.title)
        );
      });
  }, [
    lastActivity,
    searchableTasksByProject,
    contexts,
    projects,
    query,
    selectedContextId,
    statusFilter,
  ]);

  if (projectId) {
    const project = projects.find((item) => item.id === projectId);
    return (
      <div className="page">
        <PageHeader
          eyebrow={t("projects.hero.eyebrow")}
          title={project?.title ?? t("projects.page.missing")}
          actions={
            <Link className="button" to="/projects">
              {t("projects.page.back")}
            </Link>
          }
        />
        {loading ? (
          <PageLoading inline label={t("projects.loading")} />
        ) : project ? (
          <div className="project-list">
            <GtdProjectCard
              key={project.id}
              standalone
              project={project}
              workspace={workspace}
              tasks={activeTasksByProject.get(project.id) ?? []}
              plannedTasks={plannedTasksByProject.get(project.id) ?? []}
              stale={staleDays(project, lastActivity.get(project.id) ?? 0, Date.now())}
            />
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="page">
      <PageHeader
        eyebrow={t("projects.hero.eyebrow")}
        title={t("projects.hero.title")}
        copy={t("projects.hero.copy")}
      />

      <SectionCard title={t("projects.create.title")} subtitle={t("projects.create.subtitle")}>
        <QuickAddForm
          value={title}
          onChange={setTitle}
          placeholder={t("projects.create.placeholder")}
          buttonLabel={t("projects.create.button")}
          onSubmit={async () => {
            const timestamp = nowIso();
            await saveProject({
              id: createEntityId("project"),
              title: title.trim(),
              status: "active",
              statusChangedAt: timestamp,
              notes: "",
              contextIds: [],
              source: "manual",
              sourceExternalId: null,
              createdAt: timestamp,
              updatedAt: timestamp,
            });
            setTitle("");
          }}
        />
      </SectionCard>

      <SectionCard title={t("projects.filters.title")} subtitle={t("projects.filters.subtitle")}>
        <label className="stacked-field">
          <span>{t("projects.filters.searchLabel")}</span>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("projects.filters.searchPlaceholder")}
          />
        </label>

        <div className="stacked-field">
          <span>{t("projects.filters.statusLabel")}</span>
          <SegmentedToggle
            options={projectStatusFilterValues.map((value) => ({
              value,
              label: t(`projects.filters.status.${projectStatusFilterKey[value]}`),
            }))}
            value={statusFilter}
            onChange={setStatusFilter}
          />
        </div>

        <div className="stacked-field">
          <span>{t("projects.filters.contextLabel")}</span>
          <ContextFilterChips
            contexts={contexts}
            value={selectedContextId}
            onChange={setSelectedContextId}
            allLabel={t("projects.filters.contextAll")}
          />
        </div>
      </SectionCard>

      <SectionCard
        title={t("projects.list.title")}
        subtitle={t("projects.list.subtitle", { count: visibleProjects.length })}
      >
        {loading ? (
          <PageLoading inline label={t("projects.loading")} />
        ) : visibleProjects.length === 0 ? (
          <p className="empty-copy">{t("projects.empty")}</p>
        ) : (
          <div className="project-list">
            {visibleProjects.map((project) => (
              <GtdProjectCard
                key={project.id}
                project={project}
                workspace={workspace}
                tasks={activeTasksByProject.get(project.id) ?? []}
                plannedTasks={plannedTasksByProject.get(project.id) ?? []}
                stale={staleDays(project, lastActivity.get(project.id) ?? 0, Date.now())}
              />
            ))}
          </div>
        )}
      </SectionCard>
    </div>
  );
};

const GtdProjectCard = ({
  project,
  workspace,
  tasks,
  plannedTasks,
  stale,
  standalone = false,
}: {
  /** On its own page: open, with no link to itself. */
  standalone?: boolean;
  project: Project;
  stale: number | null;
  workspace: GtdTaskListWorkspace &
    Pick<
      ReturnType<typeof useGtdWorkspace>,
      "saveProject" | "createTask" | "promotePlannedTask" | "movePlannedTask"
    >;
  tasks: Task[];
  plannedTasks: Task[];
}) => {
  const { contexts, saveProject: onSaveProject, createTask: onCreateTask } = workspace;
  const { t } = useTranslation("gtd");
  const [plannedTitle, setPlannedTitle] = useState("");
  const [plannedDate, setPlannedDate] = useState("");
  const [plannedTime, setPlannedTime] = useState("");
  const [creatingPlanned, setCreatingPlanned] = useState(false);
  const [plannedError, setPlannedError] = useState("");
  const [draft, setDraft] = useState(project);
  const [expanded, setExpanded] = useState(standalone);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraft(project);
  }, [project]);

  // Both repositories return a fresh project object (new identity) after every mutation,
  // including Planned queue actions (reorder, promote, planned-create/save). Keying this on
  // the whole `project` reference would collapse an already-expanded card after every such
  // action; key on the stable id instead so only switching to a different project collapses it.
  useEffect(() => {
    setExpanded(standalone);
  }, [project.id, standalone]);

  // Same rule as the weekly health check: an active project needs an open next action.
  const needsNextAction =
    project.status === "active" && !tasks.some((task) => task.bucket === "next_action");
  const [nextTitle, setNextTitle] = useState("");

  const contextNames = project.contextIds
    .map((contextId) => contexts.find((context) => context.id === contextId)?.name ?? contextId)
    .sort((left, right) => left.localeCompare(right));

  const saveStatus = async (status: ProjectStatus) => {
    await onSaveProject({
      ...project,
      status,
      statusChangedAt: status === project.status ? project.statusChangedAt : nowIso(),
      updatedAt: nowIso(),
    });
  };

  return (
    <article className="task-card" data-project-id={project.id}>
      <div className="task-card__summary">
        <button
          className="task-card__toggle"
          type="button"
          onClick={() => setExpanded((current) => !current)}
          aria-expanded={expanded}
        >
          <span className="task-card__title">{project.title}</span>
          <span className="task-card__meta-row">
            <span
              className={`project-card__status-pill project-card__status-pill--${project.status}`}
            >
              {t(`projects.status.${projectStatusKey[project.status]}`)}
            </span>
            {stale !== null ? (
              <span className="project-card__status-pill project-card__status-pill--on_hold">
                {t("projects.card.stale", { count: stale })}
              </span>
            ) : null}
            {needsNextAction ? (
              <span className="project-card__status-pill project-card__status-pill--cancelled">
                {t("projects.card.noNextAction")}
              </span>
            ) : null}
            <span className="task-card__context-copy">
              {formatAssociationCopy(null, contextNames, t("projects.card.noContext"))}
            </span>
            <span className="task-card__meta">
              {t("projects.card.activeActions", { count: tasks.length })}
            </span>
            <span className="task-card__meta">{formatDurationSince(project.statusChangedAt)}</span>
          </span>
        </button>

        <div className="task-card__quick-actions">
          <button
            className="button"
            type="button"
            onClick={() => setExpanded((current) => !current)}
          >
            {expanded ? t("projects.card.collapse") : t("projects.card.expand")}
          </button>
          {standalone ? null : (
            <Link className="button" to={`/projects/${encodeURIComponent(project.id)}`}>
              {t("projects.card.page")}
            </Link>
          )}
          {project.status === "active" || project.status === "on_hold" ? (
            <>
              <button className="button" type="button" onClick={() => void saveStatus("completed")}>
                {t("projects.card.complete")}
              </button>
              <details className="menu">
                <summary
                  className="button button--ghost"
                  aria-label={t("projects.card.moreAria", { title: project.title })}
                >
                  ⋯
                </summary>
                <div className="menu__items">
                  {project.status === "active" ? (
                    <button
                      className="button"
                      type="button"
                      onClick={() => void saveStatus("on_hold")}
                    >
                      {t("projects.card.pause")}
                    </button>
                  ) : (
                    <button
                      className="button"
                      type="button"
                      onClick={() => void saveStatus("active")}
                    >
                      {t("projects.card.resume")}
                    </button>
                  )}
                  <button
                    className="button button--ghost"
                    type="button"
                    onClick={() => void saveStatus("cancelled")}
                  >
                    {t("projects.card.cancel")}
                  </button>
                </div>
              </details>
            </>
          ) : null}
        </div>
      </div>

      {expanded && needsNextAction ? (
        <QuickAddForm
          value={nextTitle}
          onChange={setNextTitle}
          placeholder={t("projects.card.nextPlaceholder")}
          buttonLabel={t("projects.card.nextAdd")}
          onSubmit={async () => {
            await onCreateTask({ title: nextTitle, bucket: "next_action", projectId: project.id });
            setNextTitle("");
          }}
        />
      ) : null}

      {expanded ? (
        <>
          <div className="stacked-field">
            <span>{t("projects.card.titleLabel")}</span>
            <input
              value={draft.title}
              onChange={(event) =>
                setDraft((current) => ({ ...current, title: event.target.value }))
              }
            />
          </div>

          <div className="task-card__grid">
            <label className="stacked-field">
              <span>{t("projects.card.statusLabel")}</span>
              <select
                value={draft.status}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    status: event.target.value as ProjectStatus,
                  }))
                }
              >
                {(Object.keys(projectStatusKey) as ProjectStatus[]).map((value) => (
                  <option key={value} value={value}>
                    {t(`projects.status.${projectStatusKey[value]}`)}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="stacked-field">
            <span>{t("projects.card.notesLabel")}</span>
            <RichTextarea
              rows={4}
              value={draft.notes}
              onChange={(event) =>
                setDraft((current) => ({ ...current, notes: event.target.value }))
              }
              placeholder={t("projects.card.notesPlaceholder")}
            />
          </div>

          <div className="task-card__contexts">
            {contexts.map((context) => (
              <button
                key={context.id}
                type="button"
                aria-pressed={draft.contextIds.includes(context.id)}
                className={`tag-chip${draft.contextIds.includes(context.id) ? " tag-chip--active" : ""}`}
                onClick={() =>
                  setDraft((current) => ({
                    ...current,
                    contextIds: current.contextIds.includes(context.id)
                      ? current.contextIds.filter((id) => id !== context.id)
                      : [...current.contextIds, context.id],
                  }))
                }
              >
                {context.name}
              </button>
            ))}
          </div>

          <div className="project-card__footer">
            <span>
              {t("projects.card.footerMeta", {
                count: tasks.length,
                duration: formatDurationSince(draft.statusChangedAt),
              })}
            </span>
            <button
              className="button button--primary"
              type="button"
              disabled={saving || !draft.title.trim()}
              onClick={async () => {
                setSaving(true);
                await onSaveProject({
                  ...draft,
                  title: draft.title.trim(),
                  statusChangedAt:
                    draft.status !== project.status ? nowIso() : draft.statusChangedAt,
                  updatedAt: nowIso(),
                });
                setSaving(false);
              }}
            >
              {saving ? t("projects.card.saving") : t("projects.card.save")}
            </button>
          </div>

          <div className="project-card__tasks">
            {tasks.length === 0 ? (
              <p className="empty-copy">{t("projects.card.tasksEmpty")}</p>
            ) : (
              <GtdTaskList tasks={tasks} workspace={workspace} hideProjectTitle />
            )}
          </div>

          <div className="project-card__planned">
            <h4 className="schedule-section__title">{t("projects.card.plannedTitle")}</h4>

            <div className="inline-form">
              <input
                value={plannedTitle}
                onChange={(event) => setPlannedTitle(event.target.value)}
                placeholder={t("projects.card.plannedPlaceholder")}
              />
              <input
                type="date"
                value={plannedDate}
                onChange={(event) => setPlannedDate(event.target.value)}
                aria-label={t("projects.card.plannedDateAria")}
              />
              <input
                type="time"
                value={plannedTime}
                disabled={!plannedDate}
                onChange={(event) => setPlannedTime(event.target.value)}
                aria-label={t("projects.card.plannedTimeAria")}
              />
              <button
                className="button button--primary"
                type="button"
                disabled={creatingPlanned || !plannedTitle.trim()}
                onClick={async () => {
                  setCreatingPlanned(true);
                  setPlannedError("");

                  try {
                    await onCreateTask({
                      title: plannedTitle,
                      bucket: "planned",
                      projectId: project.id,
                      scheduledFor: buildIsoFromLocalDateAndTime(plannedDate, plannedTime, null),
                    });
                    setPlannedTitle("");
                    setPlannedDate("");
                    setPlannedTime("");
                  } catch (error) {
                    setPlannedError(error instanceof Error ? error.message : t("errors.saveTask"));
                  } finally {
                    setCreatingPlanned(false);
                  }
                }}
              >
                {t("projects.card.plannedAdd")}
              </button>
            </div>

            {plannedError ? <p className="task-card__context-error">{plannedError}</p> : null}

            {plannedTasks.length === 0 ? (
              <p className="empty-copy">{t("projects.card.plannedEmpty")}</p>
            ) : (
              <GtdTaskList
                tasks={plannedTasks}
                workspace={workspace}
                hideProjectTitle
                showPlannedControls
                plannedActions={{
                  onPromote: async (taskId) => {
                    setPlannedError("");
                    try {
                      await workspace.promotePlannedTask(taskId);
                    } catch (error) {
                      setPlannedError(
                        error instanceof Error ? error.message : t("errors.saveTask"),
                      );
                    }
                  },
                  onMove: async (taskId, direction) => {
                    setPlannedError("");
                    try {
                      await workspace.movePlannedTask(taskId, direction);
                    } catch (error) {
                      setPlannedError(
                        error instanceof Error ? error.message : t("errors.saveTask"),
                      );
                    }
                  },
                }}
              />
            )}
          </div>
        </>
      ) : null}
    </article>
  );
};
