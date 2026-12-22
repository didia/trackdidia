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
  AssistantRequest,
} from "../../domain/assistant/types";
import { updateAnnualGoalEvaluation } from "../../domain/annual-goals";
import type { DailyEntryPatch } from "../../domain/field-patch";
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
  savePriorities(priorities: AppSettings["todayPriorities"]): Promise<void>;
  settings(): Promise<AppSettings>;
}

type Fields = Record<string, unknown>;

/** Priorities you picked for today or a day to come are your choice: replacing them is proposed. */
export const replacesPickedPriorities = (
  request: AssistantRequest,
  settings: AppSettings,
): boolean =>
  request.type === "set_priorities" &&
  settings.todayPriorities.taskIds.length > 0 &&
  settings.todayPriorities.date >= getTodayDate();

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
    const entry = await host.getDailyEntry(date);
    const value =
      about.kind === "metric" ? entry.metrics[about.key] : entry.principleChecks[about.key];
    const calculated = about.kind === "metric" ? entry.suggestedMetrics?.[about.key] : null;
    if (value !== null && value !== undefined) return "already answered";
    if (calculated !== null && calculated !== undefined) return "the app already has this value";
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

/** The fields of one row, as an action records them. Null when the row is gone. */
export const readDayFields = async (
  host: DayHost,
  table: AssistantEntityTable,
  id: string,
): Promise<Fields | null> => {
  switch (table) {
    case "app_settings":
      return { ...(await host.settings()).todayPriorities };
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
  if (table === "app_settings") {
    await host.savePriorities(fields as AppSettings["todayPriorities"]);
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
      current[key] ?? (key.startsWith("metrics.") ? null : ""),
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
    case "set_priorities":
      return writeRecorded(host, table, id, { date: request.date, taskIds: request.taskIds });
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
      const goal = (await host.getAnnualGoal(request.goalId)) as AnnualGoal;
      await host.saveAnnualGoal(
        updateAnnualGoalEvaluation(goal, request.monthKey, {
          score: request.score,
          notes: request.notes,
          blockers: request.blockers,
        }),
      );
      return done(table, goal.id);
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
  const wrong = answerError(about, answer);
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
