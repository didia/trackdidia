import { type KeyboardEvent, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useHiddenIds } from "../../app/use-hidden-ids";
import { useToast } from "../../app/toast";
import { bucketLabelKeys } from "../../lib/gtd/labels";
import type { Project, Task, TaskContext } from "../../domain/types";
import { GtdTaskCard } from "../GtdTaskCard";

type GtdTaskCardProps = Parameters<typeof GtdTaskCard>[0];

/**
 * The slice of `useGtdWorkspace()` a task list needs. Pass the page's own workspace object so
 * every action reloads the same state the page renders (a list must not own a second copy).
 * Handlers may resolve to any value; the list discards it.
 */
export interface GtdTaskListWorkspace {
  contexts: TaskContext[];
  projects: Project[];
  saveTask: (task: Task) => Promise<unknown>;
  saveContext: GtdTaskCardProps["onSaveContext"];
  applyRecurringEditScope: NonNullable<GtdTaskCardProps["onApplyRecurringEditScope"]>;
  completeTask: (taskId: string) => Promise<unknown>;
  cancelTask: (taskId: string) => Promise<unknown>;
  clearPastRecurrences: (taskId: string) => Promise<unknown>;
  promotePlannedTask?: (taskId: string) => Promise<unknown>;
  movePlannedTask?: (taskId: string, direction: "up" | "down") => Promise<unknown>;
}

interface GtdTaskListProps {
  tasks: Task[];
  workspace: GtdTaskListWorkspace;
  selection?: {
    isSelected: (taskId: string) => boolean;
    toggleTask: (taskId: string) => void;
  };
  hideProjectTitle?: boolean;
  /** Show each row's bucket. Off on pages that list one bucket. */
  showBucket?: boolean;
  /** Show the first lines of each task\'s notes on its row. */
  showNotes?: boolean;
  /** Wraps the planned promote/move handlers, e.g. to surface errors. */
  plannedActions?: {
    onPromote?: (taskId: string) => Promise<unknown>;
    onMove?: (taskId: string, direction: "up" | "down") => Promise<unknown>;
  };
  /** Show promote/move controls (planned tasks in a project). Requires `workspace` handlers. */
  showPlannedControls?: boolean;
  nextActionAgeDays?: ReadonlyMap<string, number>;
  onFocusPomodoro?: (taskId: string) => Promise<void>;
  activePomodoroTaskId?: string | null;
}

export const GtdTaskList = ({
  tasks,
  workspace,
  selection,
  hideProjectTitle,
  showBucket = true,
  showNotes = false,
  plannedActions,
  showPlannedControls = false,
  nextActionAgeDays,
  onFocusPomodoro,
  activePomodoroTaskId = null,
}: GtdTaskListProps) => {
  const promote = plannedActions?.onPromote ?? workspace.promotePlannedTask;
  const move = plannedActions?.onMove ?? workspace.movePlannedTask;
  const { t } = useTranslation("common");
  const { t: tGtd } = useTranslation("gtd");
  const toast = useToast();
  // Completed or removed tasks leave the list at once and are written after the undo window.
  const leaving = useHiddenIds();
  const listRef = useRef<HTMLDivElement>(null);
  // The row that had focus is gone: keep the keyboard where the person was working.
  const focusNeighbour = (index: number) =>
    requestAnimationFrame(() => {
      const rows = listRef.current?.querySelectorAll<HTMLElement>(".task-card__toggle");
      rows?.[Math.min(index, rows.length - 1)]?.focus();
    });
  const leave = (taskId: string, kind: "completed" | "removed") => {
    const title = tasks.find((task) => task.id === taskId)?.title ?? "";
    const index = tasks
      .filter((task) => !leaving.isHidden(task.id))
      .findIndex((task) => task.id === taskId);
    leaving.hide(taskId);
    focusNeighbour(index);
    toast.undoable({
      message: kind === "completed" ? t("undo.completed", { title }) : t("undo.removed", { title }),
      commit: async () => {
        await (kind === "completed"
          ? workspace.completeTask(taskId)
          : workspace.cancelTask(taskId));
        leaving.show(taskId);
      },
      restore: () => leaving.show(taskId),
    });
  };
  const shown = tasks.filter((task) => !leaving.isHidden(task.id));

  // Arrows or J/K move between rows, E completes, F starts a Pomodoro. Enter and Space already
  // open the focused row. Typing in a field is left alone.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      target.closest("input, textarea, select")
    ) {
      return;
    }
    const row = target.closest<HTMLElement>(".task-card");
    if (!row) {
      return;
    }
    const key = event.key.toLowerCase();
    const step = key === "j" || key === "arrowdown" ? 1 : key === "k" || key === "arrowup" ? -1 : 0;
    if (step !== 0) {
      // Across every list on the page, so grouped pages move as one.
      const rows = [...document.querySelectorAll<HTMLElement>(".task-list .task-card")];
      const next = rows[rows.indexOf(row) + step];
      if (next) {
        event.preventDefault();
        next.querySelector<HTMLElement>(".task-card__toggle")?.focus();
      }
      return;
    }
    const id = row.dataset.taskId;
    if (!id) {
      return;
    }
    if (key === "e") {
      event.preventDefault();
      leave(id, "completed");
    } else if (key === "f" && onFocusPomodoro && id !== activePomodoroTaskId) {
      event.preventDefault();
      void onFocusPomodoro(id);
    }
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: shortcuts for the focusable rows inside.
    <div className="task-list" ref={listRef} onKeyDown={onKeyDown}>
      {shown.map((task, index) => (
        <GtdTaskCard
          key={task.id}
          task={task}
          contexts={workspace.contexts}
          projects={workspace.projects}
          selected={selection?.isSelected(task.id)}
          onToggleSelected={selection?.toggleTask}
          hideProjectTitle={hideProjectTitle}
          showBucket={showBucket}
          showNotes={showNotes}
          nextActionAgeDays={nextActionAgeDays?.get(task.id)}
          onFocusPomodoro={onFocusPomodoro}
          pomodoroActive={activePomodoroTaskId === task.id}
          onSave={async (nextTask) => {
            await workspace.saveTask(nextTask);
            if (nextTask.bucket !== task.bucket) {
              // A moved row leaves this list: say where it went. The move is already written,
              // so undoing writes the task back as it was.
              toast.undoable({
                message: t("undo.moved", {
                  title: nextTask.title,
                  bucket: tGtd(bucketLabelKeys[nextTask.bucket]),
                }),
                commit: async () => {},
                restore: () => void workspace.saveTask(task),
              });
            }
          }}
          onSaveContext={workspace.saveContext}
          onApplyRecurringEditScope={workspace.applyRecurringEditScope}
          onComplete={async (taskId) => leave(taskId, "completed")}
          onCancel={async (taskId) => leave(taskId, "removed")}
          onClearPastRecurrences={async (taskId) => {
            await workspace.clearPastRecurrences(taskId);
          }}
          onPromotePlannedTask={
            showPlannedControls && promote
              ? async (taskId) => {
                  await promote(taskId);
                }
              : undefined
          }
          onMovePlannedTask={
            showPlannedControls && move
              ? async (taskId, direction) => {
                  await move(taskId, direction);
                }
              : undefined
          }
          plannedPosition={
            showPlannedControls
              ? { isFirst: index === 0, isLast: index === shown.length - 1 }
              : undefined
          }
        />
      ))}
    </div>
  );
};
