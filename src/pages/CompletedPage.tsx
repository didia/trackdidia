import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../app/app-context";
import { notifyGtdExternalChange, useGtdExternalChangeRevision } from "../app/gtd-external-change";
import { PageHeader } from "../components/PageHeader";
import { SectionCard } from "../components/SectionCard";
import type { Task } from "../domain/types";
import { formatDateLong, toLocalDateInputValue } from "../lib/date";

const PAGE_SIZE = 50;

/**
 * Finished tasks, newest first, searchable. A finished task is never reopened (that would leave
 * its completion in the daily counts); "Refaire" makes a fresh Next Action instead.
 */
export const CompletedPage = () => {
  const { t } = useTranslation("gtd");
  const { repository, calendarDay } = useAppContext();
  const revision = useGtdExternalChangeRevision();
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [query, setQuery] = useState("");
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [redone, setRedone] = useState<string | null>(null);

  const load = useCallback(async () => {
    const all = await repository.listTasks({ includeCompleted: true, status: "completed" });
    setTasks(
      all
        .filter((task) => task.completedAt !== null)
        .sort((left, right) => (right.completedAt ?? "").localeCompare(left.completedAt ?? "")),
    );
  }, [repository]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the day and the revision are triggers.
  useEffect(() => {
    void load();
  }, [load, calendarDay, revision]);

  const needle = query.trim().toLocaleLowerCase();
  const matching = useMemo(
    () => (tasks ?? []).filter((task) => task.title.toLocaleLowerCase().includes(needle)),
    [tasks, needle],
  );
  const groups = useMemo(() => {
    const byDay = new Map<string, Task[]>();
    for (const task of matching.slice(0, visible)) {
      const day = toLocalDateInputValue(task.completedAt);
      byDay.set(day, [...(byDay.get(day) ?? []), task]);
    }
    return [...byDay];
  }, [matching, visible]);

  const redo = async (task: Task) => {
    await repository.createTask({
      title: task.title,
      notes: task.notes,
      bucket: "next_action",
      contextIds: task.contextIds,
      projectId: task.projectId,
    });
    setRedone(task.title);
    notifyGtdExternalChange();
  };

  return (
    <div className="page">
      <PageHeader eyebrow={t("completed.eyebrow")} title={t("completed.title")} />
      <SectionCard title={t("completed.list", { count: matching.length })}>
        <label className="stacked-field">
          <span>{t("completed.search")}</span>
          <input
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setVisible(PAGE_SIZE);
            }}
          />
        </label>
        {redone ? (
          <p className="muted-copy" role="status">
            {t("completed.redone", { title: redone })}
          </p>
        ) : null}
        {tasks === null ? null : matching.length === 0 ? (
          <p className="empty-copy">{t("completed.empty")}</p>
        ) : (
          groups.map(([day, items]) => (
            <section key={day} className="today-tasks__group">
              <h3 className="schedule-section__title">{formatDateLong(day)}</h3>
              <ul className="completed-list">
                {items.map((task) => (
                  <li key={task.id}>
                    <span>{task.title}</span>
                    <button
                      className="button button--ghost"
                      type="button"
                      aria-label={t("completed.redoAria", { title: task.title })}
                      onClick={() => void redo(task)}
                    >
                      {t("completed.redo")}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
        {matching.length > visible ? (
          <div className="form-actions">
            <button
              className="button"
              type="button"
              onClick={() => setVisible(visible + PAGE_SIZE)}
            >
              {t("completed.more")}
            </button>
          </div>
        ) : null}
      </SectionCard>
    </div>
  );
};
