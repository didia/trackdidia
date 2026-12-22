import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useGtdHealth } from "../../app/use-gtd-health";

/** One line above a list when the health report has something to watch. */
export const GtdHealthStrip = ({ revision }: { revision: unknown }) => {
  const { t } = useTranslation("gtd");
  const { report } = useGtdHealth(revision);
  if (report?.top?.severity !== "watch") return null;
  return (
    <p className="banner health-strip">
      <span>{report.top.label}</span>
      <Link to="/gtd-health">{t("health.see")}</Link>
    </p>
  );
};
