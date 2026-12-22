/** Pure rules of the requests about your day, your reviews and what you are asked. */
import { isValidLocalDate } from "../../lib/date";
import { isMonthlySectionKey, isWeeklySectionKey } from "../../lib/ai/proposals/payloads";
import { getWeekStartSunday } from "../../lib/date";
import { gtdMetricKeys } from "../daily-entry";
import { metricDefinitions, principleDefinitions } from "../definitions";
import type { MemoryKind, MetricKey } from "../types";
import type {
  AssistantActionType,
  AssistantAnswer,
  AssistantDayRequest,
  AssistantEntityTable,
  AssistantNoteTarget,
  AssistantQuestionSubject,
  AssistantRequest,
} from "./types";

export const MAX_PRIORITIES = 3;
export const MAX_QUESTION_LENGTH = 300;
export const MAX_STATEMENT_LENGTH = 500;
export const MAX_ANSWER_LENGTH = 2_000;
export const MAX_DRAFT_LENGTH = 10_000;
const MAX_TITLE_LENGTH = 300;

export const MEMORY_KINDS: readonly MemoryKind[] = [
  "pattern",
  "preference",
  "context",
  "commitment",
  "principle",
];

/** How many tasks one proposed day may order. */
export const MAX_PLAN_TASKS = 12;

/** Counted by the app from your tasks and Pomodoros: never written by an assistant. */
export const CALCULATED_METRICS: readonly MetricKey[] = [...gtdMetricKeys, "pomodoris"];

const DAY_KEYS: Record<AssistantDayRequest["type"], readonly string[]> = {
  set_priorities: ["type", "date", "taskIds"],
  set_day_plan: ["type", "date", "taskIds", "note"],
  record_metric: ["type", "date", "metric", "value"],
  draft_note: ["type", "target", "text"],
  add_weekly_objective: ["type", "weekStart", "title"],
  evaluate_goal: ["type", "goalId", "monthKey", "score", "notes", "blockers"],
  add_memory: ["type", "kind", "statement"],
  // The answer is yours: a request never carries one.
  ask_question: ["type", "date", "about", "question"],
};

export const isDayRequest = (request: AssistantRequest): request is AssistantDayRequest =>
  typeof request?.type === "string" && Object.hasOwn(DAY_KEYS, request.type);

const isText = (value: unknown, max: number): boolean =>
  typeof value === "string" && value.trim().length > 0 && value.length <= max;

const isOptionalText = (value: unknown, max: number): boolean =>
  value === undefined || (typeof value === "string" && value.length <= max);

const isDate = (value: unknown): boolean => typeof value === "string" && isValidLocalDate(value);

const isSunday = (value: unknown): boolean =>
  isDate(value) && getWeekStartSunday(value as string) === value;

const isMonth = (value: unknown): boolean =>
  typeof value === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);

export const metricValueError = (key: MetricKey, value: unknown): string | null => {
  const definition = metricDefinitions.find((candidate) => candidate.key === key);
  if (!definition) return "unknown metric";
  if (typeof value !== "number" || !Number.isFinite(value)) return "the value must be a number";
  if (value < (definition.min ?? 0)) return "the value is too low";
  if (definition.max !== undefined && value > definition.max) return "the value is too high";
  return null;
};

const metricError = (key: unknown): string | null => {
  if (!metricDefinitions.some((definition) => definition.key === key)) return "unknown metric";
  return CALCULATED_METRICS.includes(key as MetricKey) ? "the app calculates this value" : null;
};

const targetError = (target: AssistantNoteTarget): string | null => {
  switch (target?.review) {
    case "daily":
      if (!isDate(target.date)) return "invalid date";
      // The night reflection is yours alone.
      return target.field === "morningIntention" || target.field === "tomorrowFocus"
        ? null
        : "this note cannot be proposed";
    case "weekly":
      if (!isSunday(target.weekStart)) return "a week starts on a Sunday";
      return isWeeklySectionKey(target.section) ? null : "unknown section";
    case "monthly":
      if (!isMonth(target.monthKey)) return "invalid month";
      return isMonthlySectionKey(target.section) ? null : "unknown section";
    default:
      return "unknown note";
  }
};

const subjectError = (about: AssistantQuestionSubject): string | null => {
  switch (about?.kind) {
    case "metric":
      return metricError(about.key);
    case "principle":
      return principleDefinitions.some((definition) => definition.key === about.key)
        ? null
        : "unknown principle";
    case "task":
      return typeof about.taskId === "string" && about.taskId ? null : "unknown task";
    default:
      return "a question is about a metric, a principle or a task";
  }
};

