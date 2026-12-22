/**
 * Preparing the day and the week: priorities, values you gave, drafts, review items and questions.
 * Every write goes through the journal, which decides what applies and what waits for you.
 */
import { BUSY_DAYS } from "../../domain/busy";
import { ensureFreshBusyTimes } from "../busy/connection";
import { settleWithin } from "../health-sync/before-evening";
import {
  MAX_DRAFT_LENGTH,
  MAX_PLAN_TASKS,
  MAX_PRIORITIES,
  MAX_QUESTION_LENGTH,
  MAX_STATEMENT_LENGTH,
  MEMORY_KINDS,
} from "../../domain/assistant/day-requests";
import { MAX_CHANGES_PER_CALL, MAX_OPEN_QUESTIONS_PER_RUN } from "../../domain/assistant/limits";
import type { AssistantSection } from "../../domain/assistant/rights";
import type {
  AssistantNoteTarget,
  AssistantQuestionSubject,
  AssistantRequest,
} from "../../domain/assistant/types";
import { metricDefinitions, principleDefinitions } from "../../domain/definitions";
import { prioritiesFor } from "../../domain/priorities";
import type { MemoryKind, MetricKey, PrincipleKey } from "../../domain/types";
import { addDays, getTodayDate, getWeekStartSunday, isValidLocalDate } from "../date";
import { loadDayPlan } from "../day-plan";
import type { AppRepository } from "../storage/repository";
import {
  type Args,
  type BridgeAccess,
  type BridgeTool,
  optionalString,
  textResult,
} from "./common";
import { boundedKey, refusalText, runWriter } from "./runs";
import { loadVisibility } from "./visibility";

const string = { type: "string" };
const date = { type: "string", description: "YYYY-MM-DD, today by default." };
const reason = { type: "string", description: "One line, shown to the user." };
const runId = { type: "string", description: "Your run, from start_run." };

const items = (properties: Record<string, unknown>, required: string[], max: number) => ({
  type: "array",
  minItems: 1,
  maxItems: max,
  items: { type: "object", properties, required, additionalProperties: false },
});

const inputSchema = (properties: Record<string, unknown>, required: string[]) => ({
  type: "object",
  properties: { runId, ...properties },
  required,
  additionalProperties: false,
});

