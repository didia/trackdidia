/**
 * The day, the week, the goals and the assistant's own situation in one call each. Read-only, and
 * each part of an answer is given only for a section the client has; the others are named under
 * `withheld` so the model says "not shared" instead of inventing.
 */
import { computeEngagement } from "../../domain/assistant/engagement";
import { loadEngagementFacts } from "../assistant/engagement-facts";
import { decidedSince, refusalCounts } from "../../domain/assistant/refusals";
import { isFinanceRequest } from "../../domain/assistant/finance-requests";
import { prioritiesFor } from "../../domain/priorities";
import { ACTION_RULES } from "../../domain/assistant/policy";
import {
  MAX_APPLIED_PER_RUN,
  MAX_OPEN_QUESTIONS_PER_RUN,
  MAX_PROPOSED_PER_RUN,
  PROPOSAL_DAYS,
} from "../../domain/assistant/limits";
import type { AssistantSection } from "../../domain/assistant/rights";
import type {
  AssistantAction,
  AssistantActionType,
  AssistantRequest,
} from "../../domain/assistant/types";
import type { Project, Task } from "../../domain/types";
import {
  applyWeeklyScoreExternalAxes,
  createEmptyWeeklyReview,
  listWeekDates,
} from "../../domain/weekly-review";
import { isObjectiveActiveForWeek } from "../../domain/weekly-objectives";
import {
  addDays,
  atLocalNoon,
  getTodayDate,
  getWeekStartSunday,
  isValidLocalDate,
  toLocalTimeInputValue,
} from "../date";
import { buildGtdHealthReport } from "../gtd/health-report";
import { nowIso } from "../gtd/shared";
import { decodeProposal } from "../ai/proposals/payloads";
import { RescueTimeGoalsService } from "../rescuetime/rescuetime-goals-service";
import type { AppRepository } from "../storage/repository";
import {
  type Args,
  type BridgeAccess,
  type BridgeTool,
  optionalString,
  textResult,
} from "./common";
import { capAnswer } from "./snapshots/cap";
import { buildDayMetrics, buildDayNotes, buildDayPrinciples, buildDayTasks } from "./snapshots/day";
import { buildReviewSections, buildWeekDays, buildWeekScores } from "./snapshots/week";
import { type BridgeVisibility, loadVisibility } from "./visibility";

/** Far enough back to learn from, without being a history. */
const REFUSAL_COUNT_DAYS = 30;
const DAY_SECTIONS = ["metrics", "principles", "recent_notes", "journal", "tasks"] as const;
const WEEK_SECTIONS = ["metrics", "reviews", "tasks"] as const;
/** Not `names` alone: an email triage client only captures. */
const ANY_SECTION: readonly AssistantSection[] = [
  "tasks",
  "metrics",
  "principles",
  "recent_notes",
  "journal",
  "reviews",
  "goals",
  "memories",
];

