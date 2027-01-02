# Architecture

See also: [changelog](logs/architecture.md).

TrackDidia is a single-user, local-first desktop application for running a personal
daily operating system. Its major loops are:

1. Capture and execute work through GTD and Pomodoro.
2. Open and close each day with an intention, metrics, and principles.
3. Review the week and month.
4. Connect daily/weekly evidence to annual goals.

There is no cloud server, user account system, or cloud database in the current product.
The optional outbound network calls are the OpenRouter coach and the other opt-in
integrations. The one listening socket is the opt-in, loopback-only [LLM bridge](llm-bridge.md)
(off by default).

## Technology stack

| Layer | Technology |
|---|---|
| UI | React 18 + TypeScript 5.6 (strict) |
| Routing | React Router 6 |
| Web tooling | Vite 5 |
| Desktop host | Tauri 2 + Rust |
| Durable storage | SQLite through a custom single-connection sqlx pool (`src-tauri/src/db.rs`), exposed to the frontend as the `db_connect`/`db_execute`/`db_select` Tauri commands |
| Native notifications | `@tauri-apps/plugin-notification` |
| Tests | Vitest 2 + Testing Library + jsdom |
| Copy | i18next + react-i18next, French-only, one JSON namespace per file under `src/locales/fr/` |
| Optional AI | OpenRouter chat-completions-compatible endpoint |

Styling is custom CSS in `src/styles.css` plus the finance module's scoped
`src/styles-finance.css`; there is no component
framework or external state-management library.

## Repository layout

```text
/
  AGENTS.md
  docs/                         canonical documentation
  README.md                     short developer entry point
  PRD.md                        roadmap/history, not current truth
  quotes.json                   local quote-of-the-day catalog
  verses.json                   curated Bible verse catalog ("Pasteur IA")
  src/
    App.tsx                     route table
    main.tsx                    React entry point
    i18n/                       i18next init and typed namespaces
    locales/fr/                 French UI copy (one JSON file per namespace)
    pages/                      route-level screens
    components/                 reusable UI and task cards
    app/                        provider and orchestration hooks
    domain/                     types and pure business calculations
    lib/
      ai/                       coach input/service/OpenRouter provider
      gtd/                      task filtering, lifecycle events, import
      pastor/                   verse catalog, history, and local pick for "Pasteur IA"
      pomodoro/                 timer state and sound/notification support
      recurring/                recurrence rules and previews
      storage/                  repository API, memory and SQLite adapters
      sync/                     experimental multi-device sync: registry, merge/apply, engine, bundle format, folder transport, enable flow
  src-tauri/
    src/main.rs                 native app and storage-path command
    src/db.rs                   single-connection sqlx pool and db_connect/db_execute/db_select commands
    capabilities/default.json   core/notification permissions
    tauri.conf.json             window/build/bundle configuration
```

## Runtime composition

`src/main.tsx` initializes i18next (French-only), installs debug instrumentation,
and mounts `App`. All user-facing copy lives in `src/locales/fr/*.json`. React
screens use `useTranslation`; non-React user-facing strings use `t()` from
`src/i18n`. Runtime language stays French; `AppSettings.language` remains `"fr"`.
There is no language switcher.

`App` wraps all routes in `AppProvider`. The provider constructs the runtime
services shared by the pages:

- an `AppRepository`,
- `AppSettings`,
- `CoachPulseService`,
- the global Pomodoro controller,
- debug state,
- the browser-preview flag,
- the opt-in multi-device sync controller (`sync`, from `useMultiDeviceSync`), which starts automatic synchronization when enabled.

The application uses React hooks and this context instead of a global store.

`AppShell` owns the persistent navigation (each entry has a `NavIcon`), renders a deterministic quote of the day
from the French entries of `quotes.json` (local-date hash with a built-in fallback), and mounts the
floating Pomodoro timer while a session is running or paused, or while the current
cycle is still idle after a recent completion. The overlay hides on `/pomodoro`,
where the full timer controls already live, and after the usual 25-minute idle
cycle reset.