export const DAY_TOOLS: BridgeTool[] = [
  {
    name: "set_day_priorities",
    requires: { scope: "day", section: "tasks" },
    description:
      `Set up to ${MAX_PRIORITIES} active tasks as the priorities of today or a day to come. ` +
      "Applied only when the user picked none; otherwise proposed. Ask before calling.",
    inputSchema: inputSchema(
      {
        date,
        taskIds: { type: "array", minItems: 1, maxItems: MAX_PRIORITIES, items: string },
        reason,
      },
      ["taskIds", "reason"],
    ),
  },
  {
    name: "propose_day_plan",
    requires: { scope: "day", section: "tasks" },
    description:
      "Propose the order of the tasks of today or a day to come. The app places them into the " +
      "free time of the user's work hours, keeps a quarter free and refuses a plan that does not " +
      "fit. Nothing is put in a calendar. Ask before calling.",
    inputSchema: inputSchema(
      {
        date,
        taskIds: { type: "array", minItems: 1, maxItems: MAX_PLAN_TASKS, items: string },
        reason,
      },
      ["taskIds", "reason"],
    ),
  },
  {
    name: "record_metrics",
    requires: { scope: "day", section: "metrics", chatting: true },
    description:
      "Record values the user just gave you for a past day or today. Never estimate one, and " +
      "never send a value the app already calculates.",
    inputSchema: inputSchema(
      {
        date,
        values: items(
          {
            metric: {
              type: "string",
              // Read when listed, so metrics added after launch are accepted.
              get enum() {
                return metricDefinitions.map((item) => item.key);
              },
            },
            value: { type: "number" },
          },
          ["metric", "value"],
          metricDefinitions.length,
        ),
        reason,
      },
      ["values"],
    ),
  },
  {
    name: "propose_notes",
    requires: { scope: "day" },
    description:
      "Draft a morning intention, tomorrow's focus or a weekly or monthly review section. " +
      "Always a proposal the user accepts, edits or refuses. The night reflection is theirs.",
    inputSchema: inputSchema(
      {
        notes: items(
          {
            review: { type: "string", enum: ["daily", "weekly", "monthly"] },
            date: { type: "string", description: "daily: the day, today by default." },
            weekStart: { type: "string", description: "weekly: any day of the week." },
            month: { type: "string", description: "monthly: YYYY-MM." },
            field: {
              type: "string",
              description: "daily: morningIntention or tomorrowFocus. Otherwise the section key.",
            },
            text: { type: "string", maxLength: MAX_DRAFT_LENGTH },
            reason,
          },
          ["review", "field", "text"],
          MAX_CHANGES_PER_CALL,
        ),
      },
      ["notes"],
    ),
  },
  {
    name: "propose_review_items",
    requires: { scope: "day" },
    description:
      "Propose weekly objectives, annual goal evaluations or memories. Always proposals. An " +
      "evaluation needs a goalId from get_goals; never score a goal the user did not judge.",
    inputSchema: inputSchema(
      {
        items: items(
          {
            type: { type: "string", enum: ["weekly_objective", "goal_evaluation", "memory"] },
            weekStart: {
              type: "string",
              description: "weekly_objective: any day of the week it is for.",
            },
            title: string,
            goalId: string,
            month: { type: "string", description: "goal_evaluation: YYYY-MM." },
            score: {
              type: "number",
              description: "0 to 100. Fields you leave out keep what the user wrote.",
            },
            notes: string,
            blockers: string,
            kind: { type: "string", enum: MEMORY_KINDS },
            statement: { type: "string", maxLength: MAX_STATEMENT_LENGTH },
            reason,
          },
          ["type"],
          MAX_CHANGES_PER_CALL,
        ),
      },
      ["items"],
    ),
  },
  {
    name: "ask_user",
    requires: { scope: "day" },
    description:
      `Leave up to ${MAX_OPEN_QUESTIONS_PER_RUN} questions for the user to answer in the app, ` +
      "each about one missing metric, one unanswered principle or one task. The app saves the " +
      "answer as the user's own entry; read it later with get_day.",
    inputSchema: inputSchema(
      {
        questions: items(
          {
            date,
            metric: string,
            principle: string,
            taskId: string,
            question: { type: "string", maxLength: MAX_QUESTION_LENGTH },
          },
          ["question"],
          MAX_OPEN_QUESTIONS_PER_RUN,
        ),
      },
      ["questions"],
    ),
  },
];

const requiredString = (args: Args, key: string, max = 200): string => {
  const value = optionalString(args, key, max)?.trim();
  if (!value) throw new Error(`${key} is required`);
  return value;
};

const readDate = (args: Args, key = "date"): string => {
  const value = optionalString(args, key, 10) ?? getTodayDate();
  if (!isValidLocalDate(value)) throw new Error(`${key} must be a valid YYYY-MM-DD date`);
  return value;
};

const readList = (args: Args, key: string, max: number): Args[] => {
  const value = args[key];
  if (!Array.isArray(value) || value.length === 0 || value.length > max) {
    throw new Error(`${key} must hold 1 to ${max} items`);
  }
  return value.map((item) =>
    typeof item === "object" && item !== null && !Array.isArray(item) ? (item as Args) : {},
  );
};

interface Item {
  /** What the outcome is about, echoed back. */
  label: Record<string, unknown>;
  build(): { key: string; request: AssistantRequest; reason: string };
  /** Whether the data still holds what an earlier identical change wrote. */
  holds?: () => boolean;
}

