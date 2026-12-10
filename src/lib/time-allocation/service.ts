/**
 * Loads what the engine needs, and writes what the user confirms. Proposals themselves are never
 * stored: the screen recomputes them from the loaded input, so running twice cannot duplicate
 * anything and confirmed entries are never touched.
 */
import { buildEntryDrafts } from "../../domain/time-allocation/drafts";
import {
  agreementRate,
  type DayEvaluation,
  evaluateDay,
} from "../../domain/time-allocation/evaluate";
import { getZonedDayRange, toZonedDate } from "../../domain/time-allocation/timezone";
import type {
  AllocationDayInput,
  AllocationPomodoroSegment,
  DayProposal,
  TimeEntry,
} from "../../domain/time-allocation/types";
import type { AppSettings, PomodoroSessionDetails, Task, TaskEvent } from "../../domain/types";
import { addDays } from "../date";
import { formatUnknownError, logDebug } from "../debug";
import type { AppRepository } from "../storage/repository";
import { type GitCommitListing, listGitCommits } from "./git-commits";
import {
  fetchDayActivity,
  RescueTimeIntervalError,
  type RescueTimeJsonFetcher,
} from "./rescuetime-interval";

export const MAX_PERIOD_DAYS = 31;
export const HISTORY_DAYS = 180;
export const EVALUATION_DAYS = 14;
const EVALUATION_LOOKBACK_DAYS = 120;
const COMMIT_BEFORE_MS = 30 * 60_000;
const COMMIT_AFTER_MS = 15 * 60_000;

export class MissingRescueTimeKeyError extends Error {
  constructor() {
    super("rescuetime_key_missing");
    this.name = "MissingRescueTimeKeyError";
  }
}

export interface TimeAllocationDependencies {
  fetchJson?: RescueTimeJsonFetcher;
  listCommits?: (
    repos: readonly string[],
    sinceMs: number,
    untilMs: number,
  ) => Promise<GitCommitListing>;
  now?: () => Date;
}

export interface LoadedDay {
  input: AllocationDayInput;
  /** Repositories whose commits could not be read: the proposal was built without them. */
  failedRepos: string[];
}

export const todayInAccountZone = (settings: AppSettings, now: Date = new Date()): string =>
  toZonedDate(now, settings.timeAllocationTimeZone);

/** Entries dated strictly before this date lose their window titles. */
export const evidenceCutoffDate = (settings: AppSettings, today: string): string =>
  settings.timeAllocationEvidenceRetentionDays === 0
    ? "9999-12-31"
    : addDays(today, -settings.timeAllocationEvidenceRetentionDays);

export const purgeExpiredEvidence = (
  repository: AppRepository,
  settings: AppSettings,
  now: Date = new Date(),
): Promise<number> =>
  repository.purgeTimeEntryEvidence(
    evidenceCutoffDate(settings, todayInAccountZone(settings, now)),
  );

const pomodoroSegments = (
  sessions: readonly PomodoroSessionDetails[],
): AllocationPomodoroSegment[] =>
  sessions
    .filter((session) => session.kind === "focus")
    .flatMap((session) =>
      session.segments.map((segment) => ({
        taskId: segment.taskId,
        startedAt: segment.startedAt,
        endedAt: segment.endedAt ?? session.completedAt ?? session.cancelledAt ?? session.endsAt,
      })),
    );

const dayTaskIds = (
  date: string,
  timeZone: string,
  tasks: readonly Task[],
  events: readonly TaskEvent[],
  segments: readonly AllocationPomodoroSegment[],
): string[] => {
  const onDate = (value: string | null) => {
    if (!value) return false;
    // A bare date is already a calendar day.
    return value.length === 10 ? value === date : toZonedDate(value, timeZone) === date;
  };
  const ids = new Set<string>();
  for (const task of tasks) {
    if (onDate(task.scheduledFor) || onDate(task.completedAt)) ids.add(task.id);
  }
  for (const event of events) {
    if (event.eventDate === date && event.type !== "task_created") ids.add(event.taskId);
  }
  for (const segment of segments) {
    if (segment.taskId && onDate(segment.startedAt)) ids.add(segment.taskId);
  }
  return [...ids].sort();
};

