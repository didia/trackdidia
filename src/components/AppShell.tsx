import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useAppContext } from "../app/app-context";
import { DESKTOP_FOCUS_EVENT, onDesktopEvent } from "../lib/desktop-menu";
import { TrayTimer } from "./TrayTimer";
import { ToastProvider } from "../app/toast";
import { useFocusTarget } from "../app/use-focus-target";
import { useAssistantCount } from "../app/use-assistant-count";
import { useInboxCount } from "../app/use-inbox-count";
import { useScrollRestoration } from "../app/use-scroll-restoration";
import { isSyncPageEnabled } from "../lib/sync/gate";
import { shouldRenderFloatingPomodoro } from "../lib/pomodoro/floating-visibility";
import { BackButton } from "./BackButton";
import { DesktopTray } from "./DesktopTray";
import { AbsenceReminder, RepriseRedirect } from "./Engagement";
import { LoopNotice } from "./LoopNotice";
import { FloatingPomodoroTimer } from "./FloatingPomodoroTimer";
import { NavIcon } from "./NavIcon";
import { QuickCapture } from "./QuickCapture";
import { ReturnToReviewBar } from "./ReturnToReviewBar";
import { RouteErrorBoundary } from "./RouteErrorBoundary";
import { SyncStatusChip } from "./sync/SyncStatusChip";

type NavGroup = "today" | "tasks" | "reviews" | "life" | "more";

const navigation = [
  { to: "/", labelKey: "today", end: true, group: "today" },
  { to: "/routine-matin", labelKey: "morningRoutine", group: "today" },
  { to: "/fermeture-soir", labelKey: "eveningClose", group: "today" },
  { to: "/pomodoro", labelKey: "pomodoro", group: "today" },
  { to: "/temps", labelKey: "timeAllocation", group: "today" },
  { to: "/assistant", labelKey: "assistant", group: "today", badge: "assistant" },
  { to: "/inbox", labelKey: "gtdInbox", group: "tasks", badge: "inbox" },
  { to: "/next-actions", labelKey: "nextActions", group: "tasks" },
  { to: "/scheduled", labelKey: "scheduled", group: "tasks" },
  { to: "/projects", labelKey: "projects", group: "tasks" },
  { to: "/waiting-for", labelKey: "waitingFor", group: "tasks" },
  { to: "/someday-maybe", labelKey: "somedayMaybe", group: "tasks" },
  { to: "/recurrences", labelKey: "recurrences", group: "tasks" },
  { to: "/references", labelKey: "references", group: "tasks" },
  { to: "/terminees", labelKey: "completed", group: "tasks" },
  { to: "/gtd-health", labelKey: "gtdHealth", group: "tasks" },
  { to: "/semaine", labelKey: "week", group: "reviews" },
  { to: "/mi-semaine", labelKey: "midWeek", group: "reviews" },
  { to: "/mois", labelKey: "month", group: "reviews" },
  { to: "/annee", labelKey: "year", group: "reviews" },
  { to: "/plan", labelKey: "yearPlan", group: "life" },
  { to: "/objectifs-annuels", labelKey: "annualGoals", group: "life" },
  { to: "/principes", labelKey: "principles", group: "life" },
  { to: "/poids", labelKey: "weight", group: "life" },
  // The reading view and the day view (`/historique`) are one area with one entry.
  { to: "/journal", labelKey: "journal", group: "life", alsoActiveOn: "/historique" },
  { to: "/finances", labelKey: "finances", flag: "financeEnabled", group: "more" },
  { to: "/sync", labelKey: "sync", gate: "sync", group: "more" },
] as const;

type NavItem = {
  to: string;
  labelKey: (typeof navigation)[number]["labelKey"] | "settings";
  end?: boolean;
  badge?: string;
  alsoActiveOn?: string;
};

const settingsLink: NavItem = { to: "/parametres", labelKey: "settings" };

const navGroups: NavGroup[] = ["today", "tasks", "reviews", "life", "more"];

/** Routes the work profile keeps; everything else is personal. */
const workRoutes: readonly string[] = [
  "/inbox",
  "/next-actions",
  "/projects",
  "/pomodoro",
  "/temps",
  "/recurrences",
  "/references",
  "/terminees",
  "/scheduled",
  "/waiting-for",
  "/someday-maybe",
  "/gtd-health",
  "/sync",
  "/parametres",
];

export const AppShell = () => {
  const { t } = useTranslation("nav");
  const { t: tCommon } = useTranslation("common");
  const { pomodoro, settings, debugEnabled, deviceProfile } = useAppContext();
  const { pathname } = useLocation();
  useScrollRestoration();
  useFocusTarget();
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  useEffect(() => onDesktopEvent(DESKTOP_FOCUS_EVENT, () => navigateRef.current("/pomodoro")), []);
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
  const inboxCount = useInboxCount();
  const assistantCount = useAssistantCount();

  const visibleItems = navigation
    .filter((item) => deviceProfile === "personal" || workRoutes.includes(item.to))
    .filter((item) => !("flag" in item) || settings[item.flag])
    // The experimental sync page is listed only with debug mode AND sync enabled.
    .filter((item) => !("gate" in item) || isSyncPageEnabled(debugEnabled, settings));

  const renderLink = (item: NavItem) => {
    const count =
      item.badge === "inbox" ? inboxCount : item.badge === "assistant" ? assistantCount : 0;
    const label = t(item.labelKey);
    const content = (
      <>
        <NavIcon name={item.labelKey} />
        <span>{label}</span>
        {count > 0 ? (
          <span className="nav__count" aria-hidden="true">
            {count}
          </span>
        ) : null}
      </>
    );
    // `NavLink` marks only its own route, so the area's other route is marked here.
    if (pathname === item.alsoActiveOn) {
      return (
        <Link
          key={item.to}
          to={item.to}
          aria-current="page"
          className="nav__link nav__link--active"
        >
          {content}
        </Link>
      );
    }
    return (
      <NavLink
        key={item.to}
        end={item.end}
        to={item.to}
        aria-label={count > 0 ? t("countLabel", { label, count }) : undefined}
        className={({ isActive }) => `nav__link${isActive ? " nav__link--active" : ""}`}
      >
        {content}
      </NavLink>
    );
  };

  return (
    <ToastProvider>
      <div className="layout">
        <aside className="sidebar">
          <div className="brand-block">
            <p className="brand-name">{tCommon("brand")}</p>
            <SyncStatusChip />
          </div>

          {settings.runInTray ? <TrayTimer /> : null}

          <QuickCapture
            pages={[...visibleItems, settingsLink].map((item) => ({
              to: item.to,
              label: t(item.labelKey),
            }))}
          />

          <nav className="nav" aria-label={t("navLabel")}>
            {navGroups.map((group) => {
              const items = visibleItems.filter((item) => item.group === group);
              if (items.length === 0) {
                return null;
              }
              return (
                <div key={group} className="nav__group">
                  {group === "more" ? null : <p className="nav__heading">{t(`group.${group}`)}</p>}
                  {items.map(renderLink)}
                </div>
              );
            })}
          </nav>

          <div className="nav__footer">{renderLink(settingsLink)}</div>
        </aside>

        <main className={`content${hasFloatingPomodoro ? " content--with-floating-pomodoro" : ""}`}>
          <BackButton />
          <ReturnToReviewBar />
          <RouteErrorBoundary key={pathname}>
            <Outlet />
          </RouteErrorBoundary>
        </main>

        <FloatingPomodoroTimer />
        <DesktopTray />
        <LoopNotice />
        <RepriseRedirect />
        <AbsenceReminder />
      </div>
    </ToastProvider>
  );
};
