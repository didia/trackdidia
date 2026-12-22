/** How a client names projects and contexts, shared by the writing tools. */
import type { Project } from "../../domain/types";
import { buildContextId } from "../gtd/shared";

export const isValidLocalTime = (value: string): boolean => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

export interface Lookups {
  projects: Project[];
  contexts: { id: string; name: string }[];
}

export const findActiveProject = (value: string, projects: Project[]): Project | null => {
  const wanted = value.trim().toLowerCase();
  const active = projects.filter((project) => project.status === "active");
  return (
    active.find((project) => project.id === value.trim()) ??
    active.find((project) => project.title.trim().toLowerCase() === wanted) ??
    null
  );
};

export const resolveContextIds = (values: unknown, contexts: Lookups["contexts"]): string[] => {
  if (values === undefined || values === null) {
    return [];
  }
  if (!Array.isArray(values) || values.some((value) => typeof value !== "string")) {
    throw new Error("contexts must be an array of strings");
  }
  const ids = new Set<string>();
  for (const raw of values as string[]) {
    const wanted = raw.trim().toLowerCase();
    const match =
      contexts.find((context) => context.id === raw.trim()) ??
      contexts.find((context) => context.name.trim().toLowerCase() === wanted) ??
      contexts.find((context) => context.id === buildContextId(raw));
    if (!match) {
      throw new Error(`Unknown context "${raw}". Call list_contexts.`);
    }
    ids.add(match.id);
  }
  return [...ids];
};
