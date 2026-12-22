import type { Project } from "../../domain/types";
import { nowIso } from "../gtd/shared";

/** A new active project, for the writer to stamp with an id. */
export const createProjectDraft = (input: {
  title: string;
  notes: string;
  contextIds: string[];
}): Project => {
  const timestamp = nowIso();
  return {
    id: "",
    title: input.title,
    status: "active",
    statusChangedAt: timestamp,
    notes: input.notes,
    contextIds: [...input.contextIds],
    source: "manual",
    sourceExternalId: null,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
};
