import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useAppContext } from "../app/app-context";
import { resolveMetricValue } from "../domain/daily-entry";
import { principleDefinitions } from "../domain/definitions";
import type { DailyEntry } from "../domain/types";
import { SectionCard } from "./SectionCard";

/** A calm end of day: what was done, then what was said. */
export const DayRecap = ({ entry, onEdit }: { entry: DailyEntry; onEdit: () => void }) => {
  const { t } = useTranslation("evening");
  const { pomodoro } = useAppContext();
  const focus = pomodoro.sessions.filter(
    (session) => session.kind === "focus" && session.status === "completed",
  ).length;
  const kept = principleDefinitions.filter(({ key }) => entry.principleChecks[key] === true).length;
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
