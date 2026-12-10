/** Choices offered to correct one line of the preview. */
import type {
  AllocationTarget,
  ProposedBlock,
  ReviewItem,
  TimeAllocationRuleField,
} from "../../domain/time-allocation/types";
import { isPrivateChannelKey } from "../../domain/time-allocation/signals";
import { TIME_ALLOCATION_RULE_FIELDS } from "../../domain/time-allocation/types";

export interface TargetOption {
  value: string;
  label: string;
  group: "projects" | "tasks";
  target: AllocationTarget;
}

export const targetValue = (target: AllocationTarget): string =>
  target.taskId ? `t:${target.taskId}` : `p:${target.projectId}`;

export const buildTargetOptions = (
  projects: readonly { id: string; title: string; status: string }[],
  tasks: readonly { id: string; title: string; projectId: string | null }[],
): TargetOption[] => {
  const projectNames = new Map(projects.map((project) => [project.id, project.title]));
  const projectOptions: TargetOption[] = projects
    .filter((project) => project.status === "active" || project.status === "on_hold")
    .map((project) => ({
      value: `p:${project.id}`,
      label: project.title,
      group: "projects" as const,
      target: { projectId: project.id, taskId: null },
    }));
  const taskOptions: TargetOption[] = tasks.map((task) => {
    const project = task.projectId ? projectNames.get(task.projectId) : undefined;
    return {
      value: `t:${task.id}`,
      label: project ? `${project} · ${task.title}` : task.title,
      group: "tasks" as const,
      target: { projectId: task.projectId, taskId: task.id },
    };
  });
  const byLabel = (a: TargetOption, b: TargetOption) => a.label.localeCompare(b.label, "fr");
  return [...projectOptions.sort(byLabel), ...taskOptions.sort(byLabel)];
};

export interface Matcher {
  field: TimeAllocationRuleField;
  pattern: string;
}

const isField = (value: string): value is TimeAllocationRuleField =>
  (TIME_ALLOCATION_RULE_FIELDS as readonly string[]).includes(value);

/** What a rule could match on this line, the most telling first. */
export const matchersFor = (line: ProposedBlock | ReviewItem): Matcher[] => {
  const matchers: Matcher[] = [];
  const add = (field: string, pattern: string) => {
    if (!isField(field) || !pattern) return;
    if (matchers.some((item) => item.field === field && item.pattern === pattern)) return;
    matchers.push({ field, pattern });
  };
  for (const key of Object.keys(line.signals)) {
    // A rule matches the conversation name, which the evidence below provides.
    if (isPrivateChannelKey(key)) continue;
    const separator = key.indexOf(":");
    add(key.slice(0, separator), key.slice(separator + 1));
  }
  const { evidence } = line;
  for (const value of evidence.channels.slice(0, 2)) add("channel", value);
  for (const value of evidence.repos.slice(0, 2)) add("repo", value);
  for (const value of evidence.domains.slice(0, 3)) add("domain", value);
  for (const value of evidence.files.slice(0, 2)) add("file", value);
  for (const value of evidence.apps.slice(0, 3)) add("app", value);
  for (const value of evidence.titles.slice(0, 3)) add("title", value);
  return matchers;
};
