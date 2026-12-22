/** One task or one project in full: the lists only carry previews of the notes. */
import type { Task } from "../../domain/types";
import { getTodayDate } from "../date";
import { effectiveTaskContextIds } from "../gtd/engine";
import { daysBetweenLocalDates } from "../gtd/next-action-age";
import { toLocalDateString } from "../gtd/shared";
import type { AppRepository } from "../storage/repository";
import { type Args, type BridgeAccess, type BridgeTool, optionalString, textResult } from "./common";
import { loadVisibility } from "./visibility";

export const MAX_FULL_NOTES_LENGTH = 40_000;
const MAX_PROJECT_TASKS = 100;
const PREVIEW_LENGTH = 200;

const idSchema = (key: string) => ({
  type: "object",
  properties: { [key]: { type: "string" } },
  required: [key],
  additionalProperties: false,
});

export const DETAIL_TOOLS: BridgeTool[] = [
  {
    name: "get_task",
    requires: { section: "tasks" },
    description:
      "One task in full: complete notes, link, dates and status, finished tasks included. Read-only.",
    inputSchema: idSchema("taskId"),
  },
  {
    name: "get_project",
    requires: { section: "tasks" },
    description:
      "One project in full: complete notes and its open tasks with short note previews. Read-only.",
    inputSchema: idSchema("projectId"),
  },
];

const requiredId = (args: Args, key: string): string => {
  const id = optionalString(args, key, 200)?.trim();
  if (!id) throw new Error(`${key} is required`);
  return id;
};

const fullNotes = (notes: string) =>
  notes.length > MAX_FULL_NOTES_LENGTH
    ? { notes: notes.slice(0, MAX_FULL_NOTES_LENGTH), notesTruncated: true }
    : { notes };

const taskFields = (task: Task) => ({
  id: task.id,
  title: task.title,
  bucket: task.bucket,
  status: task.status,
  projectId: task.projectId,
  deadline: task.deadline,
  scheduledFor: task.scheduledFor,
  sourceUrl: task.sourceUrl,
  updatedAt: task.updatedAt,
});

const getTask = async (repository: AppRepository, args: Args, access: BridgeAccess) => {
  const taskId = requiredId(args, "taskId");
  const [tasks, { visibility, projects }] = await Promise.all([
    repository.listTasks({ includeCompleted: true }),
    loadVisibility(repository),
  ]);
  const task = tasks.find((candidate) => candidate.id === taskId);
  // A hidden task reads as unknown: that it exists is already something.
  if (!task || visibility.isHiddenTask(task)) throw new Error(`No task with id "${taskId}".`);

  const names = access.sections.includes("names");
  const contextNames = new Map(visibility.visibleContexts.map((c) => [c.id, c.name]));
  const project = visibility.visibleProjects.find((p) => p.id === task.projectId);
  return textResult({
    ...taskFields(task),
    ...fullNotes(task.notes),
    createdAt: task.createdAt,
    completedAt: task.completedAt,
    recurring: task.isRecurringInstance,
    ageDays: daysBetweenLocalDates(toLocalDateString(task.createdAt), getTodayDate()),
    ...(names
      ? {
          project: project?.title ?? null,
          contexts: effectiveTaskContextIds(task, projects).map((id) => contextNames.get(id) ?? id),
        }
      : { withheld: ["names"] }),
  });
};

const getProject = async (repository: AppRepository, args: Args, access: BridgeAccess) => {
  const projectId = requiredId(args, "projectId");
  const [tasks, { visibility }] = await Promise.all([
    repository.listTasks({ includeCompleted: false }),
    loadVisibility(repository),
  ]);
  const project = visibility.visibleProjects.find((candidate) => candidate.id === projectId);
  if (!project) throw new Error(`No project with id "${projectId}".`);

  const names = access.sections.includes("names");
  const contextNames = new Map(visibility.visibleContexts.map((c) => [c.id, c.name]));
  const open = tasks
    .filter(
      (task) =>
        task.projectId === project.id && task.status === "active" && !visibility.isHiddenTask(task),
    )
    .sort(
      (a, b) =>
        (a.plannedOrder ?? Number.MAX_SAFE_INTEGER) - (b.plannedOrder ?? Number.MAX_SAFE_INTEGER) ||
        a.createdAt.localeCompare(b.createdAt) ||
        a.id.localeCompare(b.id),
    );
  return textResult({
    id: project.id,
    status: project.status,
    statusChangedAt: project.statusChangedAt,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    ...fullNotes(project.notes),
    ...(names
      ? {
          title: project.title,
          contexts: project.contextIds.map((id) => contextNames.get(id) ?? id),
        }
      : { withheld: ["names"] }),
    hasNextAction: open.some((task) => task.bucket === "next_action"),
    openTaskCount: open.length,
    filter: visibility.filterInfo(tasks, names),
    tasks: open.slice(0, MAX_PROJECT_TASKS).map((task) => ({
      ...taskFields(task),
      notes:
        task.notes.length > PREVIEW_LENGTH
          ? `${task.notes.slice(0, PREVIEW_LENGTH)}…`
          : task.notes,
    })),
  });
};

export const callDetailTool = (
  repository: AppRepository,
  name: string,
  args: Args,
  access: BridgeAccess,
): Promise<unknown> | null => {
  // Listing a tool is not the check: a client may call one it was never shown.
  const tool = DETAIL_TOOLS.find((candidate) => candidate.name === name);
  if (!tool) return null;
  if (!access.sections.includes("tasks")) {
    return Promise.reject(new Error("This client may not read tasks."));
  }
  return name === "get_task"
    ? getTask(repository, args, access)
    : getProject(repository, args, access);
};
