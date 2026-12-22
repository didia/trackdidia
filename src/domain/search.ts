import type { DailyEntry, Project, Task, TaskBucket } from "./types";

export interface SearchPage {
  to: string;
  label: string;
}

export interface SearchHit {
  key: string;
  kind: "page" | "project" | "task" | "done" | "journal";
  label: string;
  to: string;
  /** CSS selector of the row to bring into view once the page is there. */
  focus?: string;
  /** Text to put in the destination's own search box. */
  query?: string;
}

const PER_KIND = 5;

const bucketRoutes: Record<TaskBucket, string> = {
  inbox: "/inbox",
  next_action: "/next-actions",
  scheduled: "/scheduled",
  waiting_for: "/waiting-for",
  someday_maybe: "/someday-maybe",
  reference: "/references",
  planned: "/projects",
};

/** Case and accents do not count, so "ecrire" finds "Écrire". */
const fold = (value: string): string =>
  value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase();

export const searchEverything = (
  query: string,
  pages: readonly SearchPage[],
  projects: readonly Project[],
  tasks: readonly Task[],
  entries: readonly DailyEntry[] = [],
): SearchHit[] => {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.join("").length < 2) return [];
  const matches = (text: string) => {
    const haystack = fold(text);
    return words.every((word) => haystack.includes(word));
  };

  return [
    ...pages
      .filter((page) => matches(page.label))
      .slice(0, PER_KIND)
      .map((page) => ({ key: page.to, kind: "page" as const, label: page.label, to: page.to })),
    ...projects
      .filter((project) => project.status === "active" || project.status === "on_hold")
      .filter((project) => matches(project.title))
      .slice(0, PER_KIND)
      .map((project) => ({
        key: project.id,
        kind: "project" as const,
        label: project.title,
        to: "/projects",
        focus: `[data-project-id="${project.id}"]`,
      })),
    ...tasks
      .filter((task) => task.status === "active" && matches(task.title))
      .slice(0, PER_KIND)
      .map((task) => ({
        key: task.id,
        kind: "task" as const,
        label: task.title,
        to: bucketRoutes[task.bucket],
        focus: `[data-task-id="${task.id}"]`,
      })),
    ...tasks
      .filter((task) => task.status === "completed" && matches(task.title))
      .slice(0, PER_KIND)
      .map((task) => ({
        key: task.id,
        kind: "done" as const,
        label: task.title,
        to: "/terminees",
      })),
    ...entries
      .flatMap((entry) => {
        const note = [entry.morningIntention, entry.nightReflection, entry.tomorrowFocus].find(
          (text) => text && matches(text),
        );
        return note
          ? [
              {
                key: `journal:${entry.date}`,
                kind: "journal" as const,
                label: `${entry.date} · ${note.split("\n")[0].slice(0, 80)}`,
                to: "/journal",
                query: query.trim(),
              },
            ]
          : [];
      })
      .slice(0, PER_KIND),
  ];
};