export const loadDay = async (
  repository: AppRepository,
  settings: AppSettings,
  date: string,
  dependencies: TimeAllocationDependencies = {},
): Promise<LoadedDay> => {
  const apiKey = settings.rescuetimeApiKey.trim();
  if (!apiKey) throw new MissingRescueTimeKeyError();
  const timeZone = settings.timeAllocationTimeZone;
  const today = todayInAccountZone(settings, dependencies.now?.() ?? new Date());
  const rows = await fetchDayActivity(apiKey, date, dependencies.fetchJson);
  const range = getZonedDayRange(date, timeZone);

  let listing: GitCommitListing = { commits: [], failed: [] };
  try {
    listing = await (dependencies.listCommits ?? listGitCommits)(
      settings.timeAllocationGitRepos,
      range.startMs - COMMIT_BEFORE_MS,
      range.endMs + COMMIT_AFTER_MS,
    );
  } catch (error) {
    // Commits only refine the proposal: a failure must not lose the day.
    logDebug("warn", "time-allocation", "Git commits unavailable", formatUnknownError(error));
    listing = { commits: [], failed: [...settings.timeAllocationGitRepos] };
  }

  // Stored data is read last: it may change while the network and git are answering.
  const [projects, tasks, events, sessions, rules, entries, history] = await Promise.all([
    repository.listProjects(),
    repository.listTasks({ includeCompleted: true }),
    repository.listTaskEvents(),
    Promise.all(
      // Sessions are filed under the machine's local date, which may differ from the account's.
      [addDays(date, -1), date, addDays(date, 1)].map((day) =>
        repository.listPomodoroSessions(day),
      ),
    ),
    repository.listTimeAllocationRules(),
    repository.listTimeEntries({ from: addDays(date, -1), to: addDays(date, 1) }),
    repository.listTimeEntries({
      from: addDays(date, -HISTORY_DAYS),
      to: today > date ? today : date,
    }),
  ]);

  const segments = pomodoroSegments(sessions.flat());
  return {
    failedRepos: listing.failed,
    input: {
      date,
      today,
      timeZone,
      recentDays: settings.timeAllocationRecentDays,
      rows,
      projects: projects.map(({ id, title, status }) => ({ id, title, status })),
      tasks: tasks.map(({ id, title, notes, projectId }) => ({ id, title, notes, projectId })),
      dayTaskIds: dayTaskIds(date, timeZone, tasks, events, segments),
      pomodoro: segments,
      commits: listing.commits,
      rules,
      entries,
      history,
    },
  };
};

/** Every date from `from` to `to`, capped at `MAX_PERIOD_DAYS`. Empty when the order is wrong. */
export const periodDates = (from: string, to: string): string[] => {
  const dates: string[] = [];
  for (let date = from; date <= to && dates.length < MAX_PERIOD_DAYS; date = addDays(date, 1)) {
    dates.push(date);
  }
  return dates;
};

/** Writes the proposal's blocks and explicit ignores as one batch. */
export const confirmProposal = async (
  repository: AppRepository,
  settings: AppSettings,
  proposal: DayProposal,
  now: Date = new Date(),
): Promise<TimeEntry[]> => {
  const today = todayInAccountZone(settings, now);
  const keepEvidence =
    settings.timeAllocationEvidenceRetentionDays > 0 &&
    proposal.date >= evidenceCutoffDate(settings, today);
  const saved = await repository.confirmTimeEntries(buildEntryDrafts(proposal, { keepEvidence }));
  try {
    await purgeExpiredEvidence(repository, settings, now);
  } catch (error) {
    logDebug("warn", "time-allocation", "Evidence purge failed", formatUnknownError(error));
  }
  return saved;
};

export interface EvaluationReport {
  days: DayEvaluation[];
  failedDates: string[];
  /** Null when there is no confirmed day to compare with. */
  agreement: number | null;
}

/** Replays the engine on the most recent confirmed days. */
export const evaluateRecentDays = async (
  repository: AppRepository,
  settings: AppSettings,
  dependencies: TimeAllocationDependencies = {},
): Promise<EvaluationReport> => {
  if (!settings.rescuetimeApiKey.trim()) throw new MissingRescueTimeKeyError();
  const today = todayInAccountZone(settings, dependencies.now?.() ?? new Date());
  const entries = await repository.listTimeEntries({
    from: addDays(today, -EVALUATION_LOOKBACK_DAYS),
    to: today,
  });
  const dates = [...new Set(entries.map((entry) => entry.date))]
    .sort()
    .reverse()
    .slice(0, EVALUATION_DAYS);

  const days: DayEvaluation[] = [];
  const failedDates: string[] = [];
  for (const date of dates) {
    try {
      const { input } = await loadDay(repository, settings, date, dependencies);
      days.push(evaluateDay(input));
    } catch (error) {
      // A refused key fails every day: report it once.
      if (error instanceof RescueTimeIntervalError && error.code === "auth") throw error;
      failedDates.push(date);
    }
  }
  return { days, failedDates, agreement: agreementRate(days) };
};
