import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

/** Opens the time page for one day and starts the run. */
export const FillDayLink = ({ date, primary = false }: { date: string; primary?: boolean }) => {
  const { t } = useTranslation("timeAllocation");
  return (
    <Link className={`button${primary ? " button--primary" : ""}`} to={`/temps?date=${date}&run=1`}>
      {t("fillDay")}
    </Link>
  );
};
