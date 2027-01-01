/**
 * The writes about your day and your reviews, for the journal. Each goes through the writer the
 * screens use; undo puts back the fields it changed.
 */
import {
  answerError,
  dayRequestEntity,
  dayRequestTarget,
} from "../../domain/assistant/day-requests";
import { MAX_NOTES_LENGTH } from "../../domain/assistant/requests";
import type {
  AssistantAnswer,
  AssistantChange,
  AssistantDayRequest,
  AssistantEntity,
  AssistantEntityTable,
  AssistantQuestionSubject,
  AssistantRequest,
} from "../../domain/assistant/types";
import { updateAnnualGoalEvaluation } from "../../domain/annual-goals";
import { isPrincipleAnswered } from "../../domain/daily-entry";
import type { DailyEntryPatch } from "../../domain/field-patch";
import { prioritiesFor } from "../../domain/priorities";
import type {
  AiMemory,
  AnnualGoal,
  AppSettings,
  DailyEntry,
  MetricKey,
  MonthlyReview,
  MonthlyReviewSectionKey,
  Task,
  WeeklyObjective,
  WeeklyReview,
  WeeklyRitualSectionKey,
} from "../../domain/types";
import { createEmptyWeeklyObjective } from "../../domain/weekly-objectives";
import { getTodayDate } from "../date";
import { createEntityId, nowIso } from "../gtd/shared";
import type { TaskWriteResult } from "../gtd/engine";
import type { AssistantStore } from "../storage/assistant-store";

/** What the journal needs about your day and reviews, inside the current transaction. */
export interface DayHost {
  store: AssistantStore;
  getTask(id: string): Promise<Task | null>;
  saveTask(task: Task): Promise<TaskWriteResult>;
  /** With the values the app calculates; an empty day when nothing is stored. */
  getDailyEntry(date: string): Promise<DailyEntry>;
  patchDailyEntry(date: string, patch: DailyEntryPatch): Promise<void>;
  getWeeklyReview(weekStart: string): Promise<WeeklyReview | null>;
  patchWeeklyNotes(
    weekStart: string,
    notes: Partial<Record<WeeklyRitualSectionKey, string>>,
  ): Promise<void>;
  getMonthlyReview(monthKey: string): Promise<MonthlyReview | null>;
  patchMonthlyNotes(
    monthKey: string,
    notes: Partial<Record<MonthlyReviewSectionKey, string>>,
  ): Promise<void>;
  countWeeklyObjectives(): Promise<number>;
  saveWeeklyObjective(objective: WeeklyObjective): Promise<WeeklyObjective>;
  getAnnualGoal(id: string): Promise<AnnualGoal | null>;
  saveAnnualGoal(goal: AnnualGoal): Promise<void>;
  saveMemory(memory: AiMemory): Promise<void>;
  savePriorities(
    slot: "todayPriorities" | "upcomingPriorities",
    priorities: AppSettings["todayPriorities"],
  ): Promise<void>;
  saveDayPlan(slot: DayPlanSlot, proposal: AppSettings["dayPlanProposal"]): Promise<void>;
  settings(): Promise<AppSettings>;
}

type Fields = Record<string, unknown>;

type DayPlanSlot = "dayPlanProposal" | "upcomingDayPlan";
const isPlanSlot = (id: string): id is DayPlanSlot =>
  id === "dayPlanProposal" || id === "upcomingDayPlan";

/**
 * A scheduled run does not write over a day plan you already have: it proposes. In a chat you asked
 * for the change yourself.
 */
export const replacesDayPlan = (
  request: AssistantRequest,
  settings: AppSettings,
  preset: string,
): boolean =>
  request.type === "set_day_plan" &&
  preset === "loop" &&
  [settings.dayPlanProposal, settings.upcomingDayPlan].some(
    (plan) => plan.date === request.date && plan.taskIds.length > 0,
  );