export const dayRequestError = (request: AssistantDayRequest): string | null => {
  if (!Object.keys(request).every((key) => DAY_KEYS[request.type].includes(key))) {
    return "unknown field";
  }
  switch (request.type) {
    case "set_priorities": {
      if (!isDate(request.date)) return "invalid date";
      const ids = request.taskIds;
      return Array.isArray(ids) &&
        ids.length >= 1 &&
        ids.length <= MAX_PRIORITIES &&
        ids.every((id) => typeof id === "string" && id) &&
        new Set(ids).size === ids.length
        ? null
        : `priorities are 1 to ${MAX_PRIORITIES} different tasks`;
    }
    case "set_day_plan": {
      if (!isDate(request.date)) return "invalid date";
      if (!isOptionalText(request.note, MAX_STATEMENT_LENGTH)) return "invalid note";
      const ids = request.taskIds;
      return Array.isArray(ids) &&
        ids.length >= 1 &&
        ids.length <= MAX_PLAN_TASKS &&
        ids.every((id) => typeof id === "string" && id) &&
        new Set(ids).size === ids.length
        ? null
        : `a plan holds 1 to ${MAX_PLAN_TASKS} different tasks`;
    }
    case "record_metric":
      if (!isDate(request.date)) return "invalid date";
      return metricError(request.metric) ?? metricValueError(request.metric, request.value);
    case "draft_note":
      return isText(request.text, MAX_DRAFT_LENGTH) ? targetError(request.target) : "invalid text";
    case "add_weekly_objective":
      if (!isSunday(request.weekStart)) return "a week starts on a Sunday";
      return isText(request.title, MAX_TITLE_LENGTH) ? null : "invalid title";
    case "evaluate_goal":
      if (request.score === undefined && !request.notes && !request.blockers) {
        return "give a score, notes or blockers";
      }
      if (typeof request.goalId !== "string" || !request.goalId) return "unknown goal";
      if (!isMonth(request.monthKey)) return "invalid month";
      if (
        request.score !== undefined &&
        !(Number.isFinite(request.score) && request.score >= 0 && request.score <= 100)
      ) {
        return "a score goes from 0 to 100";
      }
      return isOptionalText(request.notes, MAX_DRAFT_LENGTH) &&
        isOptionalText(request.blockers, MAX_DRAFT_LENGTH)
        ? null
        : "invalid text";
    case "add_memory":
      if (!MEMORY_KINDS.includes(request.kind)) return "unknown kind";
      return isText(request.statement, MAX_STATEMENT_LENGTH) ? null : "invalid statement";
    case "ask_question":
      if (!isDate(request.date)) return "invalid date";
      if (!isText(request.question, MAX_QUESTION_LENGTH)) return "invalid question";
      return subjectError(request.about);
  }
};

export const dayRequestAction = (request: AssistantDayRequest): AssistantActionType => {
  switch (request.type) {
    case "set_priorities":
      return "set_priorities";
    case "set_day_plan":
      return "set_day_plan";
    case "record_metric":
      return "record_metric";
    case "draft_note":
      return "draft_note";
    case "ask_question":
      return "ask_question";
    default:
      return "propose_review_item";
  }
};

const subjectId = (about: AssistantQuestionSubject): string =>
  about.kind === "task" ? about.taskId : about.key;

/** What a request is about: an edited proposal keeps it, and a key never moves to another. */
export const dayRequestTarget = (request: AssistantDayRequest): string => {
  switch (request.type) {
    case "set_priorities":
      return `priorities:${request.date}`;
    case "set_day_plan":
      return `day-plan:${request.date}`;
    case "record_metric":
      return `metric:${request.date}:${request.metric}`;
    case "draft_note": {
      const { target } = request;
      return target.review === "daily"
        ? `note:${target.date}:${target.field}`
        : target.review === "weekly"
          ? `note:${target.weekStart}:${target.section}`
          : `note:${target.monthKey}:${target.section}`;
    }
    case "add_weekly_objective":
      return `objective:${request.weekStart}`;
    case "evaluate_goal":
      return `goal:${request.goalId}:${request.monthKey}`;
    case "add_memory":
      return "memory";
    case "ask_question":
      return `question:${request.date}:${request.about.kind}:${subjectId(request.about)}`;
  }
};

/** The row a request is about; the id stays empty for something to create. */
export const dayRequestEntity = (
  request: AssistantDayRequest,
): { table: AssistantEntityTable; id: string } => {
  switch (request.type) {
    case "set_priorities":
      return { table: "app_settings", id: "todayPriorities" };
    case "set_day_plan":
      return { table: "app_settings", id: "dayPlanProposal" };
    case "record_metric":
      return { table: "daily_entries", id: request.date };
    case "draft_note": {
      const { target } = request;
      return target.review === "daily"
        ? { table: "daily_entries", id: target.date }
        : target.review === "weekly"
          ? { table: "weekly_reviews", id: target.weekStart }
          : { table: "monthly_reviews", id: target.monthKey };
    }
    case "add_weekly_objective":
      return { table: "weekly_objectives", id: "" };
    case "evaluate_goal":
      return { table: "annual_goals", id: request.goalId };
    case "add_memory":
      return { table: "ai_memories", id: "" };
    case "ask_question":
      return request.about.kind === "task"
        ? { table: "gtd_tasks", id: request.about.taskId }
        : { table: "daily_entries", id: request.date };
  }
};

/** `null` when the answer fits what was asked. */
export const answerError = (
  about: AssistantQuestionSubject,
  answer: AssistantAnswer,
): string | null => {
  if (about.kind === "metric") return metricValueError(about.key, answer);
  if (about.kind === "principle") return typeof answer === "boolean" ? null : "answer yes or no";
  return isText(answer, MAX_ANSWER_LENGTH) ? null : "invalid answer";
};
