import { formatZonedTime } from "../../domain/time-allocation/timezone";
import type { AllocationProject, AllocationTask } from "../../domain/time-allocation/types";
import { t } from "../../i18n";

export const formatMinutes = (minutes: number): string => {
  const rounded = Math.round(minutes);
  const hours = Math.floor(rounded / 60);
  const rest = rounded % 60;
  if (hours === 0) return t("duration.minutes", { ns: "timeAllocation", minutes: rest });
  return rest === 0
    ? t("duration.hours", { ns: "timeAllocation", hours })
    : t("duration.hoursMinutes", {
        ns: "timeAllocation",
        hours,
        minutes: String(rest).padStart(2, "0"),
      });
};

export const formatSeconds = (seconds: number): string => formatMinutes(seconds / 60);

export const formatRange = (startAt: string, endAt: string, timeZone: string): string =>
  `${formatZonedTime(startAt, timeZone)} – ${formatZonedTime(endAt, timeZone)}`;

export interface Names {
  projects: ReadonlyMap<string, string>;
  tasks: ReadonlyMap<string, string>;
}

export const buildNames = (
  projects: readonly Pick<AllocationProject, "id" | "title">[],
  tasks: readonly Pick<AllocationTask, "id" | "title">[],
): Names => ({
  projects: new Map(projects.map((project) => [project.id, project.title])),
  tasks: new Map(tasks.map((task) => [task.id, task.title])),
});

/** "Project · Task", whichever parts exist. */
export const targetLabel = (
  names: Names,
  target: { projectId: string | null; taskId: string | null },
): string => {
  const parts: string[] = [];
  if (target.projectId) {
    parts.push(
      names.projects.get(target.projectId) ?? t("target.unknownProject", { ns: "timeAllocation" }),
    );
  }
  if (target.taskId) {
    parts.push(names.tasks.get(target.taskId) ?? t("target.unknownTask", { ns: "timeAllocation" }));
  }
  return parts.join(" · ");
};