/** Each item succeeds or fails alone, and its outcome says whether it was applied or waits. */
const submitItems = async (
  repository: AppRepository,
  access: BridgeAccess,
  args: Args,
  list: Item[],
) => {
  const writer = await runWriter(repository, access, optionalString(args, "runId", 200));
  const outcomes: Record<string, unknown>[] = [];
  let mutated = false;
  for (const [index, item] of list.entries()) {
    try {
      const { key, request, reason } = item.build();
      const submit = (idempotencyKey: string) =>
        writer.submit({ idempotencyKey: boundedKey(idempotencyKey), reason, request });
      let attempt = key;
      let outcome = await submit(attempt);
      // Asked again in a conversation after an undo, or once the value was cleared: a new change.
      // A scheduled client never redoes what was taken back.
      for (let again = 0; again < 3 && !access.requiresRun; again += 1) {
        if (outcome.status !== "duplicate") break;
        const { status } = outcome.original;
        const gone = status === "applied" && item.holds !== undefined && !item.holds();
        if (status !== "undone" && !gone) break;
        attempt = `${attempt}:${outcome.actionId}`;
        outcome = await submit(attempt);
      }
      const result: Record<string, unknown> = { index, ...item.label, status: outcome.status };
      if (outcome.status === "applied" || outcome.status === "proposed") {
        mutated = true;
        result.actionId = outcome.actionId;
        if (outcome.status === "proposed") result.expiresAt = outcome.expiresAt;
      } else if (outcome.status === "duplicate") {
        result.actionId = outcome.actionId;
        result.original = outcome.original.status;
      }
      const why = refusalText(outcome);
      if (why) result.reason = why;
      outcomes.push(result);
    } catch (error) {
      outcomes.push({
        index,
        ...item.label,
        status: "invalid",
        reason: error instanceof Error ? error.message : "Unexpected error",
      });
    }
  }
  await writer.close();
  return { mutated, result: textResult({ outcomes }) };
};

const requireSection = (access: BridgeAccess, section: AssistantSection) => {
  if (!access.sections.includes(section)) {
    throw new Error(`This client may not read ${section}.`);
  }
};

/** Ids of tasks hidden from clients: named one, a client gets the answer of an unknown task. */
const hiddenTaskIds = async (repository: AppRepository): Promise<Set<string>> => {
  const [{ visibility }, tasks] = await Promise.all([
    loadVisibility(repository),
    repository.listTasks({ includeCompleted: true }),
  ]);
  return new Set(tasks.filter((task) => visibility.isHiddenTask(task)).map((task) => task.id));
};
/** How long a plan waits for busy times before it is checked against those already read. */
const BUSY_WAIT_MS = 5_000;

/** Stands for a hidden task: unknown to the journal, and one per place so none look alike. */
const noTask = (index: number) => `gtd-task:none-${index}`;

const setPriorities = async (repository: AppRepository, args: Args, access: BridgeAccess) => {
  const day = readDate(args);
  const given = args.taskIds;
  if (
    !Array.isArray(given) ||
    given.length < 1 ||
    given.length > MAX_PRIORITIES ||
    given.some((id) => typeof id !== "string")
  ) {
    throw new Error(`taskIds must hold 1 to ${MAX_PRIORITIES} task ids`);
  }
  const why = requiredString(args, "reason", 2_000);
  const hidden = await hiddenTaskIds(repository);
  const taskIds = (given as string[]).map((id, index) => (hidden.has(id) ? noTask(index) : id));
  // The key holds what is replaced too: asking for an earlier choice again is a new change.
  const settings = await repository.getSettings();
  const held = prioritiesFor(settings, day).join(",");
  const replaced = `${settings.todayPriorities.date}:${held}`;
  return submitItems(repository, access, args, [
    {
      label: { date: day },
      holds: () => held === taskIds.join(","),
      build: () => ({
        key: `priorities:${day}:${taskIds.join(",")}:${replaced}`,
        request: { type: "set_priorities", date: day, taskIds },
        reason: why,
      }),
    },
  ]);
};