```text
React page
  -> orchestration hook / AppContext
  -> AppRepository
       -> TauriSqliteRepository (desktop)
       -> MemoryRepository (browser preview or startup fallback)
  -> pure domain/engine functions
```

## Route catalog

The stored work profile restricts the route set and Settings independently of the sync gate; see [Work shell and jobs](multi-device-sync.md#work-profile-guards-and-shell). Its index opens Next Actions and unknown routes redirect there.

All routes render under `AppShell`, which supplies the sidebar and the floating Pomodoro
timer. The sidebar lists the links in four groups, Aujourd'hui (Today, morning and evening
routines, Pomodoro, Mon temps), Tâches (Inbox, Next Actions, Scheduled, Projects, Waiting For,
Someday / Maybe, Récurrences, References), Revues (week, mid-week, month) and Vie (annual goals,
history, journal), then Finances and the experimental Synchronisation, with Paramètres pinned in
a footer. The Inbox link carries a count of active inbox tasks (`useInboxCount`, refreshed on
day change, page change and LLM-bridge writes, with the number in its accessible name). The daily
quote is no longer in the sidebar: Today shows it as one line under the date. The sidebar's nav list is normally static, but a nav
entry can carry a `flag` naming an `AppSettings` boolean; `AppShell` reads
`settings` from `useAppContext()` and filters that entry out when the flag is
false. `finances` (`/finances`) is the first such conditional entry, gated on
`settings.financeEnabled`. The `sync` entry (`/sync`) carries a `gate` instead: it is
listed only when `isSyncPageEnabled(debugEnabled, settings)` (`multiDeviceSyncEnabled`; see [Multi-device sync](multi-device-sync.md#the-gate)).

`AppShell` also wraps the routed page in `RouteErrorBoundary`, keyed by the path. A page that
throws shows a recovery card (retry, back to Today, technical details) while the sidebar
stays usable; opening another page clears it, and the error is logged under `app.routeError`.
`useScrollRestoration` (`src/app/use-scroll-restoration.ts`) opens a new path at the top
of the window and, on Back, returns to the position the page was left at (kept in memory
for the session). A query-string change on the same path keeps the position.

| Route | Screen | Purpose |
|---|---|---|
| `/` | Today | Daily status, coach messages, Pomodoro/GTD summaries, ritual reminders |
| `/routine-matin` | Morning routine | Intention, morning principles, initial GTD load |
| `/fermeture-soir` | Evening closure | Metrics, all principles, reflection, tomorrow focus |
| `/reprise` | Reprise | Restart after an absence (see [assistant.md](assistant.md#coming-back-after-a-break)); personal profile |
| `/semaine` | Weekly review | Sunday-Saturday summary and eight-part ritual |
| `/mi-semaine` | Mid-week check | Pro-rated pace of the current week, what to catch up, saved decisions |
| `/mois` | Monthly review | Monthly aggregates, linked weeks/goals, ten-part ritual |
| `/annee` | Yearly review | Year totals, one decision per goal, next year's intention |
| `/plan` | Year plan | Mission, commitments, targets and hours of a year; plan import (see [commitments.md](commitments.md)) |
| `/objectifs-annuels` | Annual goals | Targets, data sources, monthly trend/evaluation |
| `/historique` | Daily history | Create/edit/reopen/close any calendar day |
| `/journal` | Journal | Read-only timeline of daily, weekly, and monthly notes |
| `/inbox` | GTD Inbox | Capture and clarify |
| `/next-actions` | Next Actions | Executable work, context/deadline filters |
| `/projects` | Projects | Multi-step outcomes and status management |
| `/pomodoro` | Pomodoro | Focus/break timer, task switching, daily history |
| `/assistant` | Assistant | Proposals to decide, what was done with undo, history (see [assistant.md](assistant.md#the-assistant-screen)); personal profile |
| `/temps` | Mon temps | Propose time entries from RescueTime activity, correct, confirm and undo them (see [time-allocation.md](time-allocation.md)) |
| `/recurrences` | Recurrences | Create, filter, pause/resume/cancel recurring series |
| `/finances` | Finance overview | Net worth, this month's cash flow, proactive runout/cash-flow alerts grouped by severity, account list with derived balances, 6-month spending trend, top categories, upcoming recurring bills; always registered, redirects to `/` while `financeEnabled` is false |
| `/finances/transactions` | Finance transactions | Paged, filtered transaction list with inline category edit, splits, transfer/exclude toggles, bulk toolbar |
| `/finances/budget` | Finance budget | Month selector, Ready to Assign, envelope grid with inline assignment, overspend policy, quick-assign actions, "Non budgété" band, close/reopen month |
| `/finances/reports` | Finance reports | Category/merchant/person spend with transaction-level drill-down, income-vs-expense trend, month-over-month comparison |
| `/finances/import` | Finance import | CSV file import: decode, profile mapping, preview, account binding, result panel, batch history with undo |
| `/finances/accounts` | Finance accounts | Household members and accounts CRUD, opening/manual balances, reconciliation banner |
| `/finances/review` | Finance review | Pending category-suggestion queue grouped by merchant: accept/correct/dismiss, bulk accept-above-threshold, "Réappliquer les règles" |
| `/finances/rules` | Finance rules | Classification rule CRUD, enable/disable, apply to existing transactions |
| `/references` | References | Non-actionable material |
| `/scheduled` | Scheduled | Day/week planning, deadlines, recurrence previews |
| `/waiting-for` | Waiting For | Work awaiting external action |
| `/someday-maybe` | Someday / Maybe | Deferred possibilities |
| `/terminees` | Terminées | Search finished tasks and redo one |
| `/gtd-health` | Santé GTD | Deterministic list and focus health (see [gtd.md](gtd.md#gtd-health)); both profiles |
| `/principes` | Principes | 28-day history of each principle (personal) |
| `/poids` | Poids | Smoothed weight, weekly rate, milestones with rewards, and chart (personal; see [health-sources.md](health-sources.md#weight-page)) |
| `/sync` | Synchronisation (experimental) | Peers, pending changes, "Synchroniser maintenant", last run and errors; always registered, shows a gate message unless `multiDeviceSyncEnabled` is on ([Multi-device sync](multi-device-sync.md)) |
| `/parametres` | Settings | AI, debug, relationship draws, backup, GTD import, calendar sync, multi-device sync card |
| `/waiting-someday` | Redirect | Legacy alias redirected to `/waiting-for` |

`/finances/*` is registered for the personal profile in `App.tsx` (a `FinanceRoutes` element reads
`settings.financeEnabled` and renders `<Navigate to="/" replace />` instead of
its child routes while the flag is off), so a stale bookmark or deep link never
404s — it just lands on Today. Every finance screen that exists ships a tab in
the shared `FinanceTabs` bar on every `/finances*` page. See
[`docs/finance.md`](finance.md) for what each finance screen does.

See the product pages linked from [`index.md`](index.md) for behavior inside each
screen.

## Boot sequence

`AppProvider` is a thin composition layer. Startup lives in focused modules under
`src/app/`:

| Module | Responsibility |
|---|---|
| `bootstrap.ts` | `bootstrapApplication(repository, { onStage, pullBeforeGenerators? })` (pure startup data sequence) and `runOnceWithSettingsMarker` (idempotent one-time steps) |
| `use-bootstrap.ts` | `useBootstrap({ runExclusive? })`: `createRepository`, runs `bootstrapApplication`, owns the eight-second timeout and the in-memory fallback, and starts the experimental multi-device sync pull when its gate is open |
| `use-pulse-scheduler.ts` | `usePulseScheduler(...)`: startup + five-minute coach pulse evaluation and app-open interval tracking |
| `use-health-sync.ts` | `useHealthSync(...)`: startup, day-boundary and focus-triggered health sync (device-local, personal profile only) |
| `use-auto-backup-scheduler.ts` | `useAutoBackupScheduler(...)`: startup + hourly automatic-backup check |
| `use-multi-device-sync.ts`, `use-sync-automation.ts` | The experimental multi-device sync controller and its automatic triggers (focus, hourly, debounced, blur, quit); see [Multi-device sync](multi-device-sync.md#automatic-triggers) |
| `use-local-day-reconciliation.ts` | Local-day boundary reconciliation and `calendarDay` |

`useBootstrap()` starts with a loading splash and runs:

1. Detect Tauri with `window.__TAURI_INTERNALS__`.
2. In desktop mode, call the native `resolve_storage_paths` command.
3. Create and initialize the SQLite repository; otherwise initialize memory storage.
   SQLite is therefore ready before any settings or GTD read.
4. For a new, empty desktop database without a profile decision, show a profile choice before
   mounting the application or running generators. Existing startup markers and a registry-based
   inspection identify initialized installations; a known work profile remains work. Personal can
   be selected without sync, or the user can continue to Settings to configure sync. The work
   choice is disabled in this release. The saved `profileDecisionMadeAt` is device-local. Waiting
   for the person does not consume the eight-second startup budget; saving the choice and the
   remaining startup do. Browser preview skips the choice.
5. `bootstrapApplication(repository, { onStage })` then runs, in order:
   1. Load settings.
   2. On personal devices, relocate legacy Dimanche notes, then run one-time steps through `runOnceWithSettingsMarker(repository, settings,
      markerKey, work)`. Each is skipped when its settings marker is set; otherwise
      the work runs first and the marker is stamped afterwards (never overwriting an
      existing value), so a failed step is retried on the next boot:
      - legacy `aiMaxTokens` upgrade (`aiMaxTokensUpgradeDoneAt`),
      - move the `Reading` context to References (`gtdReferencesMigrationDoneAt`),
      - move dated work to Scheduled (`gtdScheduledNormalizationDoneAt`).

      **Multi-device sync (experimental, off by default).** Only when `multiDeviceSyncEnabled` is on (`isSyncPullEnabled`), `useBootstrap` runs
      `pullBeforeGenerators`: right after the `aiMaxTokens` upgrade and before the two GTD
      normalizations and every generator, the sync engine pulls from the other laptop so
      recurrence generation, Scheduled promotion and relationship draws see its work. The
      wait is `min(4 s, the 8 s deadline - time already spent - 2.5 s)`, building the engine
      included; past it bootstrap carries on and the same pull continues in the background
      (the chip says "Synchronisation…" and open screens reload when it applies). **What keeps
      the 8-second rule:** once the wait has lapsed the pull does not hold the database writer
      while bootstrap finishes. The safety backup (a whole `VACUUM INTO`, required for a first
      merge and after a schema change such as migration 47) never starts before bootstrap has
      settled, and an apply piece starts only inside the wait. So a pull that needs a backup
      merges nothing during bootstrap, and the generators run first (they converge with the merge).
      The one thing that can still overrun is a writer slot already running when the wait lapses
      (an apply piece, bounded, not measured with the real IPC cost). An unreachable folder or a
      failed pull is logged and never throws into bootstrap. A `work` engine also looks at its own database inside this same pull and pauses with a
      `/sync` error when personal or finance rows exist
      ([Multi-device sync](multi-device-sync.md#work-profile-guards-and-shell)); it adds
      no step to bootstrap. The settings are read again when
      the pull finished in time. With the gate closed this step does not exist: no stage label,
      no engine, no timer, no folder call. See
      [Multi-device sync](multi-device-sync.md#automatic-triggers).
   3. Log GTD overview counts from the repository.
   4. Call `repository.reconcileDay(today)`: generate due recurring tasks for the
      current local date, promote active Scheduled tasks whose local `scheduledFor`
      date is today or earlier to Next Actions, apply weekly carryover for the most
      recent Sunday (back-filling a missed one), and complete expired Pomodoro sessions.
   5. On personal devices, generate enabled relationship activity tasks for the current local date.
   6. On personal devices, if `settings.financeEnabled` is true and `settings.financeCategoriesSeededAt`
      is empty, seed the default finance category taxonomy
      (`seedFinanceDefaultCategories()`, idempotent `INSERT OR IGNORE`) and set the
      marker through the same helper. This step is wrapped in its own `try`/`catch`
      — a failure is logged and swallowed, never thrown, so it cannot turn into a
      new way to hit the eight-second timeout below. The same seed-once-on-enable
      also runs from `SettingsPage` when a user flips `financeEnabled` from false
      to true there, so whichever path flips the flag first does the seeding and
      the other is a no-op.
6. Expose the repository and settings to the UI.
7. After a successful bootstrap (not browser preview and not the startup
   fallback), re-apply the saved tray and launch-at-login preferences to the native
   host (`useDesktopShell`; see [LLM bridge](llm-bridge.md#keeping-the-app-running)).
8. After bootstrap, the calendar sync hook mounts (repository present, not browser
   preview, startup settled) and runs one reconcile pass; it still no-ops while the
   feature is disabled or disconnected. See [Calendar sync](calendar-sync.md).

9. After bootstrap, the health sync hook (`useHealthSync`) mounts under the same conditions
   (repository present, not browser preview, startup settled, personal profile). It never takes
   part in bootstrap: its first automatic run is delayed 5 seconds after startup settles. See
   [Health sources](health-sources.md#sync).

The startup operation has an eight-second timeout (`BOOTSTRAP_TIMEOUT_MS`). An
exception from any step or the timeout activates a new `MemoryRepository`, shows a
warning banner (the timeout message names the stage in progress), and keeps the UI
usable. Data entered in that fallback is lost when the application reloads. The desktop
shell hook, the calendar sync hook, the health sync hook, and the LLM bridge do not start in that
fallback path.

Once a repository is available, `AppProvider` starts two schedulers. Both read
changing values (current settings, the running Pomodoro session) through refs, so
their effects restart only when the repository changes — not on every settings write
or Pomodoro tick — and both queue their startup check on a shared serial queue:

- `usePulseScheduler` evaluates the coach pulse at startup and every five minutes,
  skipping a run while a previous one is still in flight.
- `useAutoBackupScheduler` checks at startup and hourly whether an automatic backup
  is due. A single in-flight guard prevents concurrent backup checks. Because the
  settings are read at check time, enabling automatic backup or changing its
  interval takes effect at the next hourly check rather than immediately. When the
  experimental sync triggers are active it runs the backup in the app's exclusive
  lane, the queue automatic syncs run in, so a backup and a sync never overlap.

`useHealthSync` (`src/app/use-health-sync.ts`) adds Oura / Google Health / RENPHO syncing without touching
the schedulers above: one run shortly after startup, one at each local-day boundary (its own
midnight timer plus a `calendarDay` change) and one on window focus or visibility, each throttled
per source by the sync service and collapsed by its single-flight queue. It exposes
`healthSyncState`, `triggerHealthSync`, `healthRevision` and `notifyHealthDataChanged` through the
context (the `healthRevision` counter is the "health data changed" signal, like `pulseRevision`).
It is a no-op in the browser preview, the startup fallback and the work profile, and errors go to
the `health_connections` row, never into the UI thread.

The context value is memoized (`useMemo`) and `updateSettings`/`setDebugEnabled` are
`useCallback`s, so consumers re-render only when a real input changes.

After bootstrap, `AppProvider` keeps `calendarDay` (the current local `YYYY-MM-DD`)
in context. A timeout until the next local midnight, plus window `focus` and
`visibilitychange` when the document becomes visible, call `reconcileDay(today)`
once per repository and day, then republish the new date so already-mounted GTD
and Pomodoro consumers reload without navigation. On the same pass, when
`settings.financeEnabled` is true, `useLocalDayReconciliation` also calls
`snapshotFinanceAccountBalances(today)` so the net-worth history gets one point
per day the app was open; this call is independently try/caught (a failure is
logged as a row count only, never amounts) and never blocks recurrence/promotion
or the eight-second startup timeout above. When `settings.financeEnabled &&
settings.financeNotifyRunout` the same pass also calls
`computeFinanceForecast(today)`, evaluates the finance alert notification
policy against the `finance_alert_notifications` ledger for today, and sends
at most one OS notification per newly due alert key via the existing
`notifyPomodoroCompletion` helper (no new plugin, no network call); this runs
on first mount too — the app-wide "at startup after bootstrap" trigger — and
is independently try/caught the same way the balance snapshot is. See
[`docs/finance.md`](finance.md#forecasting-and-proactive-alerts-phase-7).

The calendar day does not change within a day, so data merged from another laptop
(experimental sync) reaches already-mounted screens another way: `AppProvider` calls
`notifyGtdExternalChange()` (GTD, Today and Daily screens) and bumps a reload key
that `usePomodoroController` also depends on.

### Reads are side-effect free; reconciliation is explicit

Repository reads never write: `listTasks`, `computeDailyTaskStats`,
`getDailyTaskBreakdown`, `computeDailyPomodoroStats`, `getDailyEntry`, and
`listDailyEntries*` no longer generate recurrences, promote Scheduled tasks, write
Sunday carryover, or complete expired Pomodoro sessions. Those time-driven writes
live in `reconcileDay(date, now?)` (shared `reconcileGtdDay` in
`src/lib/gtd/reconcile.ts`, exposed on both repositories). Only time owners call it:

- `AppProvider` bootstrap and `useLocalDayReconciliation` (day boundary);
- explicit refresh after a user write that can make work due today: every
  `useGtdWorkspace` mutation reload, recurrence template save/resume on
  `/recurrences`, and an accepted AI proposal that creates or schedules a task.

The initial `useGtdWorkspace` load, History, Weekly, AI snapshots, and the Pomodoro
refresh (which only settles expired sessions) read without reconciling.

## Repository boundary

`AppRepository` is the persistence contract. It covers daily entries, reviews,
annual goals, settings/backups, GTD entities, recurrence templates, task-derived
statistics, and Pomodoro sessions.

The two implementations intentionally share pure functions:

- state creation and transitions in `src/domain/`,
- GTD filtering/events in `src/lib/gtd/`,
- recurrence calculation in `src/lib/recurring/`,
- Pomodoro state calculation in `src/lib/pomodoro/`.

This makes browser preview behavior close to desktop behavior, while keeping only
the desktop adapter responsible for SQL and native paths.

## Main data flows

### Daily entry decoration

Persisted daily rows contain explicit metrics and principles. On read, repositories
decorate an entry with suggested values computed from:

- GTD task/event history (`tachesDebut`, `tachesAjoutes`, `tachesRealises`,
  `tachesFin`);
- completed focus sessions (`pomodoris`);
- stored Oura / Google Health records, merged by the saved preferences (`marche`,
  `depenseCalorique`, `qualiteSommeil`; see
  [Health sources](health-sources.md#daily-entry-integration)).

`resolveMetricValue()` returns an explicit user value first, then its suggestion.

Decoration is the repository's job and happens once, purely: `getDailyEntry` and all
three `listDailyEntries*` methods (including `listDailyEntriesInRange`) load tasks,
events, and Pomodoro sessions once and derive suggestions with
`decorateDailyEntries` (`src/lib/storage/decorate-entries.ts`). `saveDailyEntry`
stores the entry as given. Callers must not re-apply `applyDailyTaskStats` /
`applyDailyPomodoroStats` to a repository-returned entry; they only apply them to a
synthesized empty entry (a day with no row) or to a local, unsaved edit. For health data those
two cases use `withHealthSuggestions` (`src/lib/storage/health-days.ts`) and
`copyHealthSuggestions` (`src/domain/health-suggestions.ts`).

### Reviews and goals

Weekly summaries are derived from seven decorated daily entries. Monthly summaries
combine the month's existing daily entries with summaries for every overlapping
Sunday-start week. Annual goal snapshots reuse daily data and weekly summaries.

### Task lifecycle

Task writes generate append-only lifecycle events. Those events drive daily added
and completed counts and Sunday carryover. Recurring task generation and Google
import ultimately produce the same `Task` model used by manual work.

### Pomodoro

The global controller polls the countdown locally each second, persists state
transitions through the repository, auto-completes expired sessions, and refreshes
the daily session/task summaries. A focus session can contain several segments when
the selected task changes.

### Calendar sync

Disabled by default and desktop-only. A pure planner diffs calendar-eligible tasks
against a sidecar link table on every reconcile pass and a reconciler executes the
plan against the Google Calendar API, rather than hooking every task-write path.
See [Calendar sync](calendar-sync.md).

## Native boundary

The Rust host is intentionally small:

- initialize the notification and dialog plugins;
- resolve/create the application data directory;
- choose development versus production database filenames;
- expose `resolve_storage_paths`, `ensure_backup_dir` (which refuses a destination carrying or touching the shared GTD
  sync folder's role marker), and `prune_backups`;
- expose `sync_device_id`, the per-installation device id file beside the database (see
  [Storage and backups](storage-and-backups.md#application-data-paths));
- expose the four `sync_*` folder commands (`sync_prepare_folder`, `sync_publish`,
  `sync_list_peers`, `sync_read_bundle`) in `sync_folder.rs`, called only by the experimental folder transport
  (see [Sync folder commands](storage-and-backups.md#sync-folder-commands));
- when the user enables it, run the loopback MCP transport in `llm_bridge.rs`
  (`llm_bridge_configure`, `llm_bridge_respond`) and forward tool calls to the webview.
  See [LLM bridge](llm-bridge.md);
- expose `ai_cli_status`, `ai_cli_models` and `ai_cli_run` in `ai_cli.rs`, which start the user's installed
  `claude` or `codex` tool (see [Subscription tools](ai-settings-and-privacy.md#subscription-tools)). No screen
  calls them yet.

SQLite queries and migrations remain in TypeScript, sent to a single-connection sqlx
pool through the app's own `db_connect`/`db_execute`/`db_select` commands (`src/db.rs`)
rather than a capability-gated SQL plugin. The Tauri capability grants the main window
default core access, notifications, and dialogs.

## Current limitations

- No built-in cloud service or accounts. Optional desktop folder sync is described in
  [Multi-device sync](multi-device-sync.md).
- No background recurrence generation while the application is closed.
- Browser preview has no persistence or backups.
- Backup creation exists, but restore is manual and has no UI.
- The AI key is stored in the local SQLite settings JSON rather than an OS keychain.
- Google Tasks import helpers still accept an in-memory payload for tests and tooling,
  but the app no longer ships or requires a bundled `Tasks.json` export.

## Related documentation

- [Storage and backups](storage-and-backups.md)
- [Daily routines](daily-routines.md)
- [Reviews and goals](reviews-and-goals.md)
- [GTD](gtd.md)
- [Recurrences and Pomodoro](recurrences-and-pomodoro.md)
- [AI, settings, and privacy](ai-settings-and-privacy.md)
- [Calendar sync](calendar-sync.md)
- [LLM bridge](llm-bridge.md)
- [Multi-device sync (experimental)](multi-device-sync.md)
