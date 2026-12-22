import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Task } from "../../domain/types";

/** A quick pass over ideas, one at a time: keep, activate or drop. */
export const SomedayPass = ({
  tasks,
  onActivate,
  onDrop,
  onClose,
}: {
  tasks: Task[];
  onActivate: (taskId: string) => Promise<unknown>;
  onDrop: (taskId: string) => Promise<unknown>;
  onClose: () => void;
}) => {
  const { t } = useTranslation("gtd");
  // The ids are fixed when the pass starts, so acting on one does not shift the others.
  const [ids] = useState(() => tasks.map((task) => task.id));
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const task = tasks.find((item) => item.id === ids[index]);
  const next = () => setIndex((current) => current + 1);
  const act = async (write: (taskId: string) => Promise<unknown>, taskId: string) => {
    setBusy(true);
    try {
      await write(taskId);
      next();
    } finally {
      setBusy(false);
    }
  };

  if (!task) {
    return (
      <div className="someday-pass">
        <p>{t("someday.pass.done")}</p>
        <button className="button" type="button" onClick={onClose}>
          {t("someday.pass.close")}
        </button>
      </div>
    );
  }

  return (
    <div className="someday-pass">
      <p className="muted-copy">
        {t("someday.pass.progress", { n: index + 1, total: ids.length })}
      </p>
      <h3>{task.title}</h3>
      {task.notes ? <p className="task-card__excerpt">{task.notes}</p> : null}
      <div className="form-actions">
        <button className="button" type="button" disabled={busy} onClick={next}>
          {t("someday.pass.keep")}
        </button>
        <button
          className="button button--primary"
          type="button"
          disabled={busy}
          onClick={() => void act(onActivate, task.id)}
        >
          {t("someday.pass.activate")}
        </button>
        <button
          className="button"
          type="button"
          disabled={busy}
          onClick={() => void act(onDrop, task.id)}
        >
          {t("someday.pass.drop")}
        </button>
        <button className="button button--ghost" type="button" onClick={onClose}>
          {t("someday.pass.close")}
        </button>
      </div>
    </div>
  );
};
