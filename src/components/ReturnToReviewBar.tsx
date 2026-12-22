import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation } from "react-router-dom";
import { useSessionState } from "../app/use-session-state";

const REVIEW_PATHS = ["/semaine", "/mi-semaine", "/mois"];

/** After a ritual step sends the person to another page, offers the way back to the review. */
export const ReturnToReviewBar = () => {
  const { t } = useTranslation("common");
  const { pathname, state } = useLocation();
  const [returnTo, setReturnTo] = useSessionState("returnToReview", "");
  const requested = (state as { returnTo?: string } | null)?.returnTo ?? "";
  const onReview = REVIEW_PATHS.includes(pathname);

  useEffect(() => {
    if (onReview) {
      setReturnTo("");
    } else if (requested) {
      setReturnTo(requested);
    }
  }, [onReview, requested, setReturnTo]);

  if (onReview || !returnTo) {
    return null;
  }

  return (
    <div className="banner return-bar">
      <Link className="button button--primary" to={returnTo}>
        {t("returnToReview")}
      </Link>
      <button type="button" className="button button--ghost" onClick={() => setReturnTo("")}>
        {t("actions.close")}
      </button>
    </div>
  );
};
