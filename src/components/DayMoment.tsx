import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useAppContext } from "../app/app-context";
import { resolveMetricValue } from "../domain/daily-entry";
import type { DailyEntry } from "../domain/types";

/**
 * The top of Today changes with the day: around midday, what to do now and next; in the evening,
 * what got done and the way to close. The morning is left to the intention and priorities below.
 */
export const DayMoment = ({
  entry,
  hour = new Date().getHours(),
}: {
  entry: DailyEntry;
  hour?: number;
}) => {
  const { t } = useTranslation("today");
  const { pomodoro, settings } = useAppContext();

  if (hour >= 18) {
    const focus = pomodoro.sessions.filter(
      (session) => session.kind === "focus" && session.status === "completed",
    ).length;
    return (
      <p className="day-moment">
        {t("moment.evening", {
          tasks: resolveMetricValue(entry, "tachesRealises") ?? 0,
          focus,
        })}{" "}
        <Link to="/fermeture-soir">{t("moment.close")}</Link>
      </p>
    );
  }

  if (hour < 11) {
    return null;
  }

  const priorities =
    settings.todayPriorities.date === entry.date
      ? settings.todayPriorities.taskIds.flatMap((id) =>
          pomodoro.taskOptions.filter((task) => task.id === id),
        )
      : [];
  const now = pomodoro.currentTask ?? priorities[0];
  const next = priorities.find((task) => task.id !== now?.id);

  return now ? (
    <p className="day-moment">
      <strong>{t("moment.now", { title: now.title })}</strong>
      {next ? <span> {t("moment.next", { title: next.title })}</span> : null}
    </p>
  ) : null;
};
