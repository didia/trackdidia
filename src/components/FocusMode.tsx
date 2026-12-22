import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../app/app-context";
import { usePomodoroTiming } from "../app/use-pomodoro-timing";
import { formatTimerRemaining } from "../lib/date";

/**
 * A button that clears the screen down to the current focus: the task, its notes and the time.
 * Renders nothing without a focus session.
 */
export const FocusMode = () => {
  const { t } = useTranslation("pomodoro");
  const { pomodoro } = useAppContext();
  const [open, setOpen] = useState(false);
  const openerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const session = pomodoro.state.activeSession;
  const timing = usePomodoroTiming(session);
  const focusing = session?.kind === "focus";

  useEffect(() => {
    if (!focusing) {
      setOpen(false);
    } else if (open) {
      dialogRef.current?.focus();
    }
  }, [focusing, open]);

  if (!focusing) {
    return null;
  }

  const close = () => {
    setOpen(false);
    openerRef.current?.focus();
  };
  const paused = session.status === "paused";

  return (
    <>
      <button ref={openerRef} className="button" type="button" onClick={() => setOpen(true)}>
        {t("focusMode.open")}
      </button>
      {open
        ? createPortal(
            <div
              ref={dialogRef}
              className="focus-mode"
              role="dialog"
              aria-modal="true"
              aria-label={t("focusMode.title")}
              tabIndex={-1}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  close();
                } else if (event.key === "Tab") {
                  const nodes = [...event.currentTarget.querySelectorAll<HTMLElement>("button")];
                  const edge = event.shiftKey ? nodes[0] : nodes[nodes.length - 1];
                  if (document.activeElement === edge || !nodes.includes(event.target as never)) {
                    event.preventDefault();
                    (event.shiftKey ? nodes[nodes.length - 1] : nodes[0])?.focus();
                  }
                }
              }}
            >
              <p className="focus-mode__task">
                {pomodoro.currentTask?.title ??
                  pomodoro.currentActivityLabel ??
                  t("noTaskAssigned")}
              </p>
              <strong className="focus-mode__clock">
                {timing.valid ? formatTimerRemaining(timing.remainingMs) : t("timerPlaceholder")}
              </strong>
              {pomodoro.currentTask?.notes ? (
                <p className="focus-mode__notes">{pomodoro.currentTask.notes}</p>
              ) : null}
              <div className="form-actions">
                <button
                  className="button"
                  type="button"
                  onClick={() => void (paused ? pomodoro.resumeCurrent() : pomodoro.pauseCurrent())}
                >
                  {paused ? t("actions.resume") : t("actions.pause")}
                </button>
                <button className="button button--ghost" type="button" onClick={close}>
                  {t("focusMode.close")}
                </button>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
};
