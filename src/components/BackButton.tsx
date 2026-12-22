import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";

/** The desktop window has no browser chrome: once something was navigated, offer the way back. */
export const BackButton = () => {
  const { t } = useTranslation("common");
  const { key } = useLocation();
  const navigate = useNavigate();

  // "default" is the first screen of the session, with nothing behind it.
  return key === "default" ? null : (
    <button type="button" className="back-button" onClick={() => navigate(-1)}>
      ‹ {t("back")}
    </button>
  );
};
