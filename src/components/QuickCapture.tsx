import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { useAppContext } from "../app/app-context";
import { DESKTOP_CAPTURE_EVENT, onDesktopEvent } from "../lib/desktop-menu";
import { notifyGtdExternalChange } from "../app/gtd-external-change";
import { parseCapture } from "../domain/capture-syntax";
import { type SearchHit, type SearchPage, searchEverything } from "../domain/search";
import type { DailyEntry, Project, Task, TaskContext } from "../domain/types";
import { buildIsoFromLocalDateAndTime, formatDateShort, getTodayDate } from "../lib/date";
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
  const [found, setFound] = useState<{
    projects: Project[];
    tasks: Task[];
    contexts: TaskContext[];
    entries: DailyEntry[];
  }>({ projects: [], tasks: [], contexts: [], entries: [] });
  const parsed = parseCapture(
    title,
    getTodayDate(),
    found.projects
      .filter((project) => project.status === "active" || project.status === "on_hold")
      .map((project) => ({ id: project.id, name: project.title })),
    found.contexts,
  );
  const understood = [
    parsed.date ? t("capture.scheduled", { date: formatDateShort(parsed.date) }) : null,
    parsed.project ? t("capture.project", { name: parsed.project.name }) : null,
    ...parsed.contexts.map((context) => context.name),
  ].filter(Boolean);
  const hits = open
    ? searchEverything(title, pages, found.projects, found.tasks, found.entries)
    : [];

  useEffect(() => {
    if (!open) {
      return;
    }
    let cancelled = false;
    void Promise.all([
      repository.listProjects(),
      repository.listTasks({ includeCompleted: true }),
      repository.listContexts(),
      repository.listDailyEntries(),
    ]).then(([projects, tasks, contexts, entries]) => {
      if (!cancelled) {
        setFound({ projects, tasks, contexts, entries });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open, repository]);

  const openHit = (hit: SearchHit) => {
    setOpen(false);
    setTitle("");
    navigate(hit.to, {
      state: hit.focus ? { focus: hit.focus } : hit.query ? { query: hit.query } : null,
    });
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

  // The menu-bar item and the Mac-wide shortcut ask for the same dialog.
  useEffect(() => onDesktopEvent(DESKTOP_CAPTURE_EVENT, () => showRef.current()), []);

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
      {/* In <body>: the sticky sidebar is its own stacking context, under the page's panels. */}
      {open
        ? createPortal(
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
                    await repository.createTask({
                      title: parsed.title,
                      bucket: parsed.date ? "scheduled" : "inbox",
                      scheduledFor: parsed.date
                        ? buildIsoFromLocalDateAndTime(parsed.date, "09:00")
                        : null,
                      projectId: parsed.project?.id ?? null,
                      contextIds: parsed.contexts.map((context) => context.id),
                    });
                    setAdded(parsed.title);
                    setTitle("");
                    notifyGtdExternalChange();
                  }}
                />
                {understood.length > 0 ? (
                  <p className="capture-understood">
                    {parsed.title} → {understood.join(" · ")}
                  </p>
                ) : null}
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
            </div>,
            document.body,
          )
        : null}
    </>
  );
};
