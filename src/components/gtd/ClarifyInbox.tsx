import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { useGtdWorkspace } from "../../app/use-gtd";
import { useToast } from "../../app/toast";
import { useHiddenIds } from "../../app/use-hidden-ids";
import type { Task } from "../../domain/types";
import { buildIsoFromLocalDateAndTime } from "../../lib/date";
import { projectAssignmentLabel, projectsForAssignment } from "../../lib/gtd/engine";

type Workspace = ReturnType<typeof useGtdWorkspace>;

const DECISIONS = [
  { key: "n", bucket: "next_action" },
  { key: "a", bucket: "waiting_for" },
  { key: "u", bucket: "someday_maybe" },
  { key: "r", bucket: "reference" },
] as const;

interface ClarifyInboxProps {
  tasks: Task[];
  workspace: Workspace;
  onClose: () => void;
}

/**
 * Empties the Inbox one item at a time, one key per decision. Every choice moves the item out of
 * the Inbox, so the next one takes its place; finishing and dropping can be undone.
 */
export const ClarifyInbox = ({ tasks, workspace, onClose }: ClarifyInboxProps) => {
  const { t } = useTranslation("gtd");
  const { t: tCommon } = useTranslation("common");
  const toast = useToast();
  const leaving = useHiddenIds();
  const [projectId, setProjectId] = useState("");
  const [date, setDate] = useState("");
  const [total] = useState(tasks.length);
  const cardRef = useRef<HTMLDivElement>(null);
  const queue = tasks.filter((task) => !leaving.isHidden(task.id));
  const task = queue[0];

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new item resets the choices.
  useEffect(() => {
    setProjectId("");
    setDate("");
    cardRef.current?.focus();
  }, [task?.id]);

  if (!task) {
    return (
      <div className="clarify">
        <h2>{t("clarify.done")}</h2>
        <button className="button button--primary" type="button" onClick={onClose}>
          {t("clarify.close")}
        </button>
      </div>
    );
  }

  const withProject = (next: Task): Task => ({ ...next, projectId: projectId || next.projectId });
  const move = async (bucket: Task["bucket"], scheduledFor: string | null = null) => {
    leaving.hide(task.id);
    try {
      await workspace.saveTask(withProject({ ...task, bucket, scheduledFor }));
    } finally {
      leaving.show(task.id);
    }
  };
  const finish = (kind: "completed" | "removed") => {
    leaving.hide(task.id);
    toast.undoable({
      message:
        kind === "completed"
          ? tCommon("undo.completed", { title: task.title })
          : tCommon("undo.removed", { title: task.title }),
      commit: async () => {
        await (kind === "completed"
          ? workspace.completeTask(task.id)
          : workspace.cancelTask(task.id));
        leaving.show(task.id);
      },
      restore: () => leaving.show(task.id),
    });
  };
  const schedule = () => {
    if (date) {
      void move("scheduled", buildIsoFromLocalDateAndTime(date, "09:00", null));
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (event.metaKey || event.ctrlKey || event.altKey || target.closest("input, select")) {
      return;
    }
    const key = event.key.toLowerCase();
    const decision = DECISIONS.find((item) => item.key === key);
    if (decision) {
      event.preventDefault();
      void move(decision.bucket);
    } else if (key === "f") {
      event.preventDefault();
      finish("completed");
    } else if (key === "x") {
      event.preventDefault();
      finish("removed");
    } else if (key === "escape") {
      onClose();
    }
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: single-key decisions for the card.
    <div className="clarify" ref={cardRef} tabIndex={-1} onKeyDown={onKeyDown}>
      <p className="muted-copy">
        {t("clarify.progress", { current: total - queue.length + 1, total })}
      </p>
      <h2>{task.title}</h2>
      {task.notes ? <p className="muted-copy">{task.notes}</p> : null}
      <p>{t("clarify.question")}</p>
      <div className="clarify__choices">
        {DECISIONS.map(({ key, bucket }) => (
          <button key={key} type="button" className="button" onClick={() => void move(bucket)}>
            <kbd>{key.toUpperCase()}</kbd> {t(`clarify.${bucket}`)}
          </button>
        ))}
        <button type="button" className="button" onClick={() => finish("completed")}>
          <kbd>F</kbd> {t("clarify.doneNow")}
        </button>
        <button type="button" className="button button--ghost" onClick={() => finish("removed")}>
          <kbd>X</kbd> {t("clarify.drop")}
        </button>
      </div>
      <div className="clarify__extras">
        <label className="stacked-field">
          <span>{t("clarify.project")}</span>
          <select value={projectId} onChange={(event) => setProjectId(event.target.value)}>
            <option value="">{tCommon("noProject")}</option>
            {projectsForAssignment(workspace.projects, task.projectId).map((project) => (
              <option key={project.id} value={project.id}>
                {projectAssignmentLabel(project)}
              </option>
            ))}
          </select>
        </label>
        <label className="stacked-field">
          <span>{t("clarify.date")}</span>
          <input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
        </label>
        <button type="button" className="button" disabled={!date} onClick={schedule}>
          {t("clarify.schedule")}
        </button>
      </div>
      <button type="button" className="button button--ghost" onClick={onClose}>
        {t("clarify.close")}
      </button>
    </div>
  );
};
