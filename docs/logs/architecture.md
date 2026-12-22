# 2026-12-22 — AI command-line tool runner

Documented the `ai_cli_*` host commands.

# 2026-12-21 — Grouped sidebar

Documented the four navigation groups, the Inbox count, the pinned Paramètres footer and the quote moving to Today.

# 2026-12-21 — Page crash recovery and scroll position

Documented `RouteErrorBoundary` and `useScrollRestoration` in `AppShell`.

# 2026-11-03 — First-run profile decision

Documented the pre-generator profile choice, legacy detection, and timeout behavior.

# 2026-11-02 — Work profile routes

Documented the restricted work route set and profile-dependent finance registration.

# Architecture log

Back to [Documentation Log](../log.md). Canonical page:
[architecture.md](../architecture.md).

| Date | Change | Canonical pages | Evidence |
|---|---|---|---|
| 2026-12-22 | New route `/reprise` | [architecture.md](../architecture.md) | `ReprisePage.test.tsx` |
| 2026-12-22 | Sidebar entries have icons | `docs/architecture.md` | `src/components/NavIcon.tsx` |
| 2026-12-22 | Route `/gtd-health` | `docs/architecture.md` | `App.tsx` |
| 2026-12-22 | New route `/assistant` | `docs/architecture.md` | `src/App.tsx` |
| 2026-12-22 | The quote of the day only picks French quotes | `docs/architecture.md` | `src/lib/quote-of-the-day.ts` |
| 2026-12-22 | An in-app Back button appears after navigating | `docs/architecture.md` | `BackButton.tsx` |
| 2026-12-09 | Boot flow: after bootstrap the `useHealthSync` hook mounts (never part of bootstrap, 5 s delayed first run, no-op in preview/fallback/work profile) and exposes health sync state and a change signal through the app context. | [architecture.md](../architecture.md), [health-sources.md](../health-sources.md#sync) | `src/app/use-health-sync.ts`, `src/app/use-health-sync.test.tsx` |
| 2026-11-03 | Updated the sync controller, route gate and platform limits to reflect opt-in automatic folder synchronization without debug mode. | [architecture.md](../architecture.md) | `src/lib/sync/gate.ts`, `src/app/use-sync-automation.ts` |
| 2026-11-02 | Bootstrap gains an optional multi-device sync pull (`pullBeforeGenerators`, only with the debug gate open and sync enabled): wait bounded by the 8 s deadline, with the safety backup and later apply pieces held off the writer until bootstrap settles (`beforeWrite`), and no stage label when the gate is closed; `useBootstrap({ runExclusive })`, the sync controller's automatic triggers and the exclusive lane shared with the auto-backup scheduler; merged data reaches mounted GTD / Today / Daily / Pomodoro screens through the external-change channel and a Pomodoro reload key. | [architecture.md](../architecture.md), [multi-device-sync.md](../multi-device-sync.md) | `src/app/bootstrap.ts`, `src/app/use-bootstrap.ts`, `src/app/use-sync-automation.ts`, `src/app/app-context.tsx` |
| 2026-10-27 | Added the `/sync` route (always registered; gate message unless debug mode and `multiDeviceSyncEnabled`), the debug-gated `sync` nav entry (`gate` beside `flag`), the sync controller in `AppProvider` and the Settings sync card; the cloud-sync limitation names the experimental exception. | [architecture.md](../architecture.md), [multi-device-sync.md](../multi-device-sync.md) | `src/App.tsx`, `src/components/AppShell.tsx`, `src/app/app-context.tsx`, `src/pages/SyncPage.test.tsx` |
| 2026-10-26 | Native boundary lists the four `sync_*` folder commands in `sync_folder.rs` (not called by the app yet). | [architecture.md](../architecture.md), [storage-and-backups.md](../storage-and-backups.md) | `src-tauri/src/sync_folder.rs` |
| 2026-10-12 | Removed the `/email-triage` route, the email triage coordinator step from bootstrap (replaced by `useDesktopShell`), and the `emailTriage` repository property | `docs/architecture.md` | `src/App.tsx`, `src/app/app-context.tsx`, `src/lib/storage/repository.ts` |
| 2026-10-08 | Architecture now notes the opt-in loopback LLM bridge listener (the only listening socket) and the extra Tauri commands `llm_bridge_configure` / `llm_bridge_respond` | `docs/architecture.md`, `docs/llm-bridge.md` | `src-tauri/src/llm_bridge.rs` |
| 2026-10-03 | Phase 7 finance forecasting: the local-day-boundary/startup reconciliation pass now also evaluates proactive runout/cash-flow alerts and sends at most one rate-limited OS notification per due alert key when `financeEnabled && financeNotifyRunout`; `/finances` overview route description updated to mention the alerts section | `docs/architecture.md`, `docs/finance.md` | `src/app/use-local-day-reconciliation.ts`, `src/domain/finance/forecast.ts` |
| 2026-10-03 | Broke `AppProvider` up: `bootstrapApplication` + `runOnceWithSettingsMarker` (`bootstrap.ts`), `useBootstrap` (timeout/fallback), `usePulseScheduler`, `useAutoBackupScheduler`; schedulers read settings/Pomodoro through refs and restart only on repository change; context value memoized | `docs/architecture.md` | `src/app/bootstrap.ts`, `use-bootstrap.ts`, `use-pulse-scheduler.ts`, `use-auto-backup-scheduler.ts`, `app-context.tsx`, issue #119 |
| 2026-10-03 | Repository reads are side-effect free: new `AppRepository.reconcileDay(date, now?)` (shared `reconcileGtdDay`) owns recurrence generation, Scheduled promotion, Sunday carryover, and expired-Pomodoro completion; called by bootstrap, the local-day hook, and explicit refreshes. All `getDailyEntry`/`listDailyEntries*` reads decorate once via `decorateDailyEntries`, including `listDailyEntriesInRange` ([#110](https://github.com/didia/trackdidia/issues/110)) | `docs/architecture.md`, `docs/gtd.md`, `docs/daily-routines.md` | `src/lib/gtd/reconcile.ts`, `src/lib/storage/decorate-entries.ts`, `app-context.tsx`, `use-local-day-reconciliation.ts`, `use-gtd.ts` |
| 2026-10-02 | Split email triage persistence into `AppRepository.emailTriage` with a focused store contract and removed repository forwarding methods | `docs/architecture.md`, `docs/email-triage.md` | `email-triage-store.ts`, both repositories and email stores |
| 2026-10-03 | Phase 3 finance screens: `/finances`, `/finances/transactions`, `/finances/import`, `/finances/accounts` under an always-registered `FinanceRoutes` that redirects to `/` while `financeEnabled` is false; `AppShell`'s nav list supports a per-entry `flag` gate; boot sequence seeds the default finance category taxonomy once when the flag is on and the marker is empty | `docs/architecture.md`, `docs/finance.md` | `src/App.tsx`, `src/components/AppShell.tsx`, `src/app/app-context.tsx`, `src/pages/Finance*Page.tsx` |
| 2026-09-30 | New route `/mi-semaine` (`MidWeekReviewPage`) with a nav entry; shared `loadDecoratedWeekEntries` in `src/lib/storage/week-entries.ts` | `docs/architecture.md`, `docs/reviews-and-goals.md` | `App.tsx`, `AppShell.tsx`, `week-entries.ts` |
| 2026-09-22 | Removed the dead legacy free-text coach (`coach-service.ts`, `coach-input.ts`, `CoachCard.tsx`, `AiProvider.generate`, `AiPromptContext`, `OpenRouterProvider.generate`, `CoachMessage`, `_addMonths`); `AppProvider` constructs `CoachPulseService`, not the removed `AiCoachService` | `docs/architecture.md`, `docs/ai-settings-and-privacy.md` | `src/app/app-context.tsx`, `src/lib/ai/coach-pulse-service.ts`, `src/lib/ai/provider.ts`, `src/lib/ai/openrouter-provider.ts` |
| 2026-09-12 | Added `verses.json` (root) and `src/lib/pastor/` (bible-books, verse-catalog, translations, signals, history, local-pick) for the new "Pasteur IA" surface | `docs/architecture.md`, `docs/ai-settings-and-privacy.md` | `verses.json`, `src/lib/pastor/` |
| 2026-09-09 | Email triage reviews persist metadata only (no body); coordinator pagination uses the saved cursor and a per-run page cap; enable/resume reconfigures polling | `docs/email-triage.md`, `docs/storage-and-backups.md`, `docs/architecture.md` | `sync-engine.ts`, `coordinator.ts`, `EmailTriagePage` |
| 2026-09-08 | Yahoo slice: coordinator uses live IMAP adapter on desktop when vault credentials exist | `docs/architecture.md`, `docs/email-triage.md` | `runtime.ts`, `yahoo-adapter.ts`, `yahoo_imap.rs` |
| 2026-09-08 | Email triage coordinator passes live `mutationEnabled` only when evaluation corpus and flags match | `docs/architecture.md`, `docs/email-triage.md` | `coordinator.ts`, `mutation-gate.ts` |
| 2026-09-08 | Microsoft Graph slice: coordinator uses live Graph adapter on desktop when vault credentials exist; Yahoo remains mocked | `docs/architecture.md`, `docs/email-triage.md` | `runtime.ts`, `graph-adapter.ts` |
| 2026-09-08 | Gmail slice: coordinator uses live Gmail adapter on desktop when vault credentials exist; Graph/Yahoo remain mocked | `docs/architecture.md`, `docs/email-triage.md` | `runtime.ts`, `use-email-triage-coordinator.ts` |
| 2026-09-08 | Added `/email-triage` route and post-bootstrap email triage coordinator (disabled by default; browser preview disables polling) | `docs/architecture.md`, `docs/email-triage.md` | `EmailTriagePage`, `use-email-triage-coordinator.ts`, `coordinator.ts` |
| 2026-09-08 | Added `/journal` read-only timeline of daily, weekly, and monthly notes with period/kind/sort filters | `docs/architecture.md` | `JournalPage`, `src/App.tsx` |
| 2026-09-07 | Floating Pomodoro overlay stays visible for the current cycle after completion until idle reset; hidden on `/pomodoro` | `docs/architecture.md`, `docs/recurrences-and-pomodoro.md` | `FloatingPomodoroTimer`, `shouldShowFloatingPomodoro` |
| 2026-09-07 | Boot sequence promotes due Scheduled tasks to Next Actions after generating recurrences; a local-day boundary plus focus/visibility repeats that pass and republishes `calendarDay` | `docs/architecture.md` | `app-context.tsx`, `use-local-day-reconciliation.ts`, `promoteDueScheduledTasks` |
| 2026-09-04 | Boot sequence no longer imports or collapses against a bundled `Tasks.json` | `docs/architecture.md` | `app-context.tsx` |
| 2026-09-02 | User-facing copy lives in `src/locales/fr/*.json` via react-i18next (French-only, accented); screens use `useTranslation`, engines use `t()` | `docs/architecture.md`, `docs/conventions.md` | `src/i18n/index.ts`, `src/locales/fr/`, pages/components, fallbacks, insights |

## Entry template

```text
YYYY-MM-DD | <concise behavior/documentation change> | <canonical docs> | <code, test, issue, or plan evidence>
```