const proposeDayPlan = async (repository: AppRepository, args: Args, access: BridgeAccess) => {
  const day = readDate(args);
  if (day < getTodayDate()) throw new Error("a plan is for today or later");
  const given = args.taskIds;
  if (
    !Array.isArray(given) ||
    given.length < 1 ||
    given.length > MAX_PLAN_TASKS ||
    given.some((id) => typeof id !== "string")
  ) {
    throw new Error(`taskIds must hold 1 to ${MAX_PLAN_TASKS} task ids`);
  }
  const why = requiredString(args, "reason", MAX_STATEMENT_LENGTH);
  const hidden = await hiddenTaskIds(repository);
  const taskIds = (given as string[]).map((id, index) => (hidden.has(id) ? noTask(index) : id));
  // Busy times are read again first; a slow calendar does not hold the answer for long.
  await settleWithin(ensureFreshBusyTimes(repository), BUSY_WAIT_MS);
  const settings = await repository.getSettings();
  const refused = (reason: string, leftOver: string[] = []) => ({
    mutated: false,
    // Which tasks do not fit, never when you are taken: no section gives your calendar.
    result: textResult({ status: "refused", reason, leftOver }),
  });
  if (settings.busyTimes.state === "connected" && day >= addDays(getTodayDate(), BUSY_DAYS)) {
    return refused("busy times are not known that far ahead");
  }
  // Checked before it is written, with your priorities: a plan that cannot be held is refused.
  const priorities = prioritiesFor(settings, day).filter((id) => !taskIds.includes(id));
  const { plan } = await loadDayPlan(repository, day, new Date(), [...taskIds, ...priorities]);
  if (!plan.workday) return refused("not a work day");
  if (plan.over) return refused("the work hours of that day are over");
  if (plan.leftOver.length > 0) {
    return refused(
      "these tasks do not fit, the user's priorities included",
      plan.leftOver.map((item) => item.taskId).filter((id) => !hidden.has(id)),
    );
  }
  const held =
    [settings.dayPlanProposal, settings.upcomingDayPlan].find((plan) => plan.date === day) ?? null;
  const replaced = `${day}:${held?.taskIds.join(",") ?? ""}`;
  const outcome = await submitItems(repository, access, args, [
    {
      label: { date: day },
      holds: () => replaced === `${day}:${taskIds.join(",")}`,
      build: () => ({
        key: `day-plan:${day}:${taskIds.join(",")}:${replaced}`,
        request: { type: "set_day_plan", date: day, taskIds, note: why },
        reason: why,
      }),
    },
  ]);
  return outcome;
};

const recordMetrics = async (repository: AppRepository, args: Args, access: BridgeAccess) => {
  const day = readDate(args);
  const why = optionalString(args, "reason", 2_000) ?? "";
  const values = readList(args, "values", metricDefinitions.length);
  const [entry] = await repository.listDailyEntryViews([day]);
  return submitItems(
    repository,
    access,
    args,
    values.map((item) => ({
      label: { metric: item.metric },
      holds: () => entry.metrics[item.metric as MetricKey] === item.value,
      build: () => {
        const metric = requiredString(item, "metric", 40) as MetricKey;
        const value = item.value;
        if (typeof value !== "number") throw new Error("value must be a number");
        return {
          key: `metric:${day}:${metric}:${value}:${entry.metrics[metric] ?? "empty"}`,
          request: { type: "record_metric", date: day, metric, value },
          reason: why,
        };
      },
    })),
  );
};

