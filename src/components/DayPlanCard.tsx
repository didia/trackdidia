import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../app/app-context";
import { subscribeAssistantChange } from "../app/assistant-change";
import { subscribeGtdExternalChange } from "../app/gtd-external-change";
import { ensureFreshBusyTimes } from "../lib/busy/connection";
import { type DayPlanView, loadDayPlan } from "../lib/day-plan";
import { logDebug } from "../lib/debug";
import { SectionCard } from "./SectionCard";

/** The plan is read again as the day goes: what is behind is not planned any more. */
const CHECK_MS = 5 * 60_000;

const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString("fr-CA", { hour: "2-digit", minute: "2-digit" });

/** "Plan de la journée": the day's work placed into the time that is free. Nothing is stored. */
export const DayPlanCard = ({ date }: { date: string }) => {
  const { t } = useTranslation("today");
  const { repository, settings, pomodoro, updateSettings } = useAppContext();
  const [view, setView] = useState<DayPlanView | null>(null);
  const [revision, setRevision] = useState(0);
  // What the plan is made of; a change of any other setting does not rebuild it.
  const inputs = JSON.stringify([
    settings.workHours,
    settings.busyTimes.ranges,
    settings.dayPlanProposal,
    settings.upcomingDayPlan,
    settings.todayPriorities,
    settings.upcomingPriorities,
  ]);
  const connected = settings.busyTimes.state === "connected";

  useEffect(() => {
    const again = () => setRevision((current) => current + 1);
    const timer = window.setInterval(again, CHECK_MS);
    const stop = [subscribeAssistantChange(again), subscribeGtdExternalChange(again)];
    return () => {
      window.clearInterval(timer);
      for (const unsubscribe of stop) unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!connected) return;
    void ensureFreshBusyTimes(repository)
      // The read writes settings through the repository: publish them to the screen.
      .then(() => updateSettings((current) => current))
      .catch((error) => logDebug("warn", "today.plan", "Failed to read busy times", error));
  }, [repository, connected, revision, updateSettings]);

  useEffect(() => {
    let cancelled = false;
    void loadDayPlan(repository, date)
      .then((next) => {
        if (!cancelled) setView(next);
      })
      .catch((error) => logDebug("warn", "today.plan", "Failed to plan the day", error));
    return () => {
      cancelled = true;
    };
  }, [repository, date, inputs, revision, pomodoro.state.activeSession?.activeTaskId]);

  // Once the work hours are over there is nothing to plan, and nothing that "does not fit".
  if (!view?.plan.workday || view.plan.over) return null;
  const { plan, tasks } = view;
  if (plan.blocks.length === 0 && plan.leftOver.length === 0) return null;
  const title = (id: string) => tasks.get(id)?.title ?? "";

  return (
    <SectionCard
      title={t("plan.title")}
      subtitle={t("plan.subtitle", { planned: plan.plannedMinutes, free: plan.freeMinutes })}
    >
      {view.proposed ? (
        <p className="muted-copy">
          {t("plan.proposed")} {view.note}
        </p>
      ) : null}
      <ul className="focus-lines">
        {plan.blocks.map((block) => (
          <li key={block.taskId}>
            <span>
              <strong>
                {clock(block.start)} – {clock(block.end)}
              </strong>{" "}
              {title(block.taskId)}{" "}
              <span className="muted-copy">
                {t(block.estimated ? "plan.minutes" : "plan.guessed", { count: block.minutes })}
              </span>
            </span>
            <button
              type="button"
              className="button"
              aria-label={t("plan.startTask", { title: title(block.taskId) })}
              onClick={() => void pomodoro.focusOnTask(block.taskId)}
            >
              {t("plan.start")}
            </button>
          </li>
        ))}
      </ul>
      {plan.leftOver.length > 0 ? (
        <>
          <p className="muted-copy">{t("plan.leftOver")}</p>
          <ul className="focus-lines">
            {plan.leftOver.map((item) => (
              <li key={item.taskId}>
                <span>{title(item.taskId)}</span>
                <span className="muted-copy">
                  {t(`plan.reason.${item.reason}`, { count: item.minutes })}
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </SectionCard>
  );
};
