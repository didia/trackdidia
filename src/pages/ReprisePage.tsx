import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { useAppContext } from "../app/app-context";
import { notifyGtdExternalChange } from "../app/gtd-external-change";
import { PageHeader } from "../components/PageHeader";
import { PageLoading } from "../components/PageLoading";
import { SectionCard } from "../components/SectionCard";
import type { Task } from "../domain/types";
import { getTodayDate } from "../lib/date";
import { logDebug } from "../lib/debug";

const MAX_KEPT = 3;

/**
 * Coming back after a break: what still matters, what to let go, and on with today. The days in
 * between stay empty; nothing marks them as failed.
 */
export const ReprisePage = () => {
  const { t } = useTranslation("reprise");
  const { repository, updateSettings } = useAppContext();
  const navigate = useNavigate();
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [kept, setKept] = useState<string[]>([]);
  const [dropped, setDropped] = useState<string[]>([]);
  /** The tasks set aside, as they were, so that one tap brings them back. */
  const [aside, setAside] = useState<Task[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const reload = useCallback(async () => {
    const all = await repository.listTasks();
    setTasks(
      all.filter(
        (task) =>
          task.status === "active" &&
          (task.bucket === "next_action" || task.bucket === "scheduled") &&
          !task.isRecurringInstance,
      ),
    );
  }, [repository]);

  useEffect(() => {
    void reload().catch(() => setFailed(true));
  }, [reload]);

  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    setFailed(false);
    try {
      await work();
    } catch (error) {
      logDebug("warn", "reprise", "Restart step failed", error);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const letGo = () =>
    act(async () => {
      const chosen = (tasks ?? []).filter((task) => dropped.includes(task.id));
      for (const task of chosen) {
        await repository.saveTask({ ...task, bucket: "someday_maybe", scheduledFor: null });
        setAside((current) => [...current, task]);
      }
      setDropped([]);
      notifyGtdExternalChange();
      await reload();
    });

  const bringBack = () =>
    act(async () => {
      for (const task of aside) await repository.saveTask(task);
      setAside([]);
      notifyGtdExternalChange();
      await reload();
    });

  const restart = () =>
    act(async () => {
      const today = getTodayDate();
      await updateSettings((current) => ({
        ...current,
        repriseDoneOn: today,
        ...(kept.length > 0 ? { todayPriorities: { date: today, taskIds: kept } } : {}),
      }));
      navigate("/");
    });

  if (!tasks) {
    return failed ? (
      <div className="page">
        <p className="banner" role="alert">
          {t("error")}
        </p>
      </div>
    ) : (
      <PageLoading label={t("loading")} />
    );
  }

  const toggle = (list: string[], id: string) =>
    list.includes(id) ? list.filter((item) => item !== id) : [...list, id];
  const open = tasks.filter((task) => !kept.includes(task.id));

  return (
    <div className="page">
      <PageHeader eyebrow={t("eyebrow")} title={t("title")} copy={t("copy")} />
      {failed ? (
        <p className="banner" role="alert">
          {t("error")}
        </p>
      ) : null}

      <SectionCard title={t("matters.title")} subtitle={t("matters.subtitle")}>
        {tasks.length === 0 ? <p className="empty-copy">{t("empty")}</p> : null}
        <ul className="reprise-list">
          {tasks.map((task) => (
            <li key={task.id}>
              <label>
                <input
                  type="checkbox"
                  checked={kept.includes(task.id)}
                  disabled={!kept.includes(task.id) && kept.length >= MAX_KEPT}
                  onChange={() => {
                    setKept((current) => toggle(current, task.id));
                    setDropped((current) => current.filter((id) => id !== task.id));
                  }}
                />
                <span>{task.title}</span>
              </label>
            </li>
          ))}
        </ul>
      </SectionCard>

      <SectionCard title={t("letGo.title")} subtitle={t("letGo.subtitle")}>
        <ul className="reprise-list">
          {open.map((task) => (
            <li key={task.id}>
              <label>
                <input
                  type="checkbox"
                  aria-label={t("letGo.choose", { title: task.title })}
                  checked={dropped.includes(task.id)}
                  onChange={() => setDropped((current) => toggle(current, task.id))}
                />
                <span>{task.title}</span>
              </label>
            </li>
          ))}
        </ul>
        <div className="form-actions">
          <button
            type="button"
            className="button"
            disabled={busy || dropped.length === 0}
            onClick={() => void letGo()}
          >
            {t("letGo.action", { count: dropped.length })}
          </button>
          {aside.length > 0 ? (
            <button
              type="button"
              className="button button--ghost"
              disabled={busy}
              onClick={() => void bringBack()}
            >
              {t("letGo.undo", { count: aside.length })}
            </button>
          ) : null}
        </div>
      </SectionCard>

      <div className="form-actions">
        <button
          type="button"
          className="button button--primary"
          disabled={busy}
          onClick={() => void restart()}
        >
          {t("restart")}
        </button>
      </div>
    </div>
  );
};