const noteTarget = (item: Args): AssistantNoteTarget => {
  const review = requiredString(item, "review", 10);
  const field = requiredString(item, "field", 40);
  if (review === "daily") {
    return { review, date: readDate(item), field } as AssistantNoteTarget;
  }
  if (review === "weekly") {
    const weekStart = getWeekStartSunday(readDate(item, "weekStart"));
    return { review, weekStart, section: field } as AssistantNoteTarget;
  }
  if (review === "monthly") {
    const monthKey = requiredString(item, "month", 7);
    return { review, monthKey, section: field } as AssistantNoteTarget;
  }
  throw new Error("review must be daily, weekly or monthly");
};

/**
 * Why a scheduled run leaves a review section alone, or null: its review is closed or it already
 * holds words. A target that cannot be read is judged when it is built.
 */
const leftAlone = async (repository: AppRepository, item: Args): Promise<string | null> => {
  let target: AssistantNoteTarget;
  try {
    target = noteTarget(item);
  } catch {
    return null;
  }
  if (target.review === "daily") return null;
  const review =
    target.review === "weekly"
      ? await repository.getWeeklyReview(target.weekStart)
      : await repository.getMonthlyReview(target.monthKey);
  if (review?.status === "closed") return "This review is closed.";
  const notes = review?.notes as Record<string, string> | undefined;
  return notes?.[target.section]?.trim() ? "The user already wrote this section." : null;
};

const proposeNotes = async (repository: AppRepository, args: Args, access: BridgeAccess) => {
  const notes = readList(args, "notes", MAX_CHANGES_PER_CALL);
  // A scheduled run prepares what is empty: what you wrote is not offered for replacement.
  const skipped = await Promise.all(
    notes.map((item) => (access.requiresRun ? leftAlone(repository, item) : null)),
  );
  return submitItems(
    repository,
    access,
    args,
    notes.map((item, index) => ({
      label: { review: item.review, field: item.field },
      build: () => {
        const why = skipped[index];
        if (why) throw new Error(why);
        const target = noteTarget(item);
        const text = requiredString(item, "text", MAX_DRAFT_LENGTH);
        return {
          key: `note:${JSON.stringify(target)}:${text}`,
          request: { type: "draft_note", target, text },
          reason: optionalString(item, "reason", 2_000) ?? "",
        };
      },
    })),
  );
};

const reviewItem = (
  item: Args,
  access: BridgeAccess,
): { key: string; request: AssistantRequest } => {
  const type = requiredString(item, "type", 20);
  if (type === "weekly_objective") {
    const weekStart = getWeekStartSunday(readDate(item, "weekStart"));
    const title = requiredString(item, "title", 300);
    return {
      key: `objective:${weekStart}:${title.toLowerCase()}`,
      request: { type: "add_weekly_objective", weekStart, title },
    };
  }
  if (type === "goal_evaluation") {
    requireSection(access, "goals");
    const goalId = requiredString(item, "goalId");
    const monthKey = requiredString(item, "month", 7);
    const score = item.score ?? undefined;
    if (score !== undefined && typeof score !== "number") {
      throw new Error("score must be a number");
    }
    const notes = optionalString(item, "notes", MAX_DRAFT_LENGTH)?.trim() || undefined;
    const blockers = optionalString(item, "blockers", MAX_DRAFT_LENGTH)?.trim() || undefined;
    return {
      key: `evaluation:${goalId}:${monthKey}:${score}:${notes}:${blockers}`,
      request: {
        type: "evaluate_goal",
        goalId,
        monthKey,
        ...(score === undefined ? {} : { score }),
        ...(notes === undefined ? {} : { notes }),
        ...(blockers === undefined ? {} : { blockers }),
      },
    };
  }
  if (type === "memory") {
    const kind = requiredString(item, "kind", 20) as MemoryKind;
    const statement = requiredString(item, "statement", MAX_STATEMENT_LENGTH);
    return {
      key: `memory:${statement.toLowerCase()}`,
      request: { type: "add_memory", kind, statement },
    };
  }
  throw new Error("type must be weekly_objective, goal_evaluation or memory");
};