export const SNAPSHOT_TOOLS: BridgeTool[] = [
  {
    name: "get_day",
    requires: { anySection: DAY_SECTIONS },
    description:
      "One day of TrackDidia: status, each metric with its value and source, unanswered " +
      "principles, notes, tasks due, late and done, priorities and suggestions waiting for the " +
      "user. A missing value is null, never zero; scores are percentages. Read-only.",
    inputSchema: {
      type: "object",
      properties: { date: { type: "string", description: "YYYY-MM-DD, defaults to today." } },
      additionalProperties: false,
    },
  },
  {
    name: "get_week",
    requires: { anySection: WEEK_SECTIONS },
    description:
      "One week (Sunday to Saturday): scores with what they rest on, the seven days, weekly " +
      "objectives, review sections, projects without a next action and stale tasks. Scores are " +
      "percentages. Read-only.",
    inputSchema: {
      type: "object",
      properties: {
        weekStart: { type: "string", description: "Any date of the week, defaults to today." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_goals",
    requires: { section: "goals" },
    description:
      "The annual goals of a year with their progress, pace and the months without an " +
      "evaluation. Read-only.",
    inputSchema: {
      type: "object",
      properties: { year: { type: "integer", minimum: 2000, maximum: 2100 } },
      additionalProperties: false,
    },
  },
  {
    name: "get_assistant_context",
    requires: { anySection: ANY_SECTION },
    description:
      "Where the assistant stands: local date and time, device profile, what this client may do " +
      "by itself, run limits, how many of its suggestions were refused and why, the loop schedule and what the " +
      "coach remembers. Call it first. Read-only.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
];

const readDate = (args: Args, key: string): string => {
  const today = getTodayDate();
  const date = optionalString(args, key, 10) ?? today;
  if (!isValidLocalDate(date)) throw new Error(`${key} must be a valid YYYY-MM-DD date`);
  return date;
};

const has = (access: BridgeAccess, section: AssistantSection) => access.sections.includes(section);

const answer = (data: object, withheld: AssistantSection[]) =>
  textResult(capAnswer(withheld.length > 0 ? { ...data, withheld } : data));

const taskView =
  (access: BridgeAccess, projects: Map<string, string>, contexts: Map<string, string>) =>
  (task: Task) => ({
    id: task.id,
    title: task.title,
    bucket: task.bucket,
    status: task.status,
    deadline: task.deadline,
    scheduledFor: task.scheduledFor,
    ...(task.estimateMinutes ? { estimateMinutes: task.estimateMinutes } : {}),
    ...(task.waitingOn ? { waitingOn: task.waitingOn } : {}),
    ...(task.followUpOn ? { followUpOn: task.followUpOn } : {}),
    updatedAt: task.updatedAt,
    ...(has(access, "names")
      ? {
          project: task.projectId ? (projects.get(task.projectId) ?? null) : null,
          contexts: task.contextIds.map((id) => contexts.get(id) ?? id),
        }
      : {}),
  });

const loadVisibleTasks = async (repository: AppRepository, access: BridgeAccess) => {
  const [{ visibility, projects }, tasks] = await Promise.all([
    loadVisibility(repository),
    repository.listTasks({ includeCompleted: true }),
  ]);
  return {
    visibility,
    projects,
    tasks: tasks.filter((task) => !visibility.isHiddenTask(task)),
    filter: visibility.filterInfo(tasks, has(access, "names")),
  };
};

const names = (visibility: BridgeVisibility) => ({
  projects: new Map(visibility.visibleProjects.map((p: Project) => [p.id, p.title])),
  contexts: new Map(visibility.visibleContexts.map((c) => [c.id, c.name])),
});

/** A suggestion that touches a hidden task, project or context is not shown at all. */
const visibleRequest = (visibility: BridgeVisibility, visibleTaskIds: ReadonlySet<string>) => {
  const projectIds = new Set(visibility.visibleProjects.map((project) => project.id));
  const contextIds = new Set(visibility.visibleContexts.map((context) => context.id));
  const visible = (fields: { projectId?: string | null; contextIds?: string[] }) =>
    (!fields.projectId || projectIds.has(fields.projectId)) &&
    (fields.contextIds ?? []).every((id) => contextIds.has(id));
  return (request: AssistantRequest): boolean => {
    switch (request.type) {
      case "add_task":
        return visible(request.task);
      case "create_project":
        return visible(request.project);
      case "update_task":
        return visibleTaskIds.has(request.taskId) && visible(request.changes);
      case "draft_follow_up":
      case "complete_task":
      case "cancel_task":
        return visibleTaskIds.has(request.taskId);
      case "set_priorities":
      case "set_day_plan":
        return request.taskIds.every((id) => visibleTaskIds.has(id));
      case "ask_question":
        return request.about.kind !== "task" || visibleTaskIds.has(request.about.taskId);
      default:
        return true;
    }
  };
};

/**
 * Waiting suggestions. A reason is free text its author may have filled from sections another client
 * does not have, so only the client that wrote it gets it back.
 */
const openProposals = async (
  repository: AppRepository,
  access: BridgeAccess,
  isVisible: (request: AssistantRequest) => boolean,
) =>
  (await repository.listAssistantActions({ status: ["proposed"] }))
    .filter((action) => isVisible(action.request))
    .filter((action) => !isFinanceRequest(action.request) || has(access, "finance_transactions"))
    .map((action: AssistantAction) => ({
      id: action.id,
      actionType: action.actionType,
      taskId: "taskId" in action.request ? action.request.taskId : null,
      ...(action.clientId === access.clientId ? { reason: action.reason } : {}),
      createdAt: action.createdAt,
    }));

const SUBJECT_SECTIONS = {
  metric: "metrics",
  principle: "principles",
  task: "tasks",
} as const;

/** Your own questions about one day, with the answers this client may read. */
const ownQuestions = async (
  repository: AppRepository,
  access: BridgeAccess,
  date: string,
  isVisible: (request: AssistantRequest) => boolean,
) =>
  (await repository.listAssistantActions({ clientId: access.clientId }))
    .flatMap(({ id, status, request }) =>
      request.type === "ask_question" && request.date === date && isVisible(request)
        ? [{ id, status, request }]
        : [],
    )
    .filter(({ request }) => has(access, SUBJECT_SECTIONS[request.about.kind]))
    .map(({ id, status, request }) => ({
      id,
      about: request.about,
      question: request.question,
      status,
      ...(request.answer === undefined ? {} : { answer: request.answer }),
    }));

const getDay = async (repository: AppRepository, args: Args, access: BridgeAccess) => {
  const date = readDate(args, "date");
  const today = getTodayDate();
  // Today's and yesterday's notes are one section, anything older is the journal.
  const notesSection: AssistantSection = date >= addDays(today, -1) ? "recent_notes" : "journal";
  const wantsEntry =
    has(access, "metrics") || has(access, "principles") || has(access, notesSection);
  const [entry] = wantsEntry ? await repository.listDailyEntryViews([date]) : [];
  const data: Record<string, unknown> = { date };

  if (entry) {
    // A day without a stored row has no version: the empty entry's timestamp is made up.
    const stored = (await repository.listDailyEntriesInRange(date, date)).length > 0;
    data.status = entry.status;
    if (has(access, "metrics")) Object.assign(data, buildDayMetrics(entry, today));
    if (has(access, "principles")) data.principles = buildDayPrinciples(entry);
    if (has(access, notesSection)) data.notes = buildDayNotes(entry);
    data.updatedAt = stored ? entry.updatedAt : null;
  }

  // Without the tasks section, a question about a task is not one this client may read.
  let isVisible = (request: AssistantRequest) =>
    request.type !== "ask_question" || request.about.kind !== "task";
  if (has(access, "tasks")) {
    const { visibility, tasks, filter } = await loadVisibleTasks(repository, access);
    const { projects, contexts } = names(visibility);
    const view = taskView(access, projects, contexts);
    const day = buildDayTasks(tasks, date);
    const settings = await repository.getSettings();
    const byId = new Map(tasks.map((task) => [task.id, task]));
    data.filter = filter;
    data.tasks = {
      due: day.due.map(view),
      late: day.late.map(view),
      done: day.done.map(view),
    };
    data.priorities = prioritiesFor(settings, date).flatMap((id) => {
      const task = byId.get(id);
      return task ? [view(task)] : [];
    });
    isVisible = visibleRequest(visibility, new Set(byId.keys()));
    data.openProposals = await openProposals(repository, access, isVisible);
  }

  // A question needs only the section of its subject, so this is not part of the task block.
  if (access.clientId && Object.values(SUBJECT_SECTIONS).some((section) => has(access, section))) {
    data.questions = await ownQuestions(repository, access, date, isVisible);
  }

  const needed: AssistantSection[] = ["metrics", "principles", notesSection, "tasks"];
  return answer(
    data,
    needed.filter((section) => !has(access, section)),
  );
};

/** Pending coach drafts of one week's review, by section. */
const draftSections = async (repository: AppRepository, weekStart: string) => {
  const since = `${addDays(weekStart, -1)}T00:00:00.000Z`;
  const [proposals, messages] = await Promise.all([
    repository.listAiProposalsSince(since),
    repository.listAiMessagesSince(since),
  ]);
  const ofWeek = new Set(
    messages
      .filter(
        (message) =>
          message.surface === "weekly_synthesis" && message.scopeKey.startsWith(weekStart),
      )
      .map((message) => message.id),
  );
  const sections = new Set<string>();
  for (const proposal of proposals) {
    if (proposal.status !== "pending" || !ofWeek.has(proposal.messageId)) continue;
    const decoded = decodeProposal(proposal);
    if (decoded.type === "review_section_draft") sections.add(decoded.payload.sectionKey);
  }
  return sections;
};

const getWeek = async (repository: AppRepository, args: Args, access: BridgeAccess) => {
  const weekStart = getWeekStartSunday(readDate(args, "weekStart"));
  const data: Record<string, unknown> = {
    weekStart,
    weekEnd: addDays(weekStart, 6),
  };

  if (has(access, "metrics")) {
    const [summary, entries, external] = await Promise.all([
      repository.computeWeeklyReviewSummary(weekStart),
      repository.listDailyEntryViews(listWeekDates(weekStart)),
      new RescueTimeGoalsService(repository).readCachedScores(weekStart),
    ]);
    const principles = has(access, "principles");
    data.scores = buildWeekScores(
      applyWeeklyScoreExternalAxes(summary, {
        rescueTimeGoalsScore: external.goalsScore,
        productivityPulse: external.productivityPulse,
      }),
      entries,
      principles,
    );
    data.days = buildWeekDays(entries, getTodayDate(), principles);
  }

  if (has(access, "reviews")) {
    const [review, objectives, results, drafts] = await Promise.all([
      repository.getWeeklyReview(weekStart),
      repository.listWeeklyObjectives(),
      repository.getWeeklyObjectiveResults(weekStart),
      draftSections(repository, weekStart),
    ]);
    const achieved = new Map(results.map((result) => [result.objectiveId, result.achieved]));
    data.objectives = objectives
      .filter((objective) => isObjectiveActiveForWeek(objective, weekStart))
      .map((objective) => ({
        id: objective.id,
        title: objective.title,
        kind: objective.kind,
        targetHours: objective.targetHours,
        achieved: objective.kind === "manual" ? (achieved.get(objective.id) ?? null) : null,
        ...(objective.kind === "time"
          ? { achievedReason: "time objectives are measured on the weekly review screen" }
          : {}),
        updatedAt: objective.updatedAt,
      }));
    // A draft can wait for a week nobody has written in yet.
    data.review = {
      status: review?.status ?? null,
      updatedAt: review?.updatedAt ?? null,
      sections: buildReviewSections(review ?? createEmptyWeeklyReview(weekStart), drafts),
    };
  }

  if (has(access, "tasks")) {
    const { visibility, tasks, filter } = await loadVisibleTasks(repository, access);
    const events = await repository.listTaskEvents();
    const report = buildGtdHealthReport({
      tasks,
      projects: visibility.visibleProjects,
      contexts: visibility.visibleContexts,
      events,
      now: nowIso(),
    });
    const items = (kind: string) =>
      (report.findings.find((finding) => finding.kind === kind)?.items ?? []).map((item) =>
        item.type === "day"
          ? item
          : {
              id: item.id,
              ...(item.type === "task" || has(access, "names") ? { title: item.title } : {}),
              ...(item.type === "task" ? { ageDays: item.ageDays } : {}),
            },
      );
    data.filter = filter;
    // As of now, whatever the week asked.
    data.current = {
      projectsWithoutNextAction: items("projects_without_next_action"),
      staleNextActions: items("stale_next_actions"),
    };
  }

  const needed: AssistantSection[] = [...WEEK_SECTIONS];
  // Only the scores rest on principles, and they come with `metrics`.
  if (has(access, "metrics")) needed.push("principles");
  return answer(
    data,
    needed.filter((section) => !has(access, section)),
  );
};

const getGoals = async (repository: AppRepository, args: Args) => {
  const today = getTodayDate();
  const year = args.year ?? Number(today.slice(0, 4));
  if (typeof year !== "number" || !Number.isInteger(year) || year < 2000 || year > 2100) {
    throw new Error("year must be an integer from 2000 to 2100");
  }
  // A past year is measured at its end, the current one today.
  const asOf = `${year}-12-31` < today ? `${year}-12-31` : today;
  const snapshots = await repository.computeAnnualGoalSnapshots(year, asOf);
  const endedMonths = Array.from(
    { length: 12 },
    (_, index) => `${year}-${String(index + 1).padStart(2, "0")}`,
  ).filter((month) => month < asOf.slice(0, 7));

  return answer(
    {
      year,
      asOf,
      goals: snapshots.map((snapshot) => ({
        id: snapshot.goal.id,
        title: snapshot.goal.title,
        dimension: snapshot.goal.dimension,
        status: snapshot.goal.status,
        unit: snapshot.goal.unit,
        targetValue: snapshot.goal.targetValue,
        deadline: snapshot.goal.deadline,
        currentValue: snapshot.currentValue,
        progressRatio: snapshot.progressRatio,
        onPace: snapshot.measurement.onPace,
        expectedProgressRatio: snapshot.measurement.expectedProgressRatio,
        monthsWithoutEvaluation: endedMonths.filter((month) => {
          const evaluation = snapshot.goal.evaluations[month];
          return !evaluation || (evaluation.score === null && !evaluation.notes.trim());
        }),
        updatedAt: snapshot.goal.updatedAt,
      })),
    },
    [],
  );
};

const getAssistantContext = async (repository: AppRepository, access: BridgeAccess) => {
  const settings = await repository.getSettings();
  const autonomy = Object.fromEntries(
    (Object.keys(ACTION_RULES) as AssistantActionType[])
      .map((action) => [action, access.decide(action)] as const)
      .filter(([, decision]) => decision.kind !== "denied")
      .map(([action, decision]) => [
        action,
        decision.kind === "apply"
          ? decision.report
            ? "report"
            : "apply"
          : decision.kind === "suppressed"
            ? "paused"
            : decision.kind,
      ]),
  );
  const { visibility, tasks } = await loadVisibleTasks(repository, access);
  const isVisible = visibleRequest(visibility, new Set(tasks.map((task) => task.id)));
  const refusals = access.clientId
    ? (
        await repository.listAssistantActions({
          clientId: access.clientId,
          status: ["dismissed"],
          createdAfter: atLocalNoon(
            addDays(getTodayDate(), -(REFUSAL_COUNT_DAYS + PROPOSAL_DAYS)),
          ).toISOString(),
        })
      ).filter((action) => isVisible(action.request))
    : [];
  const data: Record<string, unknown> = {
    date: getTodayDate(),
    time: toLocalTimeInputValue(nowIso()),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    profile: settings.syncProfile,
    paused: settings.assistantPaused,
    autonomy,
    limitsPerRun: {
      applied: MAX_APPLIED_PER_RUN,
      proposed: MAX_PROPOSED_PER_RUN,
      openQuestions: MAX_OPEN_QUESTIONS_PER_RUN,
    },
    refusalCounts: refusalCounts(
      decidedSince(refusals, addDays(getTodayDate(), -REFUSAL_COUNT_DAYS)),
    ),
    ...(settings.assistantLoopsEnabled &&
    settings.syncProfile === "personal" &&
    has(access, "tasks")
      ? {
          engagement: computeEngagement(await loadEngagementFacts(repository, getTodayDate()), {
            repriseDoneOn: settings.repriseDoneOn,
          }).state,
        }
      : {}),
    loops: {
      enabled: settings.assistantLoopsEnabled,
      eveningTime: settings.assistantEveningTime,
      weeklyTime: settings.assistantWeeklyTime,
    },
  };
  if (has(access, "memories")) {
    data.memories = (
      await repository.listAiMemories({ status: "active", activeOnDate: getTodayDate() })
    ).map((memory) => ({
      kind: memory.kind,
      statement: memory.statement,
      expiresAt: memory.expiresAt,
    }));
  }
  return answer(data, has(access, "memories") ? [] : ["memories"]);
};

/** `null` when the name is not one of these tools. */
export const callSnapshotTool = (
  repository: AppRepository,
  name: string,
  args: Args,
  access: BridgeAccess,
) => {
  switch (name) {
    case "get_day":
      return getDay(repository, args, access);
    case "get_week":
      return getWeek(repository, args, access);
    case "get_goals":
      return getGoals(repository, args);
    case "get_assistant_context":
      return getAssistantContext(repository, access);
    default:
      return null;
  }
};