/** Priorities you picked for today or a day to come are your choice: replacing them is proposed. */
export const replacesPickedPriorities = (
  request: AssistantRequest,
  settings: AppSettings,
): boolean => {
  if (request.type !== "set_priorities") return false;
  const today = getTodayDate();
  if (request.date <= today) return prioritiesFor(settings, request.date).length > 0;
  const { upcomingPriorities } = settings;
  return upcomingPriorities.taskIds.length > 0 && upcomingPriorities.date > today;
};

/** Why nothing can be asked or answered about a metric or a principle of that day. */
const filledSubject = async (
  host: DayHost,
  about: AssistantQuestionSubject,
  date: string,
): Promise<string | null> => {
  if (about.kind === "task") return null;
  if (date > getTodayDate()) return "this day has not happened yet";
  const entry = await host.getDailyEntry(date);
  const answered =
    about.kind === "metric"
      ? (entry.metrics[about.key] ?? null) !== null
      : isPrincipleAnswered(entry, about.key);
  if (answered) return "already answered";
  const calculated = about.kind === "metric" ? entry.suggestedMetrics?.[about.key] : null;
  return calculated !== null && calculated !== undefined ? "the app already has this value" : null;
};

const questionError = async (
  host: DayHost,
  request: Extract<AssistantDayRequest, { type: "ask_question" }>,
): Promise<string | null> => {
  const { about, date } = request;
  if (about.kind === "task") {
    const task = await host.getTask(about.taskId);
    if (!task) return "task not found";
    if (task.status !== "active") return "task is not active";
  } else {
    const filled = await filledSubject(host, about, date);
    if (filled) return filled;
  }
  const open = await host.store.listActions({ status: ["proposed"] });
  const target = dayRequestTarget(request);
  return open.some(
    (action) =>
      action.request.type === "ask_question" && dayRequestTarget(action.request) === target,
  )
    ? "already asked"
    : null;
};

/** Checks a request against the data: what it names exists and may still be written. */
export const dayDataError = async (
  host: DayHost,
  request: AssistantDayRequest,
): Promise<string | null> => {
  switch (request.type) {
    case "set_day_plan": {
      if (request.date < getTodayDate()) return "a plan is for today or later";
      for (const id of request.taskIds) {
        const task = await host.getTask(id);
        if (!task) return "task not found";
        if (task.status !== "active") return "task is not active";
      }
      return null;
    }
    case "set_priorities": {
      const today = getTodayDate();
      if (request.date < today) return "priorities are for today or later";
      for (const id of request.taskIds) {
        const task = await host.getTask(id);
        if (!task) return "task not found";
        if (task.status !== "active") return "task is not active";
      }
      return null;
    }
    case "record_metric": {
      if (request.date > getTodayDate()) return "this day has not happened yet";
      const entry = await host.getDailyEntry(request.date);
      return (entry.suggestedMetrics?.[request.metric] ?? null) === null
        ? null
        : "the app already has this value";
    }
    case "evaluate_goal":
      return (await host.getAnnualGoal(request.goalId)) ? null : "goal not found";
    case "ask_question":
      return questionError(host, request);
    default:
      return null;
  }
};

const prioritySlot = (id: string) =>
  id === "upcomingPriorities" ? "upcomingPriorities" : "todayPriorities";

const EVALUATION_FIELDS = ["score", "notes", "blockers"] as const;

