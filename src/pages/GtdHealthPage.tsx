import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useGtdHealth } from "../app/use-gtd-health";
import { PageHeader } from "../components/PageHeader";
import { SectionCard } from "../components/SectionCard";
import type { TaskBucket } from "../domain/types";
import { formatDateMedium } from "../lib/date";
import type { GtdHealthItem, GtdHealthReportFinding } from "../lib/gtd/health-report";

const ITEMS_SHOWN = 10;

const BUCKET_ROUTES: Record<TaskBucket, string> = {
  inbox: "/inbox",
  next_action: "/next-actions",
  scheduled: "/scheduled",
  waiting_for: "/waiting-for",
  someday_maybe: "/someday-maybe",
  reference: "/references",
  planned: "/projects",
};

const ItemRow = ({ item }: { item: GtdHealthItem }) => {
  const { t } = useTranslation("gtd");
  if (item.type === "day") {
    return (
      <li>
        <Link to="/scheduled">
          {t("health.day", { date: formatDateMedium(item.date), count: item.count })}
        </Link>
      </li>
    );
  }
  if (item.type === "project") {
    return (
      <li>
        <Link to="/projects" state={{ focus: `[data-project-id="${item.id}"]` }}>
          {item.title}
        </Link>
      </li>
    );
  }
  const details = [
    item.ageDays === undefined ? null : t("health.age", { count: item.ageDays }),
    item.deadline ? t("health.deadline", { date: formatDateMedium(item.deadline) }) : null,
    item.hasDeadline === false ? t("health.noFollowUp") : null,
  ].filter(Boolean);
  return (
    <li>
      <Link to={BUCKET_ROUTES[item.bucket]} state={{ focus: `[data-task-id="${item.id}"]` }}>
        {item.title}
      </Link>
      {details.length > 0 ? <span className="muted-copy"> · {details.join(" · ")}</span> : null}
    </li>
  );
};

const itemKey = (item: GtdHealthItem) => (item.type === "day" ? item.date : item.id);

const FindingCard = ({ finding }: { finding: GtdHealthReportFinding }) => {
  const { t } = useTranslation("gtd");
  const hidden = finding.items.length - ITEMS_SHOWN;
  return (
    <SectionCard
      title={t(`health.kind.${finding.kind}`)}
      aside={
        finding.severity === "watch" ? (
          <span className="health-watch">{t("health.watch")}</span>
        ) : undefined
      }
    >
      <p>{finding.label}</p>
      {finding.items.length > 0 ? (
        <ul className="health-items">
          {finding.items.slice(0, ITEMS_SHOWN).map((item) => (
            <ItemRow key={itemKey(item)} item={item} />
          ))}
        </ul>
      ) : null}
      {hidden > 0 ? <p className="muted-copy">{t("health.more", { count: hidden })}</p> : null}
    </SectionCard>
  );
};

/** The GTD health report. It only renders it: every rule lives in `buildGtdHealthReport`. */
export const GtdHealthPage = () => {
  const { t } = useTranslation("gtd");
  const { report, failed, reload } = useGtdHealth();
  const meaningful = report?.findings.filter((finding) => finding.meaningful) ?? [];
  const thin = report?.findings.filter((finding) => !finding.meaningful) ?? [];

  return (
    <div className="page">
      <PageHeader
        eyebrow={t("health.hero.eyebrow")}
        title={t("health.hero.title")}
        copy={t("health.hero.copy")}
      />
      {failed ? (
        <div className="banner" role="alert">
          <p>{t("health.loadError")}</p>
          <button className="button" type="button" onClick={() => void reload()}>
            {t("health.retry")}
          </button>
        </div>
      ) : null}
      {!report && !failed ? <p className="muted-copy">{t("health.loading")}</p> : null}
      {meaningful.map((finding) => (
        <FindingCard key={finding.kind} finding={finding} />
      ))}
      {thin.length > 0 ? (
        <details>
          <summary>{t("health.notEnough", { count: thin.length })}</summary>
          <ul>
            {thin.map((finding) => (
              <li key={finding.kind}>{t(`health.kind.${finding.kind}`)}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
};
