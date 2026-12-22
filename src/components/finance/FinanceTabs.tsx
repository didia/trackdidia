import { useTranslation } from "react-i18next";
import { NavLink, useLocation } from "react-router-dom";

// Only tabs for screens that exist ship here — see docs/finance.md "Screens".
const mainTabs = [
  { to: "/finances", labelKey: "tabs.overview", end: true },
  { to: "/finances/transactions", labelKey: "tabs.transactions", end: false },
  { to: "/finances/budget", labelKey: "tabs.budget", end: false },
  { to: "/finances/reports", labelKey: "tabs.reports", end: false },
] as const;

/** Screens used now and then, folded under "Gérer". */
const manageTabs = [
  { to: "/finances/import", labelKey: "tabs.import", end: false },
  { to: "/finances/accounts", labelKey: "tabs.accounts", end: false },
  { to: "/finances/review", labelKey: "tabs.review", end: false },
  { to: "/finances/rules", labelKey: "tabs.rules", end: false },
  { to: "/finances/categories", labelKey: "tabs.categories", end: false },
] as const;

export const FinanceTabs = () => {
  const { t } = useTranslation("finance");
  const { pathname } = useLocation();
  const managing = manageTabs.find((tab) => pathname.startsWith(tab.to));

  const renderTab = (tab: (typeof mainTabs)[number] | (typeof manageTabs)[number]) => (
    <NavLink
      key={tab.to}
      to={tab.to}
      end={tab.end}
      className={({ isActive }) => `tabs__link${isActive ? " tabs__link--active" : ""}`}
    >
      {t(tab.labelKey)}
    </NavLink>
  );

  return (
    <nav className="tabs" aria-label={t("tabs.label")}>
      {mainTabs.map(renderTab)}
      {/* Keyed on the path so the menu closes once a screen is picked. */}
      <details key={pathname} className="tabs__more">
        <summary className={`tabs__link${managing ? " tabs__link--active" : ""}`}>
          {managing ? t("tabs.manageCurrent", { tab: t(managing.labelKey) }) : t("tabs.manage")}
        </summary>
        <div className="tabs__menu">{manageTabs.map(renderTab)}</div>
      </details>
    </nav>
  );
};
