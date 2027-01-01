import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AppProvider, useAppContext } from "./app/app-context";
import { AppShell } from "./components/AppShell";
import { AnnualGoalsPage } from "./pages/AnnualGoalsPage";
import { AssistantPage } from "./pages/AssistantPage";
import { EveningClosurePage } from "./pages/EveningClosurePage";
import { ReprisePage } from "./pages/ReprisePage";
import { FinanceAccountsPage } from "./pages/FinanceAccountsPage";
import { FinanceBudgetPage } from "./pages/FinanceBudgetPage";
import { FinanceCategoriesPage } from "./pages/FinanceCategoriesPage";
import { FinanceImportPage } from "./pages/FinanceImportPage";
import { FinanceOverviewPage } from "./pages/FinanceOverviewPage";
import { FinanceReportsPage } from "./pages/FinanceReportsPage";
import { FinanceReviewPage } from "./pages/FinanceReviewPage";
import { FinanceRulesPage } from "./pages/FinanceRulesPage";
import { FinanceTransactionsPage } from "./pages/FinanceTransactionsPage";
import { HistoryPage } from "./pages/HistoryPage";
import { GtdHealthPage } from "./pages/GtdHealthPage";
import { InboxPage } from "./pages/InboxPage";
import { JournalPage } from "./pages/JournalPage";
import { MonthlyReviewPage } from "./pages/MonthlyReviewPage";
import { MorningRoutinePage } from "./pages/MorningRoutinePage";
import { NextActionsPage } from "./pages/NextActionsPage";
import { PomodoroPage } from "./pages/PomodoroPage";
import { PrinciplesPage } from "./pages/PrinciplesPage";
import { ProjectsPage } from "./pages/ProjectsPage";
import { RecurrencesPage } from "./pages/RecurrencesPage";
import { ReferencesPage } from "./pages/ReferencesPage";
import { ScheduledPage } from "./pages/ScheduledPage";
import { SettingsPage } from "./pages/SettingsPage";
import { CompletedPage } from "./pages/CompletedPage";
import { SomedayMaybePage } from "./pages/SomedayMaybePage";
import { SyncPage } from "./pages/SyncPage";
import { TimeAllocationPage } from "./pages/TimeAllocationPage";
import { MidWeekReviewPage } from "./pages/MidWeekReviewPage";
import { TodayPage } from "./pages/TodayPage";
import { WaitingForPage } from "./pages/WaitingForPage";
import { WeightPage } from "./pages/WeightPage";
import { YearPlanPage } from "./pages/YearPlanPage";
import { YearReviewPage } from "./pages/YearReviewPage";
import { WeeklyReviewPage } from "./pages/WeeklyReviewPage";

/** `/finances*` stays registered but redirects to `/` while the feature flag is off. */
export const FinanceRoutes = () => {
  const { settings } = useAppContext();

  if (!settings.financeEnabled) {
    return <Navigate to="/" replace />;
  }

  return (
    <Routes>
      <Route index element={<FinanceOverviewPage />} />
      <Route path="transactions" element={<FinanceTransactionsPage />} />
      <Route path="budget" element={<FinanceBudgetPage />} />
      <Route path="reports" element={<FinanceReportsPage />} />
      <Route path="import" element={<FinanceImportPage />} />
      <Route path="accounts" element={<FinanceAccountsPage />} />
      <Route path="review" element={<FinanceReviewPage />} />
      <Route path="rules" element={<FinanceRulesPage />} />
      <Route path="categories" element={<FinanceCategoriesPage />} />
    </Routes>
  );
};

export const AppRoutes = () => {
  const { deviceProfile } = useAppContext();
  const personal = deviceProfile === "personal";
  return (
    <Routes>
      <Route path="/" element={<AppShell />}>
        <Route index element={personal ? <TodayPage /> : <NextActionsPage />} />
        {personal && (
          <>
            <Route path="routine-matin" element={<MorningRoutinePage />} />
            <Route path="fermeture-soir" element={<EveningClosurePage />} />
            <Route path="reprise" element={<ReprisePage />} />
            <Route path="semaine" element={<WeeklyReviewPage />} />
            <Route path="mi-semaine" element={<MidWeekReviewPage />} />
            <Route path="mois" element={<MonthlyReviewPage />} />
            <Route path="objectifs-annuels/:goalId?" element={<AnnualGoalsPage />} />
            <Route path="historique" element={<HistoryPage />} />
            <Route path="principes" element={<PrinciplesPage />} />
            <Route path="poids" element={<WeightPage />} />
            <Route path="plan" element={<YearPlanPage />} />
            <Route path="annee" element={<YearReviewPage />} />
            <Route path="journal" element={<JournalPage />} />
            <Route path="assistant" element={<AssistantPage />} />
          </>
        )}
        <Route path="inbox" element={<InboxPage />} />
        <Route path="next-actions" element={<NextActionsPage />} />
        <Route path="projects" element={<ProjectsPage />} />
        <Route path="projects/:projectId" element={<ProjectsPage />} />
        <Route path="pomodoro" element={<PomodoroPage />} />
        <Route path="temps" element={<TimeAllocationPage />} />
        <Route path="recurrences" element={<RecurrencesPage />} />
        <Route path="references" element={<ReferencesPage />} />
        <Route path="scheduled" element={<ScheduledPage />} />
        <Route path="waiting-for" element={<WaitingForPage />} />
        <Route path="someday-maybe" element={<SomedayMaybePage />} />
        <Route path="terminees" element={<CompletedPage />} />
        <Route path="gtd-health" element={<GtdHealthPage />} />
        {personal && (
          <Route path="waiting-someday" element={<Navigate to="/waiting-for" replace />} />
        )}
        {personal && <Route path="finances/*" element={<FinanceRoutes />} />}
        <Route path="sync" element={<SyncPage />} />
        <Route path="parametres" element={<SettingsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
};

export const App = () => (
  <BrowserRouter>
    <AppProvider>
      <AppRoutes />
    </AppProvider>
  </BrowserRouter>
);