/** The fields of one row, as an action records them. Null when the row is gone. */
export const readDayFields = async (
  host: DayHost,
  table: AssistantEntityTable,
  id: string,
): Promise<Fields | null> => {
  switch (table) {
    case "app_settings":
      return isPlanSlot(id)
        ? { ...(await host.settings())[id] }
        : { ...(await host.settings())[prioritySlot(id)] };
    case "annual_goals": {
      const goal = await host.getAnnualGoal(id);
      if (!goal) return null;
      return Object.fromEntries(
        Object.entries(goal.evaluations).flatMap(([month, evaluation]) =>
          EVALUATION_FIELDS.map((field) => [
            `evaluation.${month}.${field}`,
            evaluation[field] ?? null,
          ]),
        ),
      );
    }
    case "daily_entries": {
      const entry = await host.getDailyEntry(id);
      return {
        morningIntention: entry.morningIntention,
        tomorrowFocus: entry.tomorrowFocus,
        ...Object.fromEntries(
          Object.entries(entry.metrics).map(([key, value]) => [`metrics.${key}`, value]),
        ),
      };
    }
    case "weekly_reviews":
    case "monthly_reviews": {
      const review =
        table === "weekly_reviews"
          ? await host.getWeeklyReview(id)
          : await host.getMonthlyReview(id);
      return Object.fromEntries(
        Object.entries(review?.notes ?? {}).map(([key, value]) => [`notes.${key}`, value]),
      );
    }
    default:
      return null;
  }
};

const under = <T>(fields: Fields, prefix: string): Record<string, T> =>
  Object.fromEntries(
    Object.entries(fields)
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, value]) => [key.slice(prefix.length), value as T]),
  );

export const writeDayFields = async (
  host: DayHost,
  table: AssistantEntityTable,
  id: string,
  fields: Fields,
): Promise<void> => {
  if (table === "app_settings" && isPlanSlot(id)) {
    await host.saveDayPlan(id, fields as unknown as AppSettings["dayPlanProposal"]);
  } else if (table === "app_settings") {
    await host.savePriorities(prioritySlot(id), fields as AppSettings["todayPriorities"]);
  } else if (table === "annual_goals") {
    let goal = await host.getAnnualGoal(id);
    if (!goal) return;
    for (const [key, value] of Object.entries(fields)) {
      const [, month, field] = key.split(".");
      goal = updateAnnualGoalEvaluation(goal, month, { [field]: value });
    }
    await host.saveAnnualGoal(goal);
  } else if (table === "daily_entries") {
    const patch: DailyEntryPatch = {};
    if ("morningIntention" in fields) patch.morningIntention = String(fields.morningIntention);
    if ("tomorrowFocus" in fields) patch.tomorrowFocus = String(fields.tomorrowFocus);
    const metrics = under<number | null>(fields, "metrics.");
    if (Object.keys(metrics).length > 0) patch.metrics = metrics;
    await host.patchDailyEntry(id, patch);
  } else if (table === "weekly_reviews") {
    await host.patchWeeklyNotes(id, under<string>(fields, "notes."));
  } else if (table === "monthly_reviews") {
    await host.patchMonthlyNotes(id, under<string>(fields, "notes."));
  }
};

interface ExecutedDay {
  entity: AssistantEntity;
  changes: AssistantChange[] | null;
  eventIds: string[];
}

const done = (
  table: AssistantEntityTable,
  id: string,
  changes: AssistantChange[] | null = null,
): ExecutedDay => ({
  entity: { table, id, updatedAt: nowIso(), value: null },
  changes,
  eventIds: [],
});

/** A field written and recorded with what it held, so undo can put it back. */
const writeRecorded = async (
  host: DayHost,
  table: AssistantEntityTable,
  id: string,
  fields: Fields,
): Promise<ExecutedDay> => {
  const current = (await readDayFields(host, table, id)) ?? {};
  const before = Object.fromEntries(
    Object.keys(fields).map((key) => [
      key,
      current[key] ?? (key.startsWith("metrics.") || key.endsWith(".score") ? null : ""),
    ]),
  );
  await writeDayFields(host, table, id, fields);
  return done(table, id, [{ table, id, before, after: fields }]);
};

