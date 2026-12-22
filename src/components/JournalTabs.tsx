import { useTranslation } from "react-i18next";
import { NavLink } from "react-router-dom";

/** Journal and daily history are two views of the same days; these move between them. */
export const JournalTabs = () => {
  const { t } = useTranslation("nav");
  return (
    <nav className="tabs" aria-label={t("journalViews")}>
      {(
        [
          { to: "/journal", labelKey: "journalRead" },
          { to: "/historique", labelKey: "journalDay" },
        ] as const
      ).map((tab) => (
        <NavLink
          key={tab.to}
          to={tab.to}
          className={({ isActive }) => `tabs__link${isActive ? " tabs__link--active" : ""}`}
        >
          {t(tab.labelKey)}
        </NavLink>
      ))}
    </nav>
  );
};
