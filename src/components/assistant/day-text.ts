/** How a day or review change reads: its title and what it would write. Plain text only. */
import type { TFunction } from "i18next";
import type { AssistantData } from "../../app/use-assistant-inbox";
import { isDayRequest } from "../../domain/assistant/day-requests";
import { isFinanceRequest } from "../../domain/assistant/finance-requests";
import { describeAction } from "../../domain/assistant/describe";
import type {
  AssistantAction,
  AssistantDayRequest,
  AssistantNoteTarget,
} from "../../domain/assistant/types";
import { metricDefinitions, principleDefinitions } from "../../domain/definitions";
import { t } from "../../i18n";
import { formatDateMedium } from "../../lib/date";
import { financeContent, financeSubject } from "./finance-text";

const metricLabel = (key: string): string =>
  metricDefinitions.find((definition) => definition.key === key)?.label ?? key;

const sectionTitle = (review: "weekly" | "monthly", section: string): string =>
  t(`${review}.ritual.${section}.title`, { ns: "reviews" });

const noteSubject = (t: TFunction<"assistant">, target: AssistantNoteTarget): string => {
  if (target.review === "daily") {
    return t(`day.${target.field}`, { date: formatDateMedium(target.date) });
  }
  if (target.review === "weekly") {
    return t("day.weeklyNote", {
      date: formatDateMedium(target.weekStart),
      section: sectionTitle("weekly", target.section),
    });
  }
  return t("day.monthlyNote", {
    month: target.monthKey,
    section: sectionTitle("monthly", target.section),
  });
};

const goalTitle = (t: TFunction<"assistant">, data: AssistantData, id: string): string =>
  data.goals.get(id)?.title ?? t("day.unknownGoal");

export const daySubject = (
  t: TFunction<"assistant">,
  data: AssistantData,
  request: AssistantDayRequest,
): string => {
  switch (request.type) {
    case "set_priorities":
      return t("day.priorities", { date: formatDateMedium(request.date) });
    case "set_day_plan":
      return t("day.plan", { date: formatDateMedium(request.date) });
    case "record_metric":
      return t("day.metric", {
        metric: metricLabel(request.metric),
        date: formatDateMedium(request.date),
      });
    case "draft_note":
      return noteSubject(t, request.target);
    case "add_weekly_objective":
      return t("day.objective", { date: formatDateMedium(request.weekStart) });
    case "evaluate_goal":
      return t("day.evaluation", {
        goal: goalTitle(t, data, request.goalId),
        month: request.monthKey,
      });
    case "add_memory":
      return t("day.memory");
    case "ask_question": {
      const { about } = request;
      const topic =
        about.kind === "metric"
          ? metricLabel(about.key)
          : about.kind === "principle"
            ? (principleDefinitions.find((definition) => definition.key === about.key)?.label ??
              about.key)
            : (data.tasks.get(about.taskId)?.title ?? t("value.unknownTask"));
      return t("day.question", { topic, date: formatDateMedium(request.date) });
    }
  }
};

export const taskTitles = (t: TFunction<"assistant">, data: AssistantData, ids: string[]): string =>
  ids.map((id) => data.tasks.get(id)?.title ?? t("value.unknownTask")).join(", ");

/** What the change writes, one line per part. */
export const dayContent = (
  t: TFunction<"assistant">,
  data: AssistantData,
  request: AssistantDayRequest,
): string[] => {
  switch (request.type) {
    case "set_priorities":
      return [taskTitles(t, data, request.taskIds)];
    case "set_day_plan":
      return [taskTitles(t, data, request.taskIds), request.note];
    case "record_metric":
      return [String(request.value)];
    case "draft_note":
      return [request.text];
    case "add_weekly_objective":
      return [request.title];
    case "evaluate_goal":
      return [
        request.score === undefined ? "" : t("day.score", { score: request.score }),
        request.notes ?? "",
        request.blockers ?? "",
      ].filter(Boolean);
    case "add_memory":
      return [request.statement];
    case "ask_question":
      return [
        request.question,
        ...(request.answer === undefined
          ? []
          : [
              t("day.answer", {
                answer:
                  typeof request.answer === "boolean"
                    ? t(request.answer ? "question.yes" : "question.no")
                    : String(request.answer),
              }),
            ]),
      ];
  }
};

/** The title of any journal row, a task change or a change to your day. */
export const actionSubject = (
  t: TFunction<"assistant">,
  data: AssistantData,
  action: AssistantAction,
): string => {
  if (isDayRequest(action.request)) return daySubject(t, data, action.request);
  if (isFinanceRequest(action.request)) return financeSubject(t, data, action.request);
  const taskId = action.entityType === "gtd_tasks" ? action.entityId : "";
  return describeAction(action, data.tasks.get(taskId) ?? null).subject;
};

/** The lines under the title of a change that is not to a task; none for a task change. */
export const actionContent = (
  t: TFunction<"assistant">,
  data: AssistantData,
  action: AssistantAction,
): string[] => {
  if (isDayRequest(action.request)) return dayContent(t, data, action.request);
  return isFinanceRequest(action.request) ? financeContent(t, data, action.request) : [];
};
