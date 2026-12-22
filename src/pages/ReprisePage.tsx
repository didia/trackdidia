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

/** A task set aside, and where it was. */
interface SetAside {
  id: string;
  bucket: Task["bucket"];
  scheduledFor: string | null;
  /** Planned tasks of its project that took its place. */
  promoted: string[];
}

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
  /** What was set aside, so that one tap brings it back. */
  const [aside, setAside] = useState<SetAside[]>([]);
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

  /** The task as it is now: the list on screen may be old. */
  const current = async (id: string) =>
    (await repository.listTasks()).find((task) => task.id === id);
  const planned = async () =>
    new Set(
      (await repository.listTasks())
        .filter((task) => task.status === "active" && task.bucket === "planned")
        .map((task) => task.id),
    );

  const letGo = () =>
    act(async () => {
      for (const id of dropped) {
        const task = await current(id);
        if (task?.status !== "active") continue;
        if (task.bucket !== "next_action" && task.bucket !== "scheduled") continue;
        const waiting = await planned();
        await repository.saveTask({ ...task, bucket: "someday_maybe", scheduledFor: null });
        const still = await planned();
        const { bucket, scheduledFor } = task;
        const promoted = [...waiting].filter((other) => !still.has(other));
        setAside((list) => [...list, { id, bucket, scheduledFor, promoted }]);
      }
      setDropped([]);
      notifyGtdExternalChange();
      await reload();
    });

  const bringBack = () =>
    act(async () => {
      for (const item of aside) {
        const task = await current(item.id);
        // Moved or finished since: left as it is.
        if (task?.status !== "active" || task.bucket !== "someday_maybe") continue;
        const { bucket, scheduledFor } = item;
        await repository.saveTask({ ...task, bucket, scheduledFor });
        for (const id of item.promoted) {
          const other = await current(id);
          if (other?.status !== "active" || other.bucket !== "next_action") continue;
          await repository.saveTask({ ...other, bucket: "planned" });
        }
      }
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

      {dropped.length > 0 ? <p>{t("letGo.pending")}</p> : null}
      <div className="form-actions">
        <button
          type="button"
          className="button button--primary"
          disabled={busy || dropped.length > 0}
          onClick={() => void restart()}
        >
          {t("restart")}
        </button>
      </div>
    </div>
  );
};
