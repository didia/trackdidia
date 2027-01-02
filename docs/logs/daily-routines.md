# Daily routines log

Back to [Documentation Log](../log.md). Canonical page:
[daily-routines.md](../daily-routines.md).

| Date | Change | Canonical pages | Evidence |
|---|---|---|---|
| 2027-01-02 | The principle editor names the commitments that keep asking a principle, checked or not | [daily-routines.md](../daily-routines.md#editing-the-principles-and-metrics) | `ListEditor.test.tsx`, `commitments.test.ts` |
| 2026-12-31 | Commitments of the day on Today, "Sans objet" answers, tomorrow's priorities in the evening | [commitments.md](../commitments.md) | `commitments.test.tsx`, `daily-entry.test.ts` |
| 2026-12-22 | Today plans the day into free time, keeps a quarter free and starts a Pomodoro in one tap; the assistant may propose the order | [daily-routines.md](../daily-routines.md#day-plan) | `day-plan.test.ts`, `use-morning-run.test.ts`, `day-tools.test.ts` |
| 2026-12-22 | change | `daily-routines` | A 14-day trend beside every metric and principle field (`RecentTrend`) |
| 2026-12-22 | The prepared evening suggests principle answers with their reason; one tap stores them | [daily-routines.md](../daily-routines.md#prepared-evening) | `principle-evidence.test.ts`, `EveningClosurePage.prepared.test.tsx` |
| 2026-12-22 | change | `daily-routines` | Principles and metrics can be added, renamed, reordered and left untracked, one list per year (`definitions.ts`, `ListEditor`, `yearLists`) |
| 2026-12-22 | change | `daily-routines` | One Journal area: single sidebar entry, calendar in both views (`AppShell`, `JournalPage`) |
| 2026-12-22 | Prepared evening (off by default): known facts folded, what is missing, what stays open, a tomorrow focus offered on tap. | [daily-routines.md](../daily-routines.md#prepared-evening) | `src/domain/assistant/evening-prep.ts`, `src/pages/EveningClosurePage.prepared.test.tsx` |
| 2026-12-22 | Principles can be renamed, reordered and left untracked | `docs/daily-routines.md` | `src/domain/definitions.ts` |
| 2026-12-22 | The daily quote can be starred | `docs/daily-routines.md` | `src/lib/quote-of-the-day.ts` |
| 2026-12-22 | The closing recap says which priorities were done | `docs/daily-routines.md` | `src/components/DayRecap.tsx` |
| 2026-12-22 | Priorities prepared for a day to come show on that day without replacing today's | `docs/daily-routines.md` | `lib/assistant/day-actions.ts`, `day-tools.test.ts` |
| 2026-12-22 | Journal and history are linked by tabs | `docs/daily-routines.md` | `src/components/JournalTabs.tsx` |
| 2026-12-22 | The top of Today changes with the time of day | `docs/daily-routines.md` | `src/components/DayMoment.tsx` |
| 2026-12-22 | The top of Today changes with the time of day | `docs/daily-routines.md` | `src/components/DayMoment.tsx` |
| 2026-12-22 | Today lists the setup steps until done or dismissed | `docs/daily-routines.md` | `src/components/GettingStartedCard.tsx` |
| 2026-12-22 | Today can say one observation about your principles | `docs/daily-routines.md` | `src/domain/daily-truth.ts` |
| 2026-12-22 | Writing the night reflection ticks "Rétro journalier" when unanswered | `docs/daily-routines.md` | `daily-entry.ts` |
| 2026-12-22 | Saves of the day send only the fields changed on screen, so a value written by someone else in another field survives | `docs/daily-routines.md` | `field-patch.ts`, `use-daily-entry.ts`, `HistoryPage.tsx` |
| 2026-12-22 | Journal opens on recent entries, searches all text and recalls the same day a year earlier | `docs/daily-routines.md` | `JournalPage.tsx`, `journal-feed.ts` |
| 2026-12-21 | Today folds the off-hour note to one line and merges the Pomodoro and GTD cards | `docs/daily-routines.md` | `TodayPage.tsx` |
| 2026-12-21 | "Finaliser hier" waits until the app holds a day up to yesterday, so first launch starts on today | `docs/daily-routines.md` | `PreviousDayReviewCard.tsx` |
| 2026-12-22 | Closing the day shows a recap | `docs/daily-routines.md` | `DayRecap.tsx`, `EveningClosurePage.tsx` |
| 2026-12-22 | History is a calendar coloured by discipline | `docs/daily-routines.md` | `HistoryCalendar.tsx` |
| 2026-12-22 | New Principes page: 28 days per principle | `docs/daily-routines.md`, `docs/architecture.md` | `PrinciplesPage.tsx` |
| 2026-12-22 | Today takes up to three priorities for the day | `docs/daily-routines.md` | `TodayTasksCard.tsx`, `settings.ts` |
| 2026-12-21 | The morning routine quotes what last evening set for tomorrow | `docs/daily-routines.md` | `MorningRoutinePage.tsx` |
| 2026-12-21 | Evening closure folds already-answered principles, shows progress and uses a compact grid | `docs/daily-routines.md` | `EveningClosurePage.tsx`, `styles.css` |
| 2026-12-21 | Morning opens on today's intention; finishing yesterday comes after it | `docs/daily-routines.md` | `MorningRoutinePage.tsx` |
| 2026-12-21 | Today lists overdue and today's tasks first, its main button follows the day, and open days show answered principles instead of a discipline score | `docs/daily-routines.md` | `today-tasks.ts`, `TodayTasksCard.tsx`, `TodayPage.tsx`, `EntrySummaryStrip.tsx` |
| 2026-12-21 | Today shows the quote of the day as one line under the date (it left the sidebar) | `docs/architecture.md` | `TodayPage.tsx`, `AppShell.tsx` |
| 2026-12-21 | The summary strip's third figure is labelled "Rythme des tâches" (it measures weekly pace, not the share completed) | `docs/daily-routines.md` | `src/locales/fr/today.json` |
| 2026-12-21 | History autosaves metric, principle and status edits (600 ms after the last change, and before switching day or leaving), so changing the date no longer drops them | `docs/daily-routines.md` | `HistoryPage.tsx`, `HistoryPage.test.tsx` |
| 2026-12-10 | Today and History offer "Remplir ma journée" for the day shown, opening time allocation | `docs/daily-routines.md`, `docs/time-allocation.md` | `TodayPage.test.tsx`, `HistoryPage.test.tsx` |
| 2026-12-09 | Steps, calorie expenditure and sleep quality can be suggested from Oura / Google Health, with the source (and any disagreement) written under the field; typed values still win | `docs/daily-routines.md`, `docs/health-sources.md` | `src/domain/health-suggestions.ts`, `MetricGrid.tsx`, `health-suggestions.page.test.tsx` |
| 2026-10-06 | Today, morning and evening notes stack full width in larger auto-growing fields (evening reflection and tomorrow's focus no longer share a row) | `docs/conventions.md` | `TodayPage.tsx`, `MorningRoutinePage.tsx`, `EveningClosurePage.tsx` |
| 2026-10-03 | Daily entry reads (`getDailyEntry`, `listDailyEntries*`, now including `listDailyEntriesInRange`) are decorated once and purely by the repository; `useDailyEntry`/History no longer re-apply stats to repository entries ([#110](https://github.com/didia/trackdidia/issues/110)) | `docs/daily-routines.md`, `docs/architecture.md` | `src/lib/storage/decorate-entries.ts`, `use-daily-entry.ts`, `HistoryPage.tsx` |
| 2026-10-03 | Renamed principle label `respectDeVieCommeJesus` from « Respect de vie comme Jésus » to « Aucune violation de mes principes » | `docs/daily-routines.md` | `src/locales/fr/principles.json` |
| 2026-09-30 | Wednesday Today prompt now links to `/mi-semaine` instead of `/semaine?date=` | `docs/daily-routines.md`, `docs/reviews-and-goals.md` | `TodayPage`, `TodayPage.test.tsx` |
| 2026-09-20 | Wednesday Today prompt opens the current week as a mid-week check | `docs/daily-routines.md`, `docs/reviews-and-goals.md` | `TodayPage`, `isWednesday` |
| 2026-09-20 | Sunday and first-Saturday Today prompts link to the previous week and previous month | `docs/daily-routines.md`, `docs/reviews-and-goals.md` | `TodayPage`, `getDefaultWeeklyReviewWeekStart`, `getDefaultMonthlyReviewMonthKey` |
| 2026-09-14 | Morning intention carry-forward is today-only, preserves `updatedAt`, and overlays the effective entry into Today coach snapshots | `docs/daily-routines.md` | `useDailyEntry`, `resolveDailySnapshotInputs`, `TodayPage` |
| 2026-09-14 | An empty morning intention is prefilled from yesterday's tomorrow focus on load, without persisting a row | `docs/daily-routines.md` | `prefillMorningIntentionFromYesterday`, `useDailyEntry` |
| 2026-09-14 | Today morning coaching can run with no data for the day, using yesterday's saved entry (especially `tomorrowFocus`) | `docs/daily-routines.md`, `docs/ai-settings-and-privacy.md` | `pulse-engine.ts`, `daily-snapshot.ts` |
| 2026-09-12 | Today can show an optional "Pasteur IA" verse-of-the-day card above the coach panel, flag-gated by `aiPastorEnabled` (off by default) | `docs/daily-routines.md`, `docs/ai-settings-and-privacy.md` | `TodayPage.tsx`, `PastorVerseCard.tsx` |
| 2026-09-08 | Evening close coach auto-loads on page open (hash-check) only; in-page metric/principle/journal edits no longer retrigger a pulse | `docs/daily-routines.md`, `docs/ai-settings-and-privacy.md` | `EveningClosurePage` |
| 2026-09-08 | Journal range listing stays read-only (no per-row decoration), keeps filters mounted after first load, and prompts when a custom range is incomplete | `docs/daily-routines.md` | `listDailyEntriesInRange`, `JournalPage` |
| 2026-09-08 | Added `/journal` to consult daily, weekly, and monthly notes in one filtered timeline; History accepts `?date=` | `docs/daily-routines.md` | `JournalPage`, `journal-feed.ts`, `HistoryPage` |
| 2026-09-04 | Morning routine captures today's sleep quality and pushups; both remain editable on evening closure | `docs/daily-routines.md` | `morningMetricKeys`, `MorningRoutinePage` |
| 2026-09-02 | Daily journal saves serialize through `useDailyEntry`; Pomodoro manual refresh shows loading and failure; inactive assigned projects are labeled in selectors | `docs/daily-routines.md`, `docs/conventions.md`, `docs/recurrences-and-pomodoro.md`, `docs/gtd.md` | `useDailyEntry`, `usePomodoroController`, `projectAssignmentLabel` |
| 2026-08-31 | Morning anchors list trimmed to six principles in ritual order | `docs/daily-routines.md` | `morningPrincipleKeys`, `PrincipleChecklist` |
| 2026-08-29 | Added a "Finaliser hier" card on `/routine-matin` that shows only yesterday's still-missing manual metrics, unanswered principles, and empty night reflection, saved via one button and hidden by `AppSettings.previousDayReviewDoneDate` | `docs/daily-routines.md` | `src/domain/daily-entry.ts` (`findMissingMetricKeys`, `findUnansweredPrincipleKeys`), `src/components/PreviousDayReviewCard.tsx`, `src/pages/MorningRoutinePage.tsx` |

## Entry template

```text
YYYY-MM-DD | <concise behavior/documentation change> | <canonical docs> | <code, test, issue, or plan evidence>
```
