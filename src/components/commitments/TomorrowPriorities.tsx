import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../../app/app-context";
import { useGtdExternalChangeRevision } from "../../app/gtd-external-change";
import { useAsyncResource } from "../../app/use-latest-request";
import { yearPlanFor } from "../../domain/commitments";
import { prioritiesFor } from "../../domain/priorities";
import { addDays, formatDateLong, toLocalDateString } from "../../lib/date";
import { SectionCard } from "../SectionCard";

const MAX_PRIORITIES = 3;

/** Picked tonight, waiting on Today tomorrow: the first one picked is the main one. */
export const TomorrowPriorities = ({ date }: { date: string }) => {
  const { t } = useTranslation("commitments");
  const { repository, settings, updateSettings, calendarDay } = useAppContext();
  const tomorrow = addDays(date, 1);
  const enabled = yearPlanFor(settings.yearPlans, tomorrow) !== null;
  const revision = useGtdExternalChangeRevision();
  const { data: tasks } = useAsyncResource(
    `${tomorrow}#${revision}`,
    () => (enabled ? repository.listTasks() : Promise.resolve([])),
    { refreshing: true },
  );
  // The later day whose picks you agreed to replace.
  const [replaced, setReplaced] = useState<string | null>(null);
  if (!enabled || !tasks) return null;

  const picked = prioritiesFor(settings, tomorrow);
  const candidates = tasks.filter(
    (task) =>
      task.status === "active" &&
      (task.bucket === "next_action" ||
        picked.includes(task.id) ||
        (task.bucket === "scheduled" &&
          task.scheduledFor !== null &&
          toLocalDateString(task.scheduledFor) === tomorrow)),
  );
  // A pick finished or removed since no longer takes one of the places.
  const open = new Set(candidates.map((task) => task.id));
  const active = picked.filter((id) => open.has(id));
  // One slot holds the picks to come: those prepared for a later day are only replaced on demand.
  const { upcomingPriorities } = settings;
  const later =
    upcomingPriorities.date > tomorrow && upcomingPriorities.taskIds.length > 0
      ? upcomingPriorities.date
      : null;
  const blocked = later !== null && replaced !== later;
  const toggle = (id: string) =>
    void updateSettings((current) => {
      const ids = prioritiesFor(current, tomorrow).filter((other) => open.has(other));
      const { todayPriorities, upcomingPriorities } = current;
      // Last night's picks are today's until midnight: kept before their place is reused.
      const promote =
        upcomingPriorities.date === calendarDay && todayPriorities.date !== calendarDay;
      return {
        ...current,
        ...(promote ? { todayPriorities: upcomingPriorities } : {}),
        upcomingPriorities: {
          date: tomorrow,
          taskIds: ids.includes(id)
            ? ids.filter((other) => other !== id)
            : [...ids, id].slice(0, MAX_PRIORITIES),
        },
      };
    });

  return (
    <SectionCard title={t("tomorrow.title")} subtitle={t("tomorrow.subtitle")}>
      {blocked ? (
        <div className="banner">
          <p>{t("tomorrow.later", { date: formatDateLong(later) })}</p>
          <button type="button" className="button" onClick={() => setReplaced(later)}>
            {t("tomorrow.replace")}
          </button>
        </div>
      ) : null}
      {candidates.length === 0 ? (
        <p className="empty-copy">{t("tomorrow.empty")}</p>
      ) : (
        <div className="priority-picker">
          <ul>
            {candidates.map((task) => (
              <li key={task.id}>
                <label className="switch-row">
                  <input
                    type="checkbox"
                    checked={picked.includes(task.id)}
                    disabled={
                      blocked || (!picked.includes(task.id) && active.length >= MAX_PRIORITIES)
                    }
                    onChange={() => toggle(task.id)}
                  />
                  <span>
                    {task.title}
                    {active[0] === task.id ? <strong> ({t("tomorrow.main")})</strong> : null}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </div>
      )}
    </SectionCard>
  );
};