/** Objectives a routine may leave waiting for one week, over all its tries. */
const MAX_WAITING_OBJECTIVES = 3;

const proposeReviewItems = async (repository: AppRepository, args: Args, access: BridgeAccess) => {
  const waiting = access.requiresRun
    ? await repository.listAssistantActions({ status: ["proposed"] })
    : [];
  const perWeek = new Map<string, number>();
  for (const { request } of waiting) {
    if (request.type !== "add_weekly_objective") continue;
    perWeek.set(request.weekStart, (perWeek.get(request.weekStart) ?? 0) + 1);
  }
  return submitItems(
    repository,
    access,
    args,
    readList(args, "items", MAX_CHANGES_PER_CALL).map((item) => ({
      label: { type: item.type },
      build: () => {
        const built = reviewItem(item, access);
        if (access.requiresRun && built.request.type === "add_weekly_objective") {
          const { weekStart } = built.request;
          const count = perWeek.get(weekStart) ?? 0;
          if (count >= MAX_WAITING_OBJECTIVES) {
            throw new Error("Three objectives already wait for that week.");
          }
          perWeek.set(weekStart, count + 1);
        }
        return { ...built, reason: optionalString(item, "reason", 2_000) ?? "" };
      },
    })),
  );
};

/** What a question is about. Asking needs the section that would show the answer. */
const subject = (
  item: Args,
  access: BridgeAccess,
  hidden: ReadonlySet<string>,
  index: number,
): AssistantQuestionSubject => {
  const given = ["metric", "principle", "taskId"].filter((key) => item[key] !== undefined);
  if (given.length !== 1) throw new Error("give exactly one of metric, principle or taskId");
  if (given[0] === "metric") {
    requireSection(access, "metrics");
    const key = requiredString(item, "metric", 40);
    if (!metricDefinitions.some((definition) => definition.key === key)) {
      throw new Error("unknown metric");
    }
    return { kind: "metric", key: key as MetricKey };
  }
  if (given[0] === "principle") {
    requireSection(access, "principles");
    const key = requiredString(item, "principle", 40);
    if (!principleDefinitions.some((definition) => definition.key === key)) {
      throw new Error("unknown principle");
    }
    return { kind: "principle", key: key as PrincipleKey };
  }
  requireSection(access, "tasks");
  const taskId = requiredString(item, "taskId");
  return { kind: "task", taskId: hidden.has(taskId) ? noTask(index) : taskId };
};

const askUser = async (repository: AppRepository, args: Args, access: BridgeAccess) => {
  const questions = readList(args, "questions", MAX_OPEN_QUESTIONS_PER_RUN);
  const hidden = await hiddenTaskIds(repository);
  return submitItems(
    repository,
    access,
    args,
    questions.map((item, index) => ({
      label: { question: typeof item.question === "string" ? item.question : "" },
      build: () => {
        const day = readDate(item);
        const about = subject(item, access, hidden, index);
        const question = requiredString(item, "question", MAX_QUESTION_LENGTH);
        const what = about.kind === "task" ? about.taskId : about.key;
        return {
          key: `question:${day}:${about.kind}:${what}:${question}`,
          request: { type: "ask_question", date: day, about, question },
          reason: "",
        };
      },
    })),
  );
};

/** `null` when the name is not one of these tools. */
export const callDayTool = (
  repository: AppRepository,
  name: string,
  args: Args,
  access: BridgeAccess,
): Promise<{ result: unknown; mutated: boolean }> | null => {
  switch (name) {
    case "set_day_priorities":
      return setPriorities(repository, args, access);
    case "propose_day_plan":
      return proposeDayPlan(repository, args, access);
    case "record_metrics":
      return recordMetrics(repository, args, access);
    case "propose_notes":
      return proposeNotes(repository, args, access);
    case "propose_review_items":
      return proposeReviewItems(repository, args, access);
    case "ask_user":
      return askUser(repository, args, access);
    default:
      return null;
  }
};
