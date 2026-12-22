import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useAppContext } from "../app/app-context";
import { resolveMetricValue } from "../domain/daily-entry";
import { principlesFor } from "../domain/definitions";
import { prioritiesFor } from "../domain/priorities";
import type { DailyEntry, Task } from "../domain/types";
import { SectionCard } from "./SectionCard";

/** A calm end of day: what was done, then what was said. */
export const DayRecap = ({ entry, onEdit }: { entry: DailyEntry; onEdit: () => void }) => {
  const { t } = useTranslation("evening");
  const { pomodoro, repository, settings } = useAppContext();
  const [priorities, setPriorities] = useState<Task[]>([]);
  const priorityIds = prioritiesFor(settings, entry.date);
  const priorityKey = priorityIds.join("|");

  useEffect(() => {
    if (!priorityKey) {
      return;
    }
    const ids = priorityKey.split("|");
    void repository
      .listTasks({ includeCompleted: true })
      .then((tasks) => setPriorities(ids.flatMap((id) => tasks.filter((task) => task.id === id))));
  }, [priorityKey, repository]);
  const focus = pomodoro.sessions.filter(
    (session) => session.kind === "focus" && session.status === "completed",
  ).length;
  const kept = principlesFor(entry.date).filter(
    ({ key }) => entry.principleChecks[key] === true,
  ).length;
  const figures = [
    { label: t("recap.tasks"), value: resolveMetricValue(entry, "tachesRealises") ?? 0 },
    { label: t("recap.focus"), value: focus },
    { label: t("recap.principles"), value: kept },
  ];

  return (
    <SectionCard title={t("recap.title")}>
      <div className="pomodoro-widget__summary" data-testid="day-recap">
        {figures.map((figure) => (
          <article key={figure.label} className="status-card">
            <span>{figure.label}</span>
            <strong>{figure.value}</strong>
          </article>
        ))}
      </div>
      {priorities.length > 0 ? (
        <ul className="focus-lines" aria-label={t("recap.priorities")}>
          {priorities.map((task) => (
            <li key={task.id}>
              <span>{task.title}</span>
              <span>
                {task.status === "completed" ? t("recap.priorityDone") : t("recap.priorityOpen")}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {entry.nightReflection.trim() ? (
        <p className="quote-line">« {entry.nightReflection.trim().split("\n")[0]} »</p>
      ) : null}
      {entry.tomorrowFocus.trim() ? (
        <p className="muted-copy">{t("recap.tomorrow", { text: entry.tomorrowFocus.trim() })}</p>
      ) : null}
      <div className="section-actions">
        <Link className="button button--primary" to="/">
          {t("recap.home")}
        </Link>
        <button type="button" className="button button--ghost" onClick={onEdit}>
          {t("recap.edit")}
        </button>
      </div>
    </SectionCard>
  );
};
