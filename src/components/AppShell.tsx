import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { useAppContext } from "../app/app-context";
import { ToastProvider } from "../app/toast";
import { useScrollRestoration } from "../app/use-scroll-restoration";
import { isSyncPageEnabled } from "../lib/sync/gate";
import { shouldRenderFloatingPomodoro } from "../lib/pomodoro/floating-visibility";
import { getQuoteOfTheDay } from "../lib/quote-of-the-day";
import { FloatingPomodoroTimer } from "./FloatingPomodoroTimer";
import { RouteErrorBoundary } from "./RouteErrorBoundary";
import { SyncStatusChip } from "./sync/SyncStatusChip";

const navigation = [
  { to: "/", labelKey: "today", end: true },
  { to: "/routine-matin", labelKey: "morningRoutine" },
  { to: "/fermeture-soir", labelKey: "eveningClose" },
  { to: "/semaine", labelKey: "week" },
  { to: "/mi-semaine", labelKey: "midWeek" },
  { to: "/mois", labelKey: "month" },
  { to: "/objectifs-annuels", labelKey: "annualGoals" },
  { to: "/historique", labelKey: "dailyHistory" },
  { to: "/journal", labelKey: "journal" },
  { to: "/inbox", labelKey: "gtdInbox" },
  { to: "/next-actions", labelKey: "nextActions" },
  { to: "/projects", labelKey: "projects" },
  { to: "/pomodoro", labelKey: "pomodoro" },
  { to: "/temps", labelKey: "timeAllocation" },
  { to: "/recurrences", labelKey: "recurrences" },
  { to: "/finances", labelKey: "finances", flag: "financeEnabled" },
  { to: "/references", labelKey: "references" },
  { to: "/scheduled", labelKey: "scheduled" },
  { to: "/waiting-for", labelKey: "waitingFor" },
  { to: "/someday-maybe", labelKey: "somedayMaybe" },
  { to: "/sync", labelKey: "sync", gate: "sync" },
  { to: "/parametres", labelKey: "settings" },
] as const;

export const AppShell = () => {
  const { t } = useTranslation("nav");
  const { t: tCommon } = useTranslation("common");
  const { pomodoro, settings, debugEnabled, deviceProfile } = useAppContext();
  const { pathname } = useLocation();
  useScrollRestoration();
  const hasActivePomodoroSession = Boolean(pomodoro.state.activeSession);
  const [idleNowMs, setIdleNowMs] = useState<number>(() => Date.now());

  // Keeps the content padding in sync with FloatingPomodoroTimer's own idle tick, so the
  // reserved bottom space disappears at the same 25-minute idle reset as the overlay itself.
  useEffect(() => {
    if (hasActivePomodoroSession) {
      return;
    }
    setIdleNowMs(Date.now());
    const intervalId = window.setInterval(() => setIdleNowMs(Date.now()), 30_000);
    return () => window.clearInterval(intervalId);
  }, [hasActivePomodoroSession]);

  const hasFloatingPomodoro = shouldRenderFloatingPomodoro(
    pomodoro.state,
    pomodoro.sessions,
    pathname,
    new Date(idleNowMs).toISOString(),
  );
  const quoteOfTheDay = getQuoteOfTheDay();

  return (
    <ToastProvider>
      <div className="layout">
        <aside className="sidebar">
          <div className="brand-block">
            <p className="eyebrow">{tCommon("brand")}</p>
            <p className="brand-quote">{quoteOfTheDay.quote}</p>
            <p className="sidebar__copy">{t("authorPrefix", { author: quoteOfTheDay.author })}</p>
            <SyncStatusChip />
          </div>

          <nav className="nav">
            {navigation
              .filter(
                (item) =>
                  deviceProfile === "personal" ||
                  [
                    "/inbox",
                    "/next-actions",
                    "/projects",
                    "/pomodoro",
                    "/temps",
                    "/recurrences",
                    "/references",
                    "/scheduled",
                    "/waiting-for",
                    "/someday-maybe",
                    "/sync",
                    "/parametres",
                  ].includes(item.to),
              )
              .filter((item) => !("flag" in item) || settings[item.flag])
              // The experimental sync page is listed only with debug mode AND sync enabled.
              .filter((item) => !("gate" in item) || isSyncPageEnabled(debugEnabled, settings))
              .map((item) => (
                <NavLink
                  key={item.to}
                  end={"end" in item ? item.end : undefined}
                  to={item.to}
                  className={({ isActive }) => `nav__link${isActive ? " nav__link--active" : ""}`}
                >
                  {t(item.labelKey)}
                </NavLink>
              ))}
          </nav>
        </aside>

        <main className={`content${hasFloatingPomodoro ? " content--with-floating-pomodoro" : ""}`}>
          <RouteErrorBoundary key={pathname}>
            <Outlet />
          </RouteErrorBoundary>
        </main>

        <FloatingPomodoroTimer />
      </div>
    </ToastProvider>
  );
};