export const executeDay = async (
  host: DayHost,
  request: Exclude<AssistantDayRequest, { type: "ask_question" }>,
): Promise<ExecutedDay> => {
  const { table, id } = dayRequestEntity(request);
  switch (request.type) {
    case "set_priorities": {
      const picks = { date: request.date, taskIds: request.taskIds };
      const today = getTodayDate();
      if (request.date <= today) return writeRecorded(host, table, id, picks);
      // Picks made ahead for today move to today's slot before the next ones take their place.
      const { todayPriorities, upcomingPriorities } = await host.settings();
      if (upcomingPriorities.date === today && todayPriorities.date !== today) {
        await host.savePriorities("todayPriorities", upcomingPriorities);
      }
      return writeRecorded(host, table, "upcomingPriorities", picks);
    }
    case "set_day_plan": {
      const plan = { date: request.date, taskIds: request.taskIds, note: request.note };
      const today = getTodayDate();
      if (request.date <= today) return writeRecorded(host, table, id, plan);
      // As for priorities: a plan made ahead for today moves to today's slot first.
      const { dayPlanProposal, upcomingDayPlan } = await host.settings();
      if (upcomingDayPlan.date === today && dayPlanProposal.date !== today) {
        await host.saveDayPlan("dayPlanProposal", upcomingDayPlan);
      }
      return writeRecorded(host, table, "upcomingDayPlan", plan);
    }
    case "record_metric":
      return writeRecorded(host, table, id, { [`metrics.${request.metric}`]: request.value });
    case "draft_note": {
      const { target } = request;
      const field = target.review === "daily" ? target.field : `notes.${target.section}`;
      return writeRecorded(host, table, id, { [field]: request.text.trim() });
    }
    // Review items are only ever accepted by you: nothing to undo, you edit them on their screen.
    case "add_weekly_objective": {
      const objective = await host.saveWeeklyObjective(
        createEmptyWeeklyObjective({
          title: request.title.trim(),
          startsOnWeekStartDate: request.weekStart,
          sortOrder: await host.countWeeklyObjectives(),
        }),
      );
      return done(table, objective.id);
    }
    case "evaluate_goal": {
      const fields = Object.fromEntries(
        EVALUATION_FIELDS.filter((field) => request[field] !== undefined).map((field) => [
          `evaluation.${request.monthKey}.${field}`,
          request[field],
        ]),
      );
      return writeRecorded(host, table, id, fields);
    }
    case "add_memory": {
      const timestamp = nowIso();
      const memory: AiMemory = {
        id: createEntityId("ai-memory"),
        kind: request.kind,
        statement: request.statement.trim(),
        detail: "",
        confidence: 1,
        source: "ai_extracted",
        status: "active",
        evidenceFrom: null,
        evidenceTo: null,
        createdAt: timestamp,
        lastConfirmedAt: timestamp,
        expiresAt: null,
        pinned: false,
      };
      await host.saveMemory(memory);
      return done(table, memory.id);
    }
  }
};

/**
 * Your answer, saved as your own entry: a metric value or a principle on its day, or a line on the
 * task it was about. No model is called.
 */
export const writeAnswer = async (
  host: DayHost,
  request: Extract<AssistantDayRequest, { type: "ask_question" }>,
  answer: AssistantAnswer,
): Promise<string | null> => {
  const { about, date } = request;
  // Read again: the value may have been entered since the question was asked.
  const wrong = answerError(about, answer) ?? (await filledSubject(host, about, date));
  if (wrong) return wrong;
  if (about.kind === "metric") {
    await host.patchDailyEntry(date, { metrics: { [about.key as MetricKey]: answer as number } });
  } else if (about.kind === "principle") {
    await host.patchDailyEntry(date, { principleChecks: { [about.key]: answer as boolean } });
  } else {
    const task = await host.getTask(about.taskId);
    if (!task) return "task not found";
    const line = `${request.question.trim()}\n→ ${String(answer).trim()}`;
    const notes = task.notes ? `${task.notes}\n\n${line}` : line;
    if (notes.length > MAX_NOTES_LENGTH) return "the task notes are full";
    await host.saveTask({ ...task, notes });
  }
  return null;
};
