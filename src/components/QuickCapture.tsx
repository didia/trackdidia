import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { useAppContext } from "../app/app-context";
import { notifyGtdExternalChange } from "../app/gtd-external-change";
import { type SearchHit, type SearchPage, searchEverything } from "../domain/search";
import type { Project, Task } from "../domain/types";
import { QuickAddForm } from "./QuickAddForm";

/**
 * Capture to the Inbox from any page: ⌘K (Ctrl+K elsewhere) or the sidebar button, type, Enter.
 * The dialog stays open so several thoughts can be emptied in a row; Escape closes it.
 * What is typed also searches pages, projects and open tasks; Enter still captures.
 */
export const QuickCapture = ({ pages = [] }: { pages?: readonly SearchPage[] }) => {
  const { t } = useTranslation("nav");
  const { repository } = useAppContext();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [added, setAdded] = useState("");
  const dialogRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const navigate = useNavigate();
  const [found, setFound] = useState<{ projects: Project[]; tasks: Task[] }>({
    projects: [],
    tasks: [],
  });
  const hits = open ? searchEverything(title, pages, found.projects, found.tasks) : [];

  useEffect(() => {
    if (!open) {
      return;
    }
    let cancelled = false;
    void Promise.all([
      repository.listProjects(),
      repository.listTasks({ includeCompleted: false }),
    ]).then(([projects, tasks]) => {
      if (!cancelled) {
        setFound({ projects, tasks });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open, repository]);

  const openHit = (hit: SearchHit) => {
    setOpen(false);
    setTitle("");
    navigate(hit.to, { state: hit.focus ? { focus: hit.focus } : null });
  };

  const show = () => {
    // A second ⌘K must not replace the element focus goes back to with one inside the dialog.
    if (open) {
      return;
    }
    openerRef.current = document.activeElement as HTMLElement | null;
    setAdded("");
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    openerRef.current?.focus();
  };
  const showRef = useRef(show);
  showRef.current = show;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        showRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (open) {
      dialogRef.current?.querySelector("input")?.focus();
    }
  }, [open]);

  return (
    <>
      <button className="nav__capture" type="button" onClick={show}>
        <span>{t("capture.button")}</span>
        <kbd>⌘K</kbd>
      </button>
      {open ? (
        // biome-ignore lint/a11y/noStaticElementInteractions: the backdrop closes on click.
        <div
          className="capture-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              close();
            }
          }}
        >
          <div
            ref={dialogRef}
            className="capture-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={t("capture.title")}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                close();
              } else if (event.key === "Tab") {
                // Keep focus inside the dialog.
                const nodes = [
                  ...event.currentTarget.querySelectorAll<HTMLElement>(
                    "input, a[href], button:not(:disabled)",
                  ),
                ];
                const edge = event.shiftKey ? nodes[0] : nodes[nodes.length - 1];
                if (document.activeElement === edge) {
                  event.preventDefault();
                  (event.shiftKey ? nodes[nodes.length - 1] : nodes[0])?.focus();
                }
              }
            }}
          >
            <h2>{t("capture.title")}</h2>
            <QuickAddForm
              value={title}
              onChange={setTitle}
              placeholder={t("capture.placeholder")}
              buttonLabel={t("capture.add")}
              onSubmit={async () => {
                await repository.createTask({ title, bucket: "inbox" });
                setAdded(title.trim());
                setTitle("");
                notifyGtdExternalChange();
              }}
            />
            {hits.length > 0 ? (
              <ul className="search-hits" aria-label={t("capture.results")}>
                {hits.map((hit) => (
                  <li key={hit.key}>
                    <button type="button" onClick={() => openHit(hit)}>
                      <span>{hit.label}</span>
                      <small>{t(`capture.kind.${hit.kind}`)}</small>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="muted-copy" role="status">
              {added ? t("capture.added", { title: added }) : t("capture.hint")}
            </p>
            <button className="button button--ghost" type="button" onClick={close}>
              {t("capture.close")}
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
};
