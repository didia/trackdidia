/** Guesses from titles: day tasks and project names, repositories, git commits, Pomodoros. */
import { normalizeText } from "./rules";
import type { RowSignals } from "./signals";
import { groupKey } from "./targets";
import type {
  AllocationConfidence,
  AllocationPomodoroSegment,
  AllocationProject,
  AllocationReason,
  AllocationTarget,
  AllocationTask,
} from "./types";

export interface Candidate {
  /** Null suggests ignoring the time. */
  target: AllocationTarget | null;
  reason: AllocationReason;
  detail: string;
  /** What to store instead of `detail` when that one holds text read on screen. */
  storedDetail?: string;
  confidence: AllocationConfidence;
  /** Evidence pointed at different tasks of the project: no later evidence may pick one. */
  taskConflict?: boolean;
}

const STOPWORDS = new Set(
  (
    "avec pour dans sans sous chez cette ceux leur leurs notre votre mais plus moins tout tous toute " +
    "faire fais fait revoir mettre jour liste suivi suite point notes note task tasks tache taches " +
    "projet projets project projects meeting reunion appel call email mail code test tests fix " +
    "add new page view app apps web dev prod main master feature update review work this that from " +
    "with into your have will about the and for des les une aux sur par nos vos ses document " +
    "documents file files google chrome slack github team teams chat docs sheet draft"
  ).split(" "),
);

const words = (text: string): string[] =>
  normalizeText(text)
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

const keywordsOf = (text: string): string[] => [
  ...new Set(words(text).filter((word) => word.length >= 4 && !STOPWORDS.has(word))),
];

const slug = (text: string): string => words(text).join("");

interface ProjectName {
  projectId: string;
  title: string;
  phrase: string;
  slug: string;
}

export interface HeuristicIndex {
  projects: ProjectName[];
  /** Keywords that point to exactly one project (or project-less task). */
  keywords: Map<string, AllocationTarget>;
}

const OPEN_STATUSES = new Set(["active", "on_hold"]);

export const buildHeuristicIndex = (
  projects: readonly AllocationProject[],
  tasks: readonly AllocationTask[],
  dayTaskIds: readonly string[],
): HeuristicIndex => {
  const open = projects
    .filter((project) => OPEN_STATUSES.has(project.status))
    .slice()
    .sort((a, b) => a.id.localeCompare(b.id));
  const names = open.map((project) => ({
    projectId: project.id,
    title: project.title,
    phrase: words(project.title).join(" "),
    slug: slug(project.title),
  }));

  const found = new Map<string, Map<string, AllocationTarget>>();
  const add = (keyword: string, target: AllocationTarget) => {
    const groups = found.get(keyword) ?? new Map<string, AllocationTarget>();
    const group = groupKey(target);
    const existing = groups.get(group);
    // Several tasks of one project sharing a word: the word names the project, not a task.
    groups.set(
      group,
      existing && existing.taskId !== target.taskId ? { ...target, taskId: null } : target,
    );
    found.set(keyword, groups);
  };
  for (const project of open) {
    for (const keyword of keywordsOf(project.title)) {
      add(keyword, { projectId: project.id, taskId: null });
    }
  }
  const dayTasks = new Set(dayTaskIds);
  for (const task of tasks.slice().sort((a, b) => a.id.localeCompare(b.id))) {
    if (!dayTasks.has(task.id)) continue;
    for (const keyword of keywordsOf(`${task.title} ${task.notes.slice(0, 500)}`)) {
      add(keyword, { projectId: task.projectId, taskId: task.id });
    }
  }

  const keywords = new Map<string, AllocationTarget>();
  for (const [keyword, groups] of found) {
    if (groups.size === 1) keywords.set(keyword, [...groups.values()][0]);
  }
  return { projects: names, keywords };
};

const projectTarget = (projectId: string): AllocationTarget => ({ projectId, taskId: null });

/** A repository or channel name against project names. */
export const matchNameToProject = (
  index: HeuristicIndex,
  name: string,
): { target: AllocationTarget; confidence: AllocationConfidence } | null => {
  const value = slug(name);
  if (!value) return null;
  const exact = index.projects.find((project) => project.slug === value);
  if (exact) return { target: projectTarget(exact.projectId), confidence: "high" };
  const partial = index.projects.filter(
    (project) =>
      project.slug.length >= 4 &&
      value.length >= 4 &&
      (value.includes(project.slug) || project.slug.includes(value)),
  );
  return partial.length === 1
    ? { target: projectTarget(partial[0].projectId), confidence: "medium" }
    : null;
};

export interface KeywordHit {
  target: AllocationTarget;
  keyword: string;
}

export const keywordHits = (index: HeuristicIndex, text: string): KeywordHit[] =>
  keywordsOf(text).flatMap((keyword) => {
    const target = index.keywords.get(keyword);
    return target ? [{ target, keyword }] : [];
  });

export const signalText = (signals: RowSignals): string =>
  [signals.title, signals.domain, signals.channel, signals.repo, signals.file]
    .filter(Boolean)
    .join(" ");

/** The project whose whole title appears in the text, longest title first. */
export const matchProjectPhrase = (
  index: HeuristicIndex,
  text: string,
): { target: AllocationTarget; title: string } | null => {
  const haystack = ` ${words(text).join(" ")} `;
  const match = index.projects
    .filter((project) => project.phrase.length >= 4 && haystack.includes(` ${project.phrase} `))
    .sort((a, b) => b.phrase.length - a.phrase.length || a.projectId.localeCompare(b.projectId))[0];
  return match ? { target: projectTarget(match.projectId), title: match.title } : null;
};

/** A Pomodoro that covers at least half of the slot says what was being worked on. */
export const pomodoroCandidate = (
  slotStartMs: number,
  slotMs: number,
  segments: readonly AllocationPomodoroSegment[],
  tasks: ReadonlyMap<string, AllocationTask>,
): Candidate | null => {
  const overlaps = new Map<string, number>();
  for (const segment of segments) {
    if (!segment.taskId || !tasks.has(segment.taskId)) continue;
    const start = Math.max(slotStartMs, Date.parse(segment.startedAt));
    const end = Math.min(slotStartMs + slotMs, Date.parse(segment.endedAt));
    if (end <= start) continue;
    overlaps.set(segment.taskId, (overlaps.get(segment.taskId) ?? 0) + (end - start));
  }
  const best = [...overlaps.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  if (!best || best[1] < slotMs / 2) return null;
  const task = tasks.get(best[0]) as AllocationTask;
  return {
    target: { projectId: task.projectId, taskId: task.id },
    reason: "pomodoro",
    detail: task.title,
    confidence: "high",
  };
};
