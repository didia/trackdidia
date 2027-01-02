# Storage and Backups

See also: [changelog](logs/storage-and-backups.md).

TrackDidia is local-first. The desktop application stores all durable product data
in one SQLite database. Browser preview and startup fallback use an in-memory
repository and do not survive reloads.

## Runtime selection

`createRepository()` checks for `window.__TAURI_INTERNALS__`.

| Runtime | Repository | Persistence | Native backup |
|---|---|---|---|
| Tauri desktop | `TauriSqliteRepository` | SQLite | Yes |
| Vite/browser preview | `MemoryRepository` | None | No |
| Desktop startup failure/timeout | New `MemoryRepository` | None | No |

The fallback is a resilience feature, not a storage mode. The UI displays a warning
when SQLite startup fails.

## Application data paths

The native `resolve_storage_paths` command uses Tauri's application data directory.
The Tauri identifier is `com.trackdidia.desktop`.

| Build | Database | Backup subdirectory |
|---|---|---|
| Debug / `tauri dev` | `trackdidia.dev.db` | `backups-dev/` |
| Release | `trackdidia.db` | `backups/` |

Beside the database, the native host keeps a small per-installation device id file
(`device-id` in release builds, `device-id.dev` in debug builds, so the two environments
never share an identity). The `sync_device_id` command (`src-tauri/src/device_id.rs`,
wrapped by `getDeviceId()` in `src/lib/sync/device-id.ts`) returns its content
(`dev:<uuid v4>`), creating it on first call by writing a temp file and hard-linking it into
place so an existing file is never overwritten. After the link the parent directory is
fsynced (Unix; skipped elsewhere) before the temp name is removed, so a power loss cannot
lose both names and mint a second id; if that flush fails the call returns an error instead
of pretending the id is safe, and the file it created is kept so a retry reads the same id.
A file that is empty, malformed, or longer than an id is reported as an error and is not
regenerated, because replacing it would orphan the device's identity. The file is not
included in backups, so restoring a backup (see [Recovery](#recovery)) leaves it untouched.
It is the authority for the device id kept in the `sync_identity` row (see
[Multi-device sync sidecar tables](#multi-device-sync-sidecar-tables)); only the
opt-in sync enable or join flow and the engine construction call `ensureSyncIdentity` (never
startup; see [Multi-device sync](multi-device-sync.md)).

The live database resolves beneath:

```text
~/Library/Application Support/com.trackdidia.desktop/
```

Backups are not written there. The user picks a destination folder in Settings
(typically a Google Drive for Desktop synced folder). Snapshots go in
`{destination}/backups/` or `{destination}/backups-dev/` so development cannot prune
production files. Older copies under Application Support `backups/` or `backups-dev/`
are left in place and are no longer created.

`TauriSqliteRepository` opens a relative connection string (`sqlite:trackdidia.dev.db`
or `sqlite:trackdidia.db`) through the host `db_connect` command, which resolves it
under `app_data_dir`. `resolve_storage_paths` returns the absolute database path,
connection string, and environment. The backup directory shown in Settings is
computed in TypeScript from `AppSettings.backupDestinationDir` plus the environment
subdirectory.

SQLite may create neighboring `-wal` and `-shm` files. They are normal SQLite WAL
artifacts and must not be treated as disposable while the database is open.

## SQLite connection

The desktop host owns a single-connection sqlx pool (`src-tauri/src/db.rs`) and
exposes it as `db_connect` / `db_execute` / `db_select`. TypeScript still owns
queries and migrations; it does not use `tauri-plugin-sql`.

The native wrapper, transaction helper, and test adapter implement
`src/lib/storage/sqlite-db.ts`. Table mappings in `src/lib/storage/sqlite/rows/`
own their row shape, selected/inserted columns, decoding, and bound values.
Normal task saves and Google Tasks import share the complete task insert; import
uses `ON CONFLICT(id) DO NOTHING`, while saves update the existing row. Legacy
JSON handling and null defaults remain in the corresponding mapper.
Mapper tests cover bound-value round trips and inserts into migrated tables read
through repository queries, so an omitted selected column is checked separately
from the insert mapping.

The pool uses `max_connections(1)`, `min_connections(1)`, `idle_timeout(None)`,
and `max_lifetime(None)`. JS issues `BEGIN IMMEDIATE` / `COMMIT` as separate
commands, so one physical connection must stay open for the process lifetime.
Capping `max_connections` alone is not enough: sqlx can still close that
connection between statements via its idle-timeout or max-lifetime reapers.

Startup also sets `PRAGMA journal_mode=WAL` and `PRAGMA busy_timeout = 5000`.
WAL lets readers proceed during a write. `TauriSqliteRepository.writeTransaction`
acquires the writer queue, runs `BEGIN IMMEDIATE`, and commits when its callback
resolves, including an early return. A callback or commit failure triggers a
best-effort rollback that preserves the primary error. `writeExclusive` names
queue-only operations, so those callers do not interleave with transactions.

Transactional internal writers receive a branded `TxContext`, checked at runtime
for an active callback lifetime. They reuse it rather than entering the writer
queue again. Direct nesting on the same connection is rejected; re-entering the
writer queue remains prohibited and covered by its watchdog. Public weekly/monthly
review, weekly objective, and AI memory saves acquire a transaction before invoking
their internal writer. The migration runner uses the same transaction lifecycle.

Changing the Tauri identifier changes the app-data location from the operating
system's perspective. Do not change it without a deliberate user-data migration.

## Repository contract

`AppRepository` is the only supported data-access boundary for application code.
It groups:

- daily entries;
- weekly and monthly reviews;
- annual goals;
- settings and backup operations;
- GTD contexts, projects, tasks, and task events;
- recurrence templates and generated work;
- Pomodoro sessions and segments;
- AI messages, proposals, and memories;
- standing weekly objectives and per-week manual results;
- the inert multi-device sync foundation: `getSyncStatus()`, `ensureSyncIdentity()`,
  `enableSyncCapture()`, `continueSyncCaptureBackfill()`, `listSyncChanges()`, `applySyncBundle()`,
  `recordSyncPeerApplied()`, `markSyncPublished()`, `queueSyncRepublish()`, `readSyncPublishCounters()` and
  `readSyncSnapshot()` (see
  [Multi-device sync sidecar tables](#multi-device-sync-sidecar-tables),
  [Multi-device sync change capture](#multi-device-sync-change-capture),
  [Multi-device sync change sets and apply](#multi-device-sync-change-sets-and-apply) and
  [Sync engine, transport seam and device profile](#sync-engine-transport-seam-and-device-profile) and
  [Chunked capture backfill and chunked apply](#chunked-capture-backfill-and-chunked-apply)).

Repository helpers include `listDailyEntriesOnOrBefore(endDate, limit)` for bounded
history ending at a calendar date, `listDailyEntriesInRange(startDate, endDate)`
(decorated like the other daily reads), `listWeeklyReviewsOverlapping(startDate, endDate)`, and
`listMonthlyReviewsOverlapping(startDate, endDate)` for the Journal timeline, and
the [atomic AI proposal acceptance operation](#atomic-ai-proposal-acceptance)
(`acceptAiProposal`).

The SQLite and memory implementations must remain behaviorally aligned, except for
native-only storage information, backup creation, and multi-device sync (memory reports
`{ supported: false }` from `getSyncStatus` and rejects `ensureSyncIdentity`,
`enableSyncCapture`, `continueSyncCaptureBackfill`, `listSyncChanges`, `applySyncBundle`,
`recordSyncPeerApplied`, `markSyncPublished`, `queueSyncRepublish`, `readSyncPublishCounters` and
`readSyncSnapshot`).

## Atomic AI proposal acceptance

`AppRepository.acceptAiProposal(proposalId, effect)` handles memory, weekly
objective, daily entry, goal evaluation, weekly/monthly review, and GTD effects through one decision path. It
loads the proposal by ID, returns the recorded applied ID when already accepted,
applies a new effect, and marks the proposal accepted together. A null effect or a
missing/inactive task or missing goal leaves the proposal pending. Dismissed and
expired proposals cannot apply new effects. Task changes use the current
stored task; a recurring drop resets its template backlog alongside lifecycle
and project reconciliation changes.

SQLite uses the writer transaction. The memory implementation applies its
internal writers synchronously and restores affected maps on failure, so no async
caller can interleave with the effect and decision. Memory remains non-persistent.

## Migration system

The `migrations` array in
[`src/lib/storage/migrations/index.ts`](../src/lib/storage/migrations/index.ts)
is the schema source of truth. Its `runMigrations(db)` runner is called by repository
initialization.

Startup:

1. Open the database.
2. Create `schema_migrations`.
3. Read applied IDs.
4. Execute each unapplied migration in ascending array order, with its ledger
   ID/name/timestamp insert in the same `BEGIN IMMEDIATE` transaction.
5. Commit on success; roll back both schema changes and the ledger on failure.
6. Seed the singleton settings row when absent.

Never renumber or rewrite a released migration. Add the next ID. Tests retain the
IDs, names, and SHA-256 hashes of the first 36 shipped SQL strings.

Column guards live beside migrations 26, 33, and 34 as
`guards.skipIfColumnExists`. The generic resolver checks table columns and skips
only the named `ALTER TABLE` statement when it already exists; repeatable indexes
and normalization statements still run. This lets an older partially applied
database record the migration safely.

`relocateDimancheNotesOnce` remains a settings-marker data normalization after
schema initialization. It changes review content rather than the schema and keeps
its existing idempotent `dimancheNotesRelocatedAt` marker.

### Current migration catalog

| ID | Name | Effect |
|---:|---|---|
| 1 | `create_schema_migrations` | Migration ledger |
| 2 | `create_daily_entries` | Daily routine records |
| 3 | `create_app_settings` | Singleton settings JSON |
| 4 | `create_gtd_contexts` | Context/tag records |
| 5 | `create_gtd_projects` | GTD projects |
| 6 | `create_gtd_tasks` | GTD tasks |
| 7 | `create_gtd_task_events` | Task lifecycle event ledger |
| 8 | `add_gtd_task_recurrence_fields` | Imported recurrence grouping/missed count |
| 9 | `add_gtd_project_status_changed_at` | Project transition timestamp + backfill |
| 10 | `create_pomodoro_sessions` | Timer sessions |
| 11 | `create_pomodoro_segments` | Task/activity slices inside sessions |
| 12 | `create_recurring_task_templates` | Local recurrence definitions |
| 13 | `add_recurring_fields_to_gtd_tasks` | Link generated task to local template |
| 14 | `add_title_to_pomodoro_segments` | Manual activity label |
| 15 | `add_deadline_to_gtd_tasks` | Date-only task deadline |
| 16 | `create_weekly_reviews` | Weekly ritual state |
| 17 | `create_monthly_reviews` | Monthly ritual state |
| 18 | `create_annual_goals` | Goals and monthly evaluations |
| 19 | `add_paused_remaining_ms_to_pomodoro_sessions` | Durable paused timer state |
| 20 | `create_weekly_objectives` | Standing weekly objectives and per-week manual results |
| 21 | `create_ai_messages` | Persisted AI coach outputs, usage, and input-hash cache |
| 22 | `create_ai_proposals` | Accept-step proposals linked to AI messages |
| 23 | `ai_messages_append_only` | Drop `(surface, scope_key, input_hash)` uniqueness so regenerations append episodes; pending proposal uniqueness per message |
| 24 | `create_ai_memories` | Semantic coach memory (patterns, profile, commitments); pending uniqueness excludes `memory` so weekly distill can store multiple candidates |
| 25 | `ai_proposals_repeatable_weekly_types` | Pending proposal uniqueness excludes repeatable weekly types (`review_section_draft`, `weekly_objective`, `gtd_action`) in addition to `memory` |
| 26 | `add_gtd_task_planned_order` | Adds `gtd_tasks.planned_order`, a partial index on `(project_id, planned_order)` for active Planned rows, and normalizes `planned_order = NULL` for every non-Planned row |
| 27 | `ai_proposals_repeatable_goal_evaluation` | Pending proposal uniqueness also excludes `goal_evaluation`, since a monthly synthesis can propose one evaluation per evaluated goal on the same message; adds a second partial unique index on `(message_id, json_extract(payload_json, '$.goalId'))` so at most one pending `goal_evaluation` proposal can still exist per goal |
| 28 | `add_annual_goal_measurement_fields` | Adds `measurement_type` (default `numeric`), `status` (default `active`), `deadline`, `starting_value`, `direction`, `cadence_target`, `cadence_period` (default `week`), `principle_key`, `progress_log_json` (default `{}`), `milestones_json` (default `[]`) to `annual_goals` |
| 29 | `add_email_triage_foundation` | Adds `source_url` to `gtd_tasks`; creates the (now unused) legacy email triage tables |
| 30 | `add_email_triage_gmail_oauth_client_id` | Adds `gmail_oauth_client_id` to `email_triage_settings` |
| 31 | `add_email_triage_microsoft_oauth_client_id` | Adds `microsoft_oauth_client_id` to `email_triage_settings` |
| 32 | `add_email_triage_desktop_prefs` | Adds `run_in_tray` and `launch_at_login` to the legacy `email_triage_settings` table (the preferences now live in the settings JSON) |
| 33 | `add_weekly_objective_starts_on_week_start_date` | Adds nullable `starts_on_week_start_date` to `weekly_objectives` (null means the objective applies to every week) |
| 34 | `add_weekly_objective_ends_on_week_start_date` | Adds nullable `ends_on_week_start_date` to `weekly_objectives` (last week a manual objective still counts; marking it achieved sets this to the previous Sunday) |
| 35 | `create_rescuetime_snapshot_cache` | Creates `rescuetime_snapshot_cache` (`week_start_date`, `kind`, `credential_fingerprint`, `payload_json`, `fetched_at`; primary key on the first three) |
| 36 | `create_mid_week_decisions` | Creates `mid_week_decisions` (one row per week: decisions text, `decided_on_date`, nullable `lagging_snapshot_json`, `updated_at`) |
| 37 | `add_finance_foundation` | Creates the fourteen `finance_*` tables (people, accounts, categories, transactions, transaction splits, rules, merchant memory, category suggestions, budget entries/months, recurring series, account balance snapshots, import profiles, import batches) and their indexes; inserts the three system categories (`fincat:non-categorise`, `fincat:transfert`, `fincat:split`) |
| 38 | `add_finance_import_profile_separators` | Adds nullable `decimal_separator` / `thousands_separator` columns to `finance_import_profiles` via guarded, idempotent `ALTER TABLE` |
| 39 | `create_finance_alert_notifications` | Creates `finance_alert_notifications` with primary key `(alert_key, notified_on_date)`, the once-per-day-per-key ledger for Phase 7 finance alert notifications |
| 40 | `create_calendar_sync` | Creates `calendar_sync_settings` (singleton `id = 'global'`) and `calendar_sync_links` (composite primary key `(task_id, occurrence_key)`, nullable `event_id`, unique index on `(calendar_id, event_id)`, index on `state`) for the one-way TrackDidia -> Google Calendar sync model, planner, and reconciler |
| 41 | `add_finance_account_update_cadence` | Adds nullable `update_cadence_days` to `finance_accounts` via a guarded, idempotent `ALTER TABLE` (null = default cadence: weekly for on-budget accounts, monthly for the rest) |
| 42 | `add_multi_device_sync_sidecars` | Creates the seven inert `sync_*` sidecar tables and an index on `sync_entity_meta.row_hlc` with `CREATE ... IF NOT EXISTS` only: no `ALTER TABLE`, no data change, no seed rows. See [Multi-device sync sidecar tables](#multi-device-sync-sidecar-tables) |
| 43 | `add_sync_capture_state` | Creates the three device-local change-capture tables `sync_dirty`, `sync_entity_snapshot` and `sync_capture_state` with `CREATE TABLE IF NOT EXISTS` only: no `ALTER TABLE`, no trigger, no data change, no seed rows. See [Multi-device sync change capture](#multi-device-sync-change-capture) |
| 44 | `add_finance_account_payment_due` | Adds nullable `payment_due_day` and `minimum_payment_minor` to `finance_accounts` via guarded, idempotent `ALTER TABLE`s, no backfill (null = no due day, minimum inferred); see [finance.md](finance.md#credit-payment-due-date-and-minimum) |
| 45 | `add_finance_account_last_verified` | Adds nullable `last_verified_on` (local `YYYY-MM-DD`) to `finance_accounts` via a guarded, idempotent `ALTER TABLE`, no backfill (null = never manually verified); see [finance.md](finance.md#account-update-tracking-weekly-review-and-finances) |
| 46 | `add_sync_backfill_state` | Creates the single-row device-local table `sync_backfill_state` (progress of the chunked capture backfill: pass, status `running` / `complete`, step, primary-key cursor, row counts) with `CREATE TABLE IF NOT EXISTS` only: no `ALTER TABLE`, no trigger, no data change, no seed row. A database that enabled capture earlier has no row, which counts as a complete backfill. See [Chunked capture backfill and chunked apply](#chunked-capture-backfill-and-chunked-apply) |
| 47 | `add_sync_domain_change_counters` | Adds to the device-local `sync_identity` row `gtd_changed_counter`, `personal_changed_counter` and `finance_changed_counter` (integer, default 0: the `change_counter` value reached when that domain last changed) and `first_merge_backup_path` (nullable: where the first-merge safety backup went), via guarded, idempotent `ALTER TABLE`s, and sets the three counters to the current `change_counter` of an existing row (every domain then counts as changed once, which republishes exactly as before). No new table, no trigger change in the migration itself (the capture triggers are regenerated by `ensureSyncCapture`). See [Per-domain change detection](#per-domain-change-detection-and-the-manifest-heartbeat) |
| 48 | `add_sync_tombstone_row_values` | Tombstones carry the last field values of the deleted row. Two guarded, idempotent `ALTER TABLE ... ADD COLUMN` of a nullable `TEXT`: `sync_entity_meta.deleted_row_json` (the deleted row's raw column values next to `deleted_at`; `NULL` means the values are unknown) and the device-local `sync_dirty.old_row` (the row the delete capture trigger saw, drained with its mark). No backfill and no data change: a row that was deleted before this migration is gone, so every existing tombstone keeps `NULL` (exactly what it meant) and a mark already pending when the migration runs stamps an "unknown" tombstone. The delete triggers of the field-clock tables are regenerated by `ensureSyncCapture` at startup (`CAPTURE_FORMAT_VERSION` 2 changes the trigger hash). The schema version a laptop reports to its peers is now 48: a peer still on 47 shows "Mise à jour requise" for it and merges nothing from it until it is updated (the first merge after the update takes the usual safety backup because the schema differs). See [Tombstones carry the last field values](#tombstones-carry-the-last-field-values) |
| 49 | `add_sync_conflict_resolution_clock` | Adds nullable `resolution_hlc` to `sync_conflicts` (guarded, idempotent `ALTER TABLE`) and a partial index over resolved conflicts, so a conflict resolution travels with an HLC |
| 50 | `create_health_sources` | Creates `health_daily_records` (primary key `(source, date)` with `source` constrained to `oura` / `google_health`, nullable metric columns and four sleep-stage columns, `source_updated_at`, `fetched_at`; index on `date`) and `health_connections` (primary key `source`; enabled/connected flags, account label, sync status and error, `needs_reconnect`). `CREATE ... IF NOT EXISTS` only: no data change, no token column, no raw provider payload. Both tables are device-local (never synced) and covered by `VACUUM INTO` backups. See [health-sources.md](health-sources.md) |
| 51 | `create_time_allocation` | Creates `time_entries` (confirmed time entries, with a `start_at < end_at` check and indexes on date, start and batch) and `time_allocation_rules`. `CREATE ... IF NOT EXISTS` only: no data change. Both tables are device-local (never synced). See [time-allocation.md](time-allocation.md#storage) |
| 52 | `create_assistant_journal` | Creates `assistant_clients` (token hashes, preset, rights), `assistant_runs` and `assistant_actions` (journal and approval queue, unique `(client_id, idempotency_key)`). `CREATE ... IF NOT EXISTS` only: no data change. All three are device-local (never synced) and covered by `VACUUM INTO` backups. See [assistant.md](assistant.md#journal-and-undo) |
| 53 | `add_waiting_person_and_follow_up` | Adds nullable `waiting_on` and `follow_up_on` to `gtd_tasks`. No data change. Synced with the task; a laptop on an older schema must update before the two merge again |
| 55 | `add_task_estimate` | Adds nullable `estimate_minutes` to `gtd_tasks`. No data change. Synced with the task, merged as its own field |
| 54 | `add_assistant_action_edited` | Adds `edited` (integer, default 0) to the device-local `assistant_actions`: whether you changed a proposal before accepting it. Guarded `ALTER TABLE`, no backfill. See [assistant.md](assistant.md#earning-autonomy) |
| 56 | `add_commitments` | Adds `principle_details_json` to `daily_entries` and creates `weekly_commitments` (primary key `week_start_date, line_id`) and `ai_trials`. Additive only: no existing row changes. All synced between personal laptops, merged field by field. See [commitments.md](commitments.md) |
| 57 | `add_renpho_weight` | Accepts `renpho` as a `source` in `health_daily_records` and `health_connections`, and adds nullable `weight_kg` to the first. SQLite cannot alter a `CHECK`, so both tables are rebuilt and every row copied, in the migration's transaction. Still device-local (never synced) and covered by `VACUUM INTO` backups. See [health-sources.md](health-sources.md#renpho-client) |

## Table reference

JSON columns intentionally keep evolving, bounded structures compact. TypeScript
types and serializers are therefore part of the persisted contract.

### `schema_migrations`

| Column | Notes |
|---|---|
| `id` | Integer primary key |
| `name` | Unique migration name |
| `applied_at` | ISO timestamp |

### `daily_entries`

| Column | Notes |
|---|---|
| `date` | Local `YYYY-MM-DD` primary key |
| `status` | `not_started`, `morning_done`, or `closed` |
| `metrics_json` | Explicit `DailyMetrics`; suggested values are derived |
| `principles_json` | One answer per principle: true, false, null, or `"not_applicable"` (read back as a null check marked not applicable). A principle never answered may be absent |
| `principle_details_json` | Notes beside an answer, one `<principle>.<note>` key each |
| `morning_intention` | Morning journal text |
| `night_reflection` | Evening journal text |
| `tomorrow_focus` | Next-day focus text |
| `updated_at` | ISO timestamp |

### `app_settings`

Singleton row constrained to `id = 1`.

| Column | Notes |
|---|---|
| `id` | Always `1` |
| `value` | Serialized `AppSettings`, including the optional OpenRouter key |

Settings are normalized by `src/domain/settings.ts` on read, which lets newly
introduced settings appear without an immediate JSON backfill. Application writes
use `updateSettings` to read, apply a synchronous updater and persist in one writer
transaction. See [settings storage](ai-settings-and-privacy.md#settings-storage)
for field ownership and form behavior.

`healthMergePreferences` (per-metric source order, always complete
after normalization) and `weightMilestones` (the weight objective and the rewards won, `null` when
none) are device-scope keys of this JSON; see [merge preferences](health-sources.md#merge-preferences)
and [milestones and rewards](health-sources.md#milestones-and-rewards).

### `gtd_contexts`

| Column | Notes |
|---|---|
| `id` | Usually deterministic `context:<slug>` |
| `name` | Unique display name |
| `created_at`, `updated_at` | ISO timestamps |

### `gtd_projects`

| Column | Notes |
|---|---|
| `id` | Local/generated or imported ID |
| `title`, `notes` | Project content |
| `status` | `active`, `on_hold`, `completed`, `cancelled` |
| `status_changed_at` | Last status-transition timestamp |
| `context_ids_json` | Context ID array |
| `source` | `manual` or `google_import` |
| `source_external_id` | Unique Google source ID when imported |
| `created_at`, `updated_at` | ISO timestamps |

### `gtd_tasks`

| Column group | Columns / meaning |
|---|---|
| Identity/content | `id`, `title`, `notes` |
| Lifecycle | `status`, `completed_at`, `created_at`, `updated_at` |
| Organization | `bucket`, `context_ids_json`, `project_id`, `parent_task_id` |
| Dates | `scheduled_for` (instant), `deadline` (local date) |
| Local recurrence | `recurring_template_id`, `recurrence_due_date`, `is_recurring_instance` |
| Imported recurrence | `recurrence_group_id`, `pending_past_recurrences` |
| Planned queue | `planned_order` (meaningful only for an active, Planned, project-attached row; see [GTD workspace](gtd.md#planned-bucket-project-only-queue)) |
| Provenance | `source`, unique `source_external_id`, nullable `source_url` |

`gtd_tasks` declares no SQL foreign keys; its references are enforced by repository/domain
behavior. Foreign keys that other tables do declare (for example
`weekly_objective_results.objective_id` and `ai_proposals.message_id`, both `ON DELETE CASCADE`)
are enforced: the native host opens SQLite through sqlx, whose connection options turn
`PRAGMA foreign_keys` on by default.

### `gtd_task_events`

| Column | Notes |
|---|---|
| `id` | Generated event ID |
| `task_id` | Related task |
| `type` | Created, moved, scheduled, completed, or weekly carryover |
| `event_date` | Local business date |
| `event_at`, `created_at` | ISO timestamps |
| `dedupe_key` | Optional unique key; used by weekly carryover |
| `metadata_json` | Small string map |

This table is append-only in normal application behavior and is required for
historical daily task counts. `AppRepository.listTaskEvents` returns rows ordered
chronologically by `event_at` ascending in both implementations (covered by
`repository.contract.ts`), not by insertion/table order.

### `recurring_task_templates`

Stores title/notes, destination bucket, contexts/project, daily/weekly/monthly rule
fields, optional scheduled time, start date, status, last generated date, missed
occurrence count, and lifecycle timestamps.

### `pomodoro_sessions`

| Column | Notes |
|---|---|
| `id` | Session ID |
| `kind` | `focus`, `short_break`, `long_break` |
| `status` | `running`, `paused`, `completed`, `cancelled` |
| `started_at`, `ends_at` | Timer boundaries |
| `paused_remaining_ms` | Remaining duration while paused |
| `completed_at`, `cancelled_at` | Terminal timestamps |
| `cycle_index` | Focus position 1-4 |
| `date` | Local start date |

### `pomodoro_segments`

Each row is one contiguous activity slice within a session: `session_id`, optional
`task_id`, optional manual `title`, `started_at`, and optional `ended_at`.

### Review and goal tables

- `weekly_reviews`: Sunday start, Saturday end, status, notes JSON, checklist JSON.
- `weekly_objectives`: standing objective definitions (`kind`, optional RescueTime mapping, target hours, sort order, optional `starts_on_week_start_date`, optional `ends_on_week_start_date`).
- `weekly_objective_results`: per-week manual achievement (`achieved` 0/1) keyed by `(week_start_date, objective_id)` with `ON DELETE CASCADE` from objectives. Saving a result and updating a manual objective's `ends_on_week_start_date` run in one SQLite transaction.
- `weekly_commitments`: one row per `(week_start_date, line_id)`; `fields_json` holds only the written fields among planned hours (absent or null follows the year's plan), real hours, promised result, delivered, blocker and next action. `ai_trials`: one row per AI-assisted task, aggregate minutes only. See [commitments.md](commitments.md).
- `mid_week_decisions`: one row per `week_start_date` with the owner's mid-week decisions, `decided_on_date` (local date of the last save), nullable `lagging_snapshot_json` (the `MidWeekLaggingSnapshot` of the last save whose loads completed) and `updated_at`. The upsert is snapshot-preserving: `lagging_snapshot_json = COALESCE(excluded.lagging_snapshot_json, mid_week_decisions.lagging_snapshot_json)`, so a save without a snapshot keeps the stored one and a snapshot can never be erased. A corrupt snapshot reads as `null`. Included in backups. See [reviews-and-goals.md](reviews-and-goals.md#mid-week-check-mi-semaine).
- `rescuetime_snapshot_cache`: last successful RescueTime pulls per `(week_start_date, kind, credential_fingerprint)`; `kind` is `goals`, `pulse` or `objective_seconds`. Contains goal titles at rest, scoped by a SHA-256 key fingerprint (the API key is never stored here). Included in backups. Contract in [reviews-and-goals.md](reviews-and-goals.md#rescuetime-snapshot-cache).
- `monthly_reviews`: month key/start/end, status, notes JSON, checklist JSON.
- `annual_goals`: target/source/manual value, `measurement_type`/`status`/`deadline`,
  numeric baseline/direction, recurring cadence/principle binding,
  `progress_log_json` (cumulative and recurring period amounts), `milestones_json`
  (ordered checklist, any measurement type), plus evaluations JSON keyed by month.

Computed summaries and goal snapshots are not persisted; they are rebuilt from
daily/review data.

### Calendar sync tables

Migration 40 (`create_calendar_sync`) adds sidecar tables for the one-way,
disabled-by-default TrackDidia -> Google Calendar sync; see
[Calendar sync](calendar-sync.md). No `gtd_tasks` column changes. The schema, pure
planner (`src/lib/calendar/planner.ts`), promotion-capture step, desktop OAuth
connection, and reconciler are implemented. The reconciler mounts only after desktop
startup settles (not in browser preview or the startup fallback). See
[Google Calendar connection](ai-settings-and-privacy.md#google-calendar-connection)
for credentials, failure recovery, cooldowns, and serialized preference/reconciler writes.

- `calendar_sync_settings`: singleton `id = 'global'` for enable flag, OAuth client id,
  connected account/calendar ids, calendar summary, the four dormant columns
  (`default_duration_minutes`, `include_notes`, `mark_busy`, `reminders_enabled`, no v1
  UI), connection `state` (`disconnected` | `active` | `reconnect_required` |
  `needs_confirmation`), and `generation` (the connection's identity epoch: bumped and
  every link cleared when the connected account or calendar id changes; a plain
  disconnect does not bump it, so reconnecting the same account resumes).
- `calendar_sync_links`: one row per calendar-eligible `(task_id, occurrence_key)`
  (`occurrence_key` is the local `YYYY-MM-DD` of `scheduledFor`). `event_id` is
  nullable (`pending` and `failed` links can exist without an event); the unique index
  on `(calendar_id, event_id)` only constrains rows that own one, since SQLite allows
  any number of `NULL`s. `payload_signature` is the canonical event body JSON — it
  doubles as the stored snapshot for `pending` links. `detach_reason` records why a
  terminal link stopped syncing (`promoted` | `completed` | `cancelled` |
  `unscheduled` | `task_deleted` | `missing_remote`). Included in backups; a restored
  stale link is handled by `missing_remote` detachment, calendar recreation on a 404 of
  the calendar itself, and the reconciler's empty-task-set safety valve. The OAuth
  refresh token lives in the OS vault, not in these tables or a backup; see
  [Calendar sync](calendar-sync.md).

Write discipline: the public calendar-sync mutators on `TauriSqliteRepository` go through
the single SQLite writer (settings via `writeTransaction`, so an identity change updates
the row and clears links atomically). Promotion capture runs inside the promotion
transaction and uses the store directly. A synced link whose payload is unchanged is
detached as `promoted` at capture, terminal detachments are never reopened, and a captured
edit on an event that already exists becomes a planner update (not a create).

### Health source tables

Migrations 50 (`create_health_sources`) and 57 (`add_renpho_weight`) define two device-local tables, documented in
[health-sources.md](health-sources.md):

- `health_daily_records`: one normalized row per `(source, date)` (`date` is a local
  `YYYY-MM-DD`; `source` is `oura`, `google_health` or `renpho`). Metric columns are nullable `REAL`
  (`sleep_minutes`, `sleep_start`/`sleep_end` as ISO `TEXT`, `sleep_deep_min`,
  `sleep_rem_min`, `sleep_light_min`, `sleep_awake_min`, `sleep_efficiency`, `sleep_score`,
  `readiness_score`, `hrv_ms`, `resting_heart_rate`, `steps`, `active_calories`,
  `total_calories`, `weight_kg`), plus `source_updated_at` and `fetched_at` (canonical `toISOString()`;
  an upsert keeps the stored row when its `fetched_at` is newer). No raw provider payload.
- `health_connections`: one row per source with connection state and last-sync status; no
  token, secret or credential column.

Both are included in every `VACUUM INTO` backup like any other table (no backup change was
needed) and are registered `device-local` in the sync registry, so they never enter a
change set or bundle.

### Time allocation tables

Migration 51 (`create_time_allocation`) adds two device-local tables, documented in
[time-allocation.md](time-allocation.md#storage):

- `assistant_clients`, `assistant_runs`, `assistant_actions`: see
  [assistant.md](assistant.md#journal-and-undo). Device-local. `payload_json` and `changes_json`
  hold task and project text, including old values.
- `time_entries`: only entries the user confirmed. `evidence_json` holds window titles and
  commit subjects, and is nulled after `timeAllocationEvidenceRetentionDays`.
- `time_allocation_rules`: "always apply" rules (field, pattern, action, project, task).

Both are included in `VACUUM INTO` backups and registered `device-local` in the sync registry.

### Multi-device sync sidecar tables

Migration 42 (`add_multi_device_sync_sidecars`) adds the storage foundation for
multi-laptop sync (design: [`specs/done/multi-laptop-sync.md`](../specs/done/multi-laptop-sync.md)).
**Multi-device sync is experimental and opt-in** ([Multi-device sync](multi-device-sync.md)). The tables are created empty on every database and
nothing reads or writes them except the repository methods below and, once a database has
change capture enabled (see [Multi-device sync change capture](#multi-device-sync-change-capture)),
the capture stamper and `applySyncBundle`; no existing table was altered, the only switch is the
device-local `multiDeviceSyncEnabled` setting, and users who never enable sync see no behavior change.

| Table | Purpose |
|---|---|
| `sync_entity_meta` | `(entity_type, entity_id)` primary key, `field_clocks_json` (default `'{}'`), `row_hlc` (indexed), nullable `deleted_at` tombstone and, from migration 48, nullable `deleted_row_json`: the deleted row's last values for a field-clock entity (`NULL`: unknown) |
| `sync_identity` | Single row (`id = 1` enforced by `CHECK`): `device_id`, `device_name`, HLC state (`physical_ms`, `counter`), `change_counter`, `last_publish_counter`, `applying` (the transaction-scoped "merge in progress" switch for later slices), and, from migration 47, `gtd_changed_counter` / `personal_changed_counter` / `finance_changed_counter` and `first_merge_backup_path` |
| `sync_peers` | Per-peer last manifest, last sync time, and last applied content hash per domain; written by the sync engine through `recordSyncPeerApplied` |
| `sync_id_aliases` | `(entity_type, alias_id)` to `canonical_id` (the smallest id of the alias class) with `recorded_hlc`; written by the alias engine (see [Canonical identity](#canonical-identity-natural-keys-and-aliases)) |
| `sync_recurrence_occurrences` | `(template_id, due_date)` outcome with `outcome_hlc` and the producing `device_id`; written by change capture for recurring instances, joined on apply |
| `sync_recurrence_clears` | `template_id` to `cleared_through_date` (a maximum); written by change capture, joined on apply |
| `sync_conflicts` | Detected conflicts and overwritten edits (`local_json`, `remote_json`, resolution) |

Classification lives in `src/lib/sync/registry.ts` (checked against the migrated schema by
`registry.test.ts`). `sync_identity` and `sync_peers` are device-local and never leave the
machine. `sync_recurrence_occurrences` and `sync_recurrence_clears` belong to the `gtd` domain.
`sync_entity_meta`, `sync_id_aliases`, and `sync_conflicts` have no domain of their own: a row
travels only inside the bundle of its `entity_type`'s domain (`sidecarPublishDomain`), so a
personal or finance entity's metadata or conflict copy can never be placed in a `gtd` bundle.
The plain table guards refuse these three tables outright.

`src/lib/sync/clock-store.ts` issues hybrid logical clocks against `sync_identity`
(`issueHlc`, `receiveRemoteHlc`); it must run inside an open write transaction. It rejects a
malformed remote clock and one more than 24 hours ahead of local time before the clock state
is touched, and throws a typed `SyncClockError` when no identity row exists.

Repository surface (both implementations):

- `getSyncStatus()` returns `{ supported: false }` from `MemoryRepository`. On SQLite it
  returns the identity (or `null`), `changeCounter`, `lastPublishCounter`, `pendingChanges`
  (`changeCounter - lastPublishCounter`, never negative), `captureEnabled`, and the peers,
  parsing the peer JSON columns defensively.
- `ensureSyncIdentity({ deviceId, deviceName })` creates the `sync_identity` row inside the
  normal writer transaction. The device-id file is the authority: if the row exists with a
  different `device_id` (a backup restored from another laptop, see [Recovery](#recovery)),
  only `device_id` is rewritten, the HLC state and counters are kept, and the result has
  `repaired: true`. An existing device name changes only when the given one is non-empty and
  different. An id that is not `dev:` plus a lowercase UUID v4 is rejected (the same check the
  native host applies). `MemoryRepository` rejects: sync is unavailable in browser preview.

Sidecar rows are included in backups like any other table; a restored `sync_identity` is
exactly what the repair rule above exists for.

### Multi-device sync change capture

Migration 43 (`add_sync_capture_state`) adds three device-local tables and
`AppRepository.enableSyncCapture()` turns capture on. **Capture is enabled by the opt-in enable or join flow** of the Settings sync card ([Multi-device sync](multi-device-sync.md#enabling-settings-card)):
on every database where that was never run the tables stay empty, no trigger exists, and no write
path runs any sync query.

| Table | Purpose |
|---|---|
| `sync_dirty` | `(entity_type, entity_id)` marks of what a statement touched, with `op` `upsert` or `delete` and, from migration 48, `old_row` (the deleted row as JSON, only on the delete marks of field-clock tables). Written by the capture triggers. Drained inside the same transaction for `writeTransaction` writes, and in a follow-up transaction right after the operation for `writeExclusive` writes; after a failed stamp the marks stay durable until the next write or backfill scan |
| `sync_entity_snapshot` | The last stamped content of an entity: the decoded record for field-clock tables (`snapshot_json`), a content hash for the other classes (`content_hash`), the value for a setting key. Rebuildable; never published |
| `sync_capture_state` | Single row (`id = 1`), present only while capture is enabled: `installed_hash` of the trigger set and `installed_at` |

A fourth table, `sync_backfill_state` (migration 46), holds the progress of the chunked backfill
([Chunked capture backfill and chunked apply](#chunked-capture-backfill-and-chunked-apply)).
All four are classified device-local in `src/lib/sync/registry.ts` and never leave the machine.

**Triggers record what, TypeScript computes the clocks.**

- `installSyncCapture` (`src/lib/sync/capture-install.ts`) generates `AFTER INSERT / UPDATE /
  DELETE` triggers named `trg_sync_cap_<table>_ai|au|ad` for every registry table of the
  `gtd`, `personal` and `finance` domains except grow-only-union tables (`gtd_task_events`,
  `ai_messages`: published as full sets by id / dedupe key, no dirty marks, no meta) and sidecars,
  plus insert/update triggers on `app_settings` for per-key setting capture. A union table gets ONE
  trigger, `trg_sync_cap_<table>_cnt`, `AFTER INSERT` only, that bumps `sync_identity.change_counter`
  by one, and the counter of its own domain with it (same gates: silent without an identity row or while `applying = 1`; an insert that
  `ON CONFLICT DO NOTHING` ignores fires nothing, so a generator that emits no event bumps nothing).
  Without it a laptop that only saved an AI message would look clean and never publish it. The
  trigger set hash changes, so `ensureSyncCapture` reinstalls it at the next start; no migration. The SQL is generated
  from the registry and the live `pragma_table_info`, never written per table, and installation
  fails loudly if the registry primary key differs from the real one.
- Every trigger has `WHEN (SELECT applying FROM sync_identity WHERE id = 1) = 0`, so without an
  identity row nothing is captured and a merge-apply transaction that sets `applying = 1` is not
  captured back (no ping-pong). The body is `INSERT INTO sync_dirty ... ON CONFLICT DO UPDATE` (an
  UPSERT clause: a trigger's own `OR REPLACE` is overridden by an outer upsert), so the last
  operation on an entity wins: a delete after an upsert is `delete`, a re-insert after a delete is
  `upsert`; an update that rewrites the key marks the old key deleted.
- The entity id is the primary key as text for a single-column key and a JSON array of the key
  values (registry order, integers as numbers) for a composite one (an empty string is a valid
  column of a composite key, e.g. `finance_merchant_memory.account_id = ""` for an entry scoped to
  every account; a single-column key must be non-empty), built by `entityIdOf`
  (`src/lib/sync/entity-id.ts`) and by the triggers in SQL; a test checks the two agree on
  awkward strings.
- The installed set is identified by a hash of the generated SQL plus the live column lists and
  keys. `ensureSyncCapture` (one query when capture was never enabled) reinstalls when that hash
  differs or when the installed trigger names are not the expected set, which also covers a
  migration that rebuilt a table and silently dropped its triggers. The helper `disableSyncCapture` (no repository method yet)
  drops the triggers, the marks and the state row and keeps clocks and snapshots. The repository runs
  `ensureSyncCapture` at `initialize()` only when `sync_capture_state` already has a row.

**Stamping** (`stampDirtyEntities`, `src/lib/sync/capture-stamp.ts`) reads `sync_dirty` and decides
what really changed. The live row, not the mark's `op`, is the truth, so statement order inside a
transaction does not matter. One clock per stamped entity comes from one read and one write of
`sync_identity` (`createHlcBatch`); `sync_identity.change_counter` grows by the number of stamped
entities, and the per-domain counters of the domains those entities belong to are set to the new value in the
same statement ([Per-domain change detection](#per-domain-change-detection-and-the-manifest-heartbeat)).

- Field-clock tables: the row is decoded by column name, compared with the snapshot and
  `buildFieldClockUpdates` stamps only the changed scalars, JSON-map keys (`metrics_json.<key>`,
  `milestones_json.<id>`) and OR-set elements (`context_ids_json.<id>`). Clock keys use database
  column names. `updated_at` is stamped as an ordinary scalar (a save that only bumps it is a
  change; the merge slice must not report an `updated_at`-only difference as a conflict). Other
  `*_json` columns are atomic fields compared by parsed value. A map column whose JSON cannot be
  merged per key is stamped as one atomic field rather than failing the user's save; a field is
  either atomic (one bare clock) or per key (`field.<key>` clocks), never both, so demoting drops
  the per-key clocks, and a later valid shape stamps every current key as an add and drops the
  bare clock (a broken value that becomes an empty map is stamped atomically, so it still counts as
  a change). An update that
  sets identical values, or only reorders an id list, writes nothing and moves no counter.
- Row-clock, monotonic-status, child-set and Pomodoro tables: a content hash (128-bit,
  `src/lib/finance/hash.ts`; `src/lib/hash.ts` is only 32-bit) is compared; when it differs the
  row clock is set to a fresh clock. Rows excluded from publishing by a registry `rowFilter`
  (non-terminal Pomodoro sessions, derived balance snapshots) are still captured and stamped;
  `listSyncChanges` filters them out when it publishes (see below), so a session becomes publishable
  the moment its state changes, with no capture change.
- `finance_transactions` also stamp their categorization unit (`src/lib/sync/capture-finance.ts`;
  [rules](#finance-tables-the-categorization-unit-and-statement-anchors)): the snapshot keeps
  `{"unit": <signature>}` next to the row's content hash, the signature covering the unit columns AND
  every split child (all child columns except `created_at`: re-saving the same splits is not a new
  decision, and `saveTransactionSplits` is a complete no-op when the stored children already equal
  the requested ones, so it neither re-creates the children nor bumps the parent's `updated_at`). A different signature is a unit write: `field_clocks_json` gets
  `categorization` (the fresh clock), `categorization_base` (the unit clock this device held; absent
  for a creation) and `categorization_user` (the clock of the latest `user` decision in the history:
  the write's own clock for a `user` write, inherited otherwise), and `row_hlc` moves with it. An
  edit of any other column moves only `row_hlc`. A child mark re-evaluates its transaction (the
  stamper handles the splits first and adds the parent of every changed child), because a bulk
  update of split categories (`archiveCategory`) touches children only; the children keep
  `{"transaction_id": ...}` in their snapshot so a removed child can still name its parent. A row
  stamped before the unit existed (no unit clocks, no recorded signature) gets its unit clocks
  derived from its row clock, issuing no clock when it is unchanged. When such a row has been
  edited since, the old unit is not recorded, so `unitWrittenWithRow` decides from the row itself
  whether the last write also wrote the unit: `categorized_at` equal to `updated_at`, or a child
  `created_at` equal to it. Those are the stamps left by manual and bulk categorizations, by the
  classification stages and AI auto-apply when they change a non-default category, and by
  `saveTransactionSplits`. A note edit keeps the derived unit and only advances the row clock; a
  categorization is a normal unit write. A change of the splits alone is a unit write too: the
  stamper adds the parent of every child whose content changed
  (`TransactionStampInput.childChanged`), and for a row with no recorded signature the new children
  are never stored under the old derived clocks. The only writer that changes a split without
  touching the parent is `archiveCategory` (a category that exists only on a split);
  `saveTransactionSplits` also rewrites the parent and an import undo deletes both. Known limit: a
  unit change that sets neither stamp
  (`setTransfer`, `clearTransfer`, `archiveCategory` reassigning a transaction's own category,
  `revertCategoryBackfill`, the transfer-partner unlink done by an import undo) on a row left by an
  earlier build of change capture is read as an edit of another column until the next unit write.
  Removing the last split is handled whenever the child snapshots name their parent
  (`transaction_id`, recorded since this slice): the deleted child marks its parent as changed. It
  is only missed when the children's snapshots come from an older build that recorded no
  `transaction_id`. Only dev databases that enabled capture before this slice can hold such rows.
- Deletes write a tombstone (`deleted_at` = `row_hlc` = a fresh clock, field clocks kept) and drop
  the snapshot. For a field-clock table the tombstone also keeps the deleted row's values in
  `deleted_row_json` (see [Tombstones carry the last field values](#tombstones-carry-the-last-field-values)).
  An entity that never had a meta row was never published and gets nothing. A row
  that exists again after a tombstone restarts as a creation with clean clocks and clears
  `deleted_at`; every map key or OR-set element of the previous life that the new row no longer
  holds is stamped as a removal at the recreation clock, so an older peer add of it cannot win.
  Three tables deviate on purpose (`deleteBehavior`): a deleted transaction keeps a tombstone with
  EMPTY field clocks (unit clocks mean nothing without the row); a deleted split leaves no tombstone
  and its meta and snapshot are dropped (children live and die with their transaction's unit, which
  carries the whole set); a deleted statement balance snapshot leaves none either (filtered tables
  publish no tombstones, and apply keeps one standing anchor per account).
- `app_settings`: one `setting` entity per synced key; device-scope keys and secrets never get a
  meta row or a snapshot. A key with no snapshot is compared with its default value, so keys left
  at their defaults are never stamped.
- Generators and reads that find nothing to do write nothing, so they leave `sync_dirty`, meta,
  snapshots and the counter untouched.

**Where stamping runs.** `runSqliteTransaction` takes an optional `beforeCommit` hook that runs
after the work and right before `COMMIT`; if it throws, everything rolls back, marks, clocks and
the user's write together. `TauriSqliteRepository.writeTransaction` passes it only while capture
is enabled (a boolean loaded at `initialize()`, set by `enableSyncCapture`). Not every write goes
through `writeTransaction`: the finance store runs its own `BEGIN IMMEDIATE` / `COMMIT` and many
other writers are single autocommit statements. The triggers fire for those too, so `writeExclusive`
stamps the leftover marks in a transaction of its own right after the operation, still inside the
writer slot. A failure there is logged and leaves the marks durable for the next write or scan.
With capture disabled both paths issue no sync query at all.

**Backfill / self-healing scan** (`src/lib/sync/capture-backfill.ts`) marks and stamps every synced
row with no live meta row, tombstones every live meta row whose row is gone, and re-checks the
settings blob; with `verify` it re-checks every row against its snapshot or hash (needed when capture
was off for a while). It is idempotent: a second run stamps nothing. It runs as bounded slices
(`runBackfillSlice`), each in its own writer slot, with a persisted cursor, so a quit or a crash
resumes it: see [Chunked capture backfill and chunked apply](#chunked-capture-backfill-and-chunked-apply).
`backfillSyncCapture(db, nowMs, { verify })` is the same scan run to the end in the caller's
transaction (tests and callers that already hold one). `enableSyncCapture()` requires an existing sync
identity, installs the triggers and starts a pass in a short first transaction, runs the first chunk
and returns `{ installed, backfilled, backfillComplete, remaining }`. Known limit for the startup slice: a
future migration that rewrites synced rows or rebuilds a synced table should be followed by a
verifying backfill, because the rewritten rows have no marks (a rebuild also drops the triggers
until `ensureSyncCapture` runs).

**Decision record (trigger spike).** Triggers that record marks plus pure TypeScript stamping held
up:

- *Finance import bulk path.* A 1000-row import takes about 300 ms without capture and about
  420 ms with it (in-memory SQLite in the test, categorization unit included), including one extra
  transaction that stamps the 1000 rows in batched statements. The finance store does not use `runSqliteTransaction`, so the
  "stamp right before COMMIT" premise only holds for `writeTransaction`; the post-operation flush in
  `writeExclusive` covers the rest without touching the finance store.
- *Cascades and hard deletes.* `DELETE` triggers fire for every explicit delete (task collapse,
  annual goal and weekly objective delete with its results, import undo, rules, merchant memory),
  and tombstones are written regardless of the code path. Production enforces foreign keys
  (sqlx turns them on by default), and two migrations declare `ON DELETE CASCADE`
  (`weekly_objective_results` -> `weekly_objectives`, `ai_proposals` -> `ai_messages`). SQLite fires
  the child table's DELETE triggers for rows removed by a foreign-key action, so cascaded children
  are marked and tombstoned too; a test with enforcement on checks both cascades.
- *Writer queue and transactions.* Installing is one short writer slot (`…Internal` helpers, no
  nested public call), the backfill is many (one per chunk), concurrent writes queue between them,
  and a failed stamp rolls the whole `writeTransaction` back.
- *Upserts.* `INSERT ... ON CONFLICT DO UPDATE` fires the INSERT trigger for a new row and the
  UPDATE trigger for an existing one; `INSERT OR IGNORE` and `ON CONFLICT DO NOTHING` fire
  nothing. The repository uses no `REPLACE`. With `recursive_triggers` off, `INSERT OR REPLACE`
  fires the INSERT trigger but not the DELETE trigger of a row replaced through another unique
  key; the backfill scan tombstones that victim.
- *Performance.* See the finance import numbers above; stamping 1000 inserted rows in a
  transaction costs about 100 ms, and a write with nothing dirty costs one `SELECT ... LIMIT 1`.

### Multi-device sync change sets and apply

`AppRepository.listSyncChanges(domain)` and `AppRepository.applySyncBundle(domain, changeSet)`
are the read and write halves of multi-laptop sync (design:
[`specs/done/multi-laptop-sync.md`](../specs/done/multi-laptop-sync.md)). **Sync is experimental and opt-in**: the sync engine calls these methods during manual and automatic runs
([Multi-device sync](multi-device-sync.md)); `MemoryRepository` rejects both with the browser-preview error.
The tests exercise them through a two-laptop harness (`src/lib/sync/test-support/`) built from
independent `TauriSqliteRepository` instances over real in-memory SQLite.

**Change set** (`src/lib/sync/change-set.ts`): the FULL synced state of one domain, not a log.

```text
SyncChangeSet = {
  formatVersion: 3, deviceId, domain: "gtd" | "personal" | "finance",
                            // 2 is written, 1 and 2 are read (see "Tombstones carry the last field values")
  schemaVersion,            // highest applied migration id of the sender
  hlcHigh,                  // an upper bound of every clock carried
  entities:  [{ table, entityId, row | null, fieldClocks, rowHlc, deletedAt | null,
                deletedRow? }],   // deletedRow: a field-clock tombstone's last values (format 2)
  unionRows: { <table>: [row, ...] },
  settings:  [{ key, value, rowHlc }],
  recurrence: {             // always present; both lists empty outside the gtd domain
    occurrences: [{ template_id, due_date, outcome, outcome_hlc, device_id }],
    clears:      [{ template_id, cleared_through_date }],
  },
  aliases: [{ entity_type, alias_id, canonical_id, recorded_hlc }],   // always present
  conflicts: [{ id, entity_type, entity_id, kind, local_json, remote_json, detected_at,
                resolved_at, resolution, resolution_hlc }], // format 3
}
```

Rows are keyed by database column name with the raw stored values (JSON columns stay text). An
entity with `row: null` is a tombstone and carries `deletedAt` (and, for a field-clock table whose values
are known, `deletedRow`). A reader ignores columns it does not
have and keeps its own value for columns the row lacks (schema skew). `validateChangeSet` is the
gate every change set passes (typed `SyncChangeSetError`): strict shape, a known `formatVersion`,
every clock a canonical HLC and no larger than `hlcHigh`, entities only from tables of the declared
domain (unknown, device-local and by-entity-type sidecar tables are rejected), canonical and bounded
entity ids, no duplicates, rows whose key columns match the entity id, and settings that are synced,
of the declared domain and not secret. `assertDomainAllowed(domain, allowedDomains)` is the pure
domain guard; the work profile's repository-level checks are in
[Work-profile guards in the repository](#work-profile-guards-in-the-repository).

`recurrence` carries the two recurrence sidecars of the `gtd` domain (rows keyed by column name, like
every row). They are not entities (no field clocks, no tombstones): they are joins. Validation is
strict: exact keys, a non-empty bounded `template_id`, a real `YYYY-MM-DD` `due_date` /
`cleared_through_date`, an `outcome` of `active`, `completed`, `cancelled` or `missed`, a canonical
`outcome_hlc` (counted by `hlcHigh`), a `dev:<uuid>` `device_id`, no duplicate `(template_id, due_date)`
or `template_id`, and any row in a non-`gtd` change set is rejected (`table_not_in_domain`). The format
version did not move for the `recurrence` and `aliases` keys (sync was not shipped, so no change set from before
them exists); it moved to 2 for `deletedRow` (see
[Tombstones carry the last field values](#tombstones-carry-the-last-field-values)).

`aliases` carries the `sync_id_aliases` rows of the entity types that belong to the domain
([Canonical identity](#canonical-identity-natural-keys-and-aliases)): `gtd_tasks` and `gtd_projects`
in `gtd`, `finance_accounts`, `finance_import_profiles` and `finance_transactions` in `finance`,
none in `personal`. Validation is strict: exact keys, a registered table whose alias rows follow the
bundle's domain (`sidecarPublishDomain`; `table_not_in_domain` otherwise, so a finance alias can never
ride in a `gtd` bundle) and that has a natural key resolved by alias (`invalid_alias`), non-empty
bounded ids, `alias_id` different from `canonical_id` and `canonical_id` the smaller of the two
(plain code-unit order), a canonical `recorded_hlc` (counted by `hlcHigh`), no duplicate
`(entity_type, alias_id)` and at most 500,000 rows (`too_many_aliases`). The sender publishes its
classes path-compressed (every alias points at the class root); the receiver does not rely on it.

**What is merged and what is refused.** `src/lib/sync/merge-strategies.ts` is the seam between the
registry and the engine. This build merges every table of the three bundle domains except the
recurrence sidecars: the `field-clock` tables (the `gtd` ones and the `personal` ones, including
`weekly_objectives` and `weekly_objective_results`), the `grow-only-union` tables (`gtd_task_events`,
`ai_messages`) and all the whole-row (`row_hlc`) tables, each through a rule in
`TABLE_STRATEGY_OVERRIDES` or the generic `generic-row` rule of its merge class: `pomodoro_sessions`,
`pomodoro_segments` and `ai_proposals`
([Pomodoro, AI proposals, objectives and results](#pomodoro-ai-proposals-objectives-and-results)),
`finance_transactions` with their `finance_transaction_splits`, `finance_category_suggestions` and
`finance_account_balance_snapshots` ([Finance tables](#finance-tables-the-categorization-unit-and-statement-anchors)),
and every other row-clock table (the remaining `finance_*` tables and `ai_memories`) as plain
whole-row last-writer-wins. `gtd_tasks` and `recurring_task_templates` are field-clock tables with
their own rules on top ([below](#gtd-task-and-recurring-template-rules)). The recurrence sidecars
travel in `recurrence`, never as entities (an entity of those tables is refused). A table with a
registry `rowFilter` is supported only through a row-clock rule that owns the filter; any table
without a strategy is not published by `listSyncChanges` and makes `applySyncBundle` throw
`SyncApplyError("unsupported_merge_class")` naming the table, for the whole bundle. A registry test
fails if a bundle-domain table is neither supported nor a recurrence sidecar. A declared natural
key that two laptops fill with different ids (the same statement imported on both, one account
`external_key`, one import-profile signature, a task or project `source_external_id`) no longer
aborts the bundle: the alias engine resolves it first ([Canonical identity](#canonical-identity-natural-keys-and-aliases)).

**Foreign keys.** Production enforces SQL foreign keys, and apply runs with the capture triggers off,
so a merge that tombstoned a parent would cascade-delete child rows the engine never sees go, and a
child arriving for a deleted parent would abort the whole bundle. The schema declares two foreign
keys, `weekly_objective_results.objective_id -> weekly_objectives` and
`ai_proposals.message_id -> ai_messages` (both `ON DELETE CASCADE`). `src/lib/sync/apply-references.ts`
derives its rules from `PRAGMA foreign_key_list`, never from a per-table list (rules below). The
`referencesMergePending` registry flag is gone; `registry.test.ts` pins the two keys, requires every key
to stay inside one domain, between supported tables, `ON DELETE CASCADE`, on a single-column parent key and declared as
a `foreign-key` reference in the registry, so a migration that adds a key without a rule fails there,
and `ReferenceGuard` refuses (`unsupported_foreign_key`) any other delete action on a parent sync can
delete. The two-laptop test harness runs every scenario with foreign keys on.

**`listSyncChanges(domain)`** runs inside the repository writer slot (so no write transaction can
interleave between its SELECTs), issues only SELECTs and never writes. It returns every live entity
of the supported tables with its `sync_entity_meta` clocks, tombstones, the full row sets of the union
tables and the stamped synced settings of the domain (a key nobody changed has no clock and is not
listed). Tables go through the registry's publish guards, the result is passed through
`validateChangeSet`, and a row without a meta row (never stamped) is not published until
`enableSyncCapture`'s scan stamps it. A table with a registry `rowFilter` is read with the filter as
SQL (`RowFilter.publishWhen` is real SQL, the single source) and its `sync_entity_meta` rows are
published only together with their row; the pure predicate in `row-filter.ts` double-checks the result
(`row-filter.test.ts` runs both over the same rows) and a breach throws instead of leaking. It needs
the sync identity.

**`applySyncBundle(domain, changeSet)`** validates and refuses before taking a writer slot (shape,
domain match with the bundle, unsupported tables, a remote clock malformed or more than 24 hours ahead
of the local clock), requires change capture to be enabled, then runs ONE `writeTransaction` that only
calls internal helpers (never a public repository method, which would re-enter the writer queue). Any
error rolls back every row, meta row, snapshot, conflict and clock change, including a bad row halfway
through. Inside the transaction, in order:

1. Schema gate: a change set from a newer schema than the local one is refused
   (`schema_newer_than_local`).
2. Local capture marks are drained with `stampDirtyEntities` BEFORE `applying` is raised, so a pending
   local edit gets a local clock and its own content first and then competes with the remote value on
   equal terms.
3. `hlcHigh` is absorbed into the local clock (`absorbRemoteHlc`; a no-op when the local state is
   already past it), so every clock issued afterwards is causally after everything applied.
4. `sync_identity.applying = 1`: the capture triggers stay quiet, so merge-applied writes leave no
   `sync_dirty` mark, stamp no local clock and do not touch `change_counter`. The flag is reset to 0
   before COMMIT and is rolled back with everything else on failure. The one exception is the
   `options.republish` flag of `applySyncBundle` (used by the sync engine): when the merge changed
   anything (`applied + tombstonesApplied > 0`), `change_counter` is bumped once, in the same
   transaction, after the flag is reset, so the merged state is pending for the next publish.
5. Canonical identity runs before anything of the bundle is merged (`apply-aliases.ts`, see
   [Canonical identity](#canonical-identity-natural-keys-and-aliases)): stale local state is healed,
   the bundle's aliases are learned, rows that stopped being canonical are moved, the bundle is
   rewritten to canonical ids, and natural-key collisions between the bundle and the database (or
   inside the bundle) are turned into aliases.
6. In the `gtd` domain the recurrence sidecars are joined (`apply-recurrence.ts`).
7. Entities and union rows are applied table by table (registry order, entity id order; `gtd_tasks`
   last, so the project tombstones it consults are applied), reordered so that every foreign-key
   PARENT comes before its children (`ai_messages` before `ai_proposals`, objectives before results),
   then the deletes of parents the bundle removed run last, children first (`ReferenceGuard.flush`);
   the settings are merged, overwritten edits and divergences are logged.

Every applied row also gets its `sync_entity_snapshot` (the row as the capture decoder reads it back
from the database) and `sync_entity_meta`, so the next local edit diffs against the merged state and
only the fields it really changes get new clocks. Re-applying a bundle changes nothing (not even the
clock or the counters) and bundles can arrive in any order and repeat: for the supported classes the
merge is a join, except across a tombstone that is later resurrected (see below).

Rows are written by generic SQL built from `pragma_table_info` (only columns that exist locally, the
primary key never changed), not by the repository's `save*`/`persist*` helpers, because those take
domain objects, normalize them, may stamp `updated_at`, emit task events and reconcile projects; a
merge must store exactly the merged columns. JSON columns keep the repository's compact JSON text; a
per-key, per-id or per-element merge writes its result with sorted object keys, arrays of `{ id }`
items ordered by their `sortOrder` then id, and id lists sorted, so replicas that merged the same
writes store the same text. A column whose merge changes nothing keeps the local text, so two laptops
can hold different formatting or list order for the same state.

Merge rules (`src/lib/sync/merge-entity.ts`, built from the `merge-primitives.ts` joins):

- scalar columns, including atomic `*_json` columns: last writer wins by field clock;
- JSON-map columns (`metrics_json`, `milestones_json`, ...): per key, a removed key is a clock without a
  value. Capture keeps a map field either atomic (one bare clock `metrics_json`, for a value that
  cannot be merged per key or a repaired one) or per key (`metrics_json.<key>` clocks), never both. When
  the two sides disagree about the form, or either holds a bare clock, the field is merged as one
  scalar: the side with the newer field clock wins the whole column and brings its own clocks, the
  other side's clocks for that field are dropped (tombstones keep the newer form's clocks the same
  way). That rule is not associative across three replicas that mix forms; only a corrupt map value
  gets there;
- id lists (`context_ids_json`): OR-set per element. A present element with no clock (a never-stamped
  row) is given a baseline clock, `000000000000000-000000-baseline`: a valid HLC that sorts below every
  real clock, so the element survives every merge except an explicit clocked remove. It is persisted in
  `sync_entity_meta.field_clocks_json` and published to peers like any other clock, and parses as a
  clock of a device named `baseline`;
- whole entity: edit wins over delete. A later delete removes the local row and its snapshot and keeps
  the tombstone meta; a later edit resurrects it; a tombstone for a row never seen is recorded as meta
  only. A field-clock tombstone carries the last values of the row next to its clocks, so a tombstone is a
  version of the entity like a live row, only without an aliveness of its own: whether the entity is alive
  is decided as before (the latest of the edit clocks and the delete clock, an equal clock keeping the
  edit), and the DATA of every side, live rows and tombstones alike, joins field by field with the rules
  above. So an edit the delete swallowed comes back when a later edit resurrects the entity, in whatever
  order the three bundles arrive, and a delete that wins keeps the join of the rows it swallowed. See
  [Tombstones carry the last field values](#tombstones-carry-the-last-field-values) for the details
  (unknown values, the lifecycle tuple, what is logged). Every map key or id-list element that the
  tombstone held and the surviving row omits also gets a removal clock equal to the tombstone's
  `deletedAt`, copied from the data (never issued locally) and kept if the incoming clocks already
  hold a later removal, before the join, so the tombstone's old add of it cannot win; without it an
  older replica that still holds the id would add it back, because a missing clock is not a removal. A
  later add by anyone still beats it, keys the tombstone never had get nothing, and an atomic field (a
  bare clock on either side, or a value that cannot be merged per key) has no per-key removals to date.
  The same removals are dated when a live row meets an older tombstone. A tombstone WITHOUT values (a
  delete made before migration 48, a format 1 peer, a scan-detected delete) still behaves exactly as
  before: the delete keeps only clocks, the surviving row brings its own values only and every field the
  tombstone held a newer clock for is logged as an overwritten edit whose local value is unknown;
- grow-only-union tables: `INSERT ... ON CONFLICT DO NOTHING`, never an update, so a collision on
  `dedupe_key` keeps the first row;
- whole-row (`row_hlc`) tables: see [Pomodoro, AI proposals, objectives and results](#pomodoro-ai-proposals-objectives-and-results) and [Finance tables](#finance-tables-the-categorization-unit-and-statement-anchors);
- settings: per key by the settings registry rule (`lww` by key clock, `monotonic-max`,
  `non-empty-wins` by value, `per-year` by the dates each year carries, see
  [Multi-device sync](multi-device-sync.md#principle-answers-week-rows-and-year-settings)), written through the same settings writer as `updateSettings` so device keys
  are untouched. Secrets, device-scoped keys, unknown keys and keys of another domain are rejected by
  validation and re-checked by the apply step (`setting_not_syncable`).

A unique-key violation that reaches SQL still aborts the whole bundle with a `SyncApplyError` naming
the table and the index: `natural_key_collision` for a key the registry declares (the alias engine
runs first and resolves every collision it can see, so this is one it could not resolve),
`unique_violation` for any other key. Any other SQL error is `sql_error`. Nothing is skipped silently.

**Overwritten-edit log.** When a merge replaces a local value with a remote one, and the sender cannot
be shown to have seen the local value, a `sync_conflicts` row (`kind = 'overwritten_edit'`) is inserted
with the local and remote value and clock of that field or map key (`updated_at` and `created_at` are
never reported; a local side recorded as `"unknown": true` carries a clock only, see resurrection above). The id is derived from the entity, the field and both clocks, so applying the same
state again never duplicates it. Clocks alone cannot prove two edits were concurrent, so this is an
informational "may have overwritten" log: the sender "had seen" the local value when its entity carries
a clock of the same author at or after the local clock, which is how an ordinary later edit by a peer
that had synced is told apart. A peer that has overwritten every field of an entity leaves no such
evidence and is logged as possibly concurrent. Only the device whose value was replaced logs it; a
value that merely loses to a newer local one is not an overwrite. Overwritten setting values are not
logged (a setting entry carries no evidence of what the sender had seen).

#### Canonical identity: natural keys and aliases

Several synced tables have a unique key besides the primary key, so two laptops can mint different
ids for the SAME thing (two imports of one CSV: two `finance-txn` ids, one `(account_id, dedupe_hash)`).
Applying the peer's row by id used to hit the unique index and abort the bundle. The registry declares
every unique key (`naturalKeys`, compared by `registry.test.ts` with the migrated schema) and gives
each a `resolution`:

| Table | Natural key | Resolution |
|---|---|---|
| `finance_transactions` | `(account_id, dedupe_hash)` | `alias` |
| `finance_accounts` | `external_key` (partial) | `alias` |
| `finance_import_profiles` | `signature` | `alias` |
| `gtd_tasks`, `gtd_projects` | `source_external_id` | `alias` |
| `finance_category_suggestions`, `ai_proposals` | one `pending` per transaction / message and type or goal (partial indexes) | `pending-collision`: the later row clock stays pending, the other is expired (`apply-proposals.ts`) |
| `gtd_task_events` | `dedupe_key` | `union-dedupe`: the union keeps one row per key |
| `gtd_contexts` | `name` | `name-prompt`: see below |

**The alias classes** (`src/lib/sync/aliases.ts`, pure). The relation "these ids are one entity" is an
equivalence relation, not a map: with three laptops the aliases chain (`B -> A`, then `C -> B`). An
`AliasIndex` keeps the classes (union-find) and gives every class ONE root, the smallest id under plain
code-unit comparison (a total order, so every replica picks the same root whatever order it met the
pairs). `sync_id_aliases` stores one row per non-root member, always path-compressed
(`canonical_id` is the root; learning `B -> A` after `C -> B` moves `C` to `A`). Rows are grow-only
and only ever move to a smaller canonical id. `recorded_hlc` is informational: when the engine
records a pair it is the later of the two rows' row clocks (a clock some device issued, so `hlcHigh`
covers it; a fresh clock of the applying device only when neither row has one), and a class carries the LARGEST clock recorded for any of
its members. That keeps re-applying idempotent; replicas that learned the same class through
different histories agree on the value once they have exchanged.

**What runs, in the apply transaction, before any entity of the bundle is merged**
(`src/lib/sync/apply-aliases.ts`):

0. Stale local state is healed: a row left under an alias id, or a plain reference to one, by a
   write that was in flight (or a screen that still held the old id) when the alias arrived. One
   indexed lookup per declared plain reference; what it finds is moved like a new alias.
1. The bundle's `aliases` are learned (strict validation above) and every local id that stopped
   being a root is MOVED.
2. The bundle is rewritten through the classes ("alias on decode", below).
3. For each aliasable table, in registry order (so an account alias rewrites the bundle's transaction
   account ids before their keys are compared), the bundle's live rows are looked up by each declared
   natural key in batches (`alias-lookup.ts`, the key's own columns and `where` from the registry). A
   local row with a DIFFERENT id denotes the same entity; two rows of the bundle itself that share a key
   (re-deriving a hash can make two lines of one sender the same line) too. The pair is learned
   (canonical = smaller id), the local side is moved if it is the larger id, and the bundle is
   rewritten again.
4. The classes are written to `sync_id_aliases`.

**Moving local state.** A local row (or its tombstone) under an alias id is moved to its canonical id
THROUGH THE ORDINARY MERGE PIPELINE (`alias-sources.ts`), so there is no second copy of any merge rule:
the row, its clocks and its children are captured as an entity of the canonical id with every reference
rewritten, the old row, meta, snapshot and dirty mark are removed (no tombstone: the entity moved, it
did not die), and the entity is fed to the table's applier as if a peer had sent it. The applier
inserts it (a plain rename: same clocks, same row) or merges it into the row that already holds the
canonical id by the table's normal rule "as if the two had always been one row": field clocks
(`gtd_tasks`, `gtd_projects`), the lifecycle tuple, whole-row clocks (accounts, profiles), and for
a transaction the categorization unit with its splits as a SET. The winning unit brings its
splits; the losing copy's splits are deleted with their meta and snapshot. No clock is issued: a
captured entity carries the clocks the old row had, and an overwritten edit is logged like for any
merge. Two rows moving to one id are applied one after the other, in the order of their old ids.

**Reference rewriting coverage.** The places are exactly the registry's declared `references` whose
target table is aliasable (`reference-rewrite.ts`; `reference-rewrite.test.ts` builds one row per
declared reference from the registry and fails when a reference, or a new reference kind, has no
rewrite rule; `registry.test.ts` fails on an undeclared id-looking column). A rewrite of a row that
is not itself moving issues no clock and marks nothing dirty: the row keeps its clock (the
transformation is a function of the alias table) and its snapshot is refreshed to what the stamper
would store (`snapshot-refresh.ts`), so a verifying scan restamps nothing.

| Target | Reference | Kind | How it is rewritten |
|---|---|---|---|
| `gtd_tasks` | `gtd_tasks.parent_task_id` | soft | column |
| | `gtd_task_events.task_id` | soft | column; the union has no meta |
| | `gtd_task_events.dedupe_key` | derived (`embedded-id`) | the task id inside `weekly_carryover:<date>:<taskId>` is replaced; if the new key equals another event's the smaller event id stays |
| | `pomodoro_segments.task_id` | soft | column (running segments too) |
| | `ai_proposals.payload_json` | json-payload `$.taskId` | JSON path |
| | `ai_proposals.applied_entity_id` | polymorphic | column |
| | `calendar_sync_links.task_id` | soft (device-local) | `UPDATE OR IGNORE`: a link the canonical task already has for that occurrence wins |
| | `time_entries.task_id`, `time_allocation_rules.task_id` | soft (device-local) | column |
| `gtd_projects` | `gtd_tasks.project_id` | soft | column; the lifecycle tuple keeps its clock |
| | `recurring_task_templates.project_id` | soft | column |
| | `time_entries.project_id`, `time_allocation_rules.project_id` | soft (device-local) | column |
| `finance_accounts` | `finance_transactions.account_id` | soft | column, together with the hash below |
| | `finance_transactions.dedupe_hash` | derived (`account-dedupe-hash`) | re-derived for the canonical account |
| | `finance_merchant_memory.account_id`, `finance_account_balance_snapshots.account_id` | soft, part of the primary key | the row is re-keyed through the merge pipeline (two rows that become one key merge by their rule; statement anchors keep one standing anchor) |
| | `finance_recurring_series.account_id`, `finance_import_profiles.default_account_id`, `finance_import_batches.account_id` | soft | column |
| | `finance_rules.matcher_json` | json-payload `$.accountIds[]` | JSON path |
| `finance_import_profiles` | `finance_import_batches.profile_id` | soft | column |
| `finance_transactions` | `finance_transaction_splits.transaction_id` | soft | the splits travel with the winning categorization unit (above) |
| | `finance_category_suggestions.transaction_id` | soft | column; two pending suggestions for the canonical transaction keep the later one (`pending_collision`) |
| | `finance_transactions.transfer_group_id` | derived (`transfer-group`) | `transfer:<idA>:<idB>` is rebuilt from the canonical ids, sorted like the app builds it |

`finance_transactions.dedupe_hash` hashes the ACCOUNT ID together with the statement line, so when an
account becomes an alias the hash of its transactions is re-derived (the occurrence index, which is
not stored, is recovered by trying 0 to 256 against the stored hash). Without it the same statement
imported into two accounts that are one account would never collide on `(account_id, dedupe_hash)`
and a later re-import would insert duplicates. A hash that matches no index (a manual transaction, an
edited description) is left as it is. A transaction that, once moved, has the key of another
transaction becomes a transaction alias like any other pair (the account rewrite starts a nested move).

**Alias on decode.** A peer that has not learned an alias keeps publishing the alias id, in its own
rows and in the references of others. Before a change set is merged (`alias-decode.ts`), every entity
id, primary key (a composite key built from a reference is rebuilt), declared reference and union
row is mapped through the classes, so the merge only ever sees canonical ids. A tombstone for an
alias id becomes a tombstone for the canonical entity: it deletes it unless a later edit exists (edit
wins over delete). Rewriting can make two entities of one bundle name one id (the sender wrote a row
under an alias id after it learned the alias, or kept a tombstone for it): they are applied one after
the other in the order of their clocks, and a transaction version gets only the splits that named it
in the bundle as received. (A split id under both versions cannot occur: validation rejects a
duplicate entity id, and split ids are never rewritten.)

**Context names.** Context ids are already deterministic (`context:<slug>`), so two ids for one
name only arise from a rename (or a differently slugged creation). The engine does not decide it: the
local name stays (with the local clock of the `name` field), every other field of the update is
applied, a context that would have to be inserted under a taken name is not inserted, and an
unresolved `name_collision` conflict with a deterministic id records who holds the name
(`apply-names.ts`). The bundle is never aborted for it; the two laptops keep different names until
the user settles it. A rename must be unique; the discarded incoming context row is retained in the conflict so a blocked insertion can be restored.

**`resolveAlias(db, entityType, id)`** (`alias-store.ts`) follows the alias table for an id read from a
payload that predates an alias. Sync code rewrites references eagerly, so it has no consumer of its
own; product code that reads an id out of an old AI message body (`priorities[].taskId` in an
immutable `ai_messages.body_json`) can use it.

Limits and open points of this build:

- A tombstone carries no natural key, so a delete made before either laptop knew that two copies
  were one entity names only the id that was deleted; the other copy survives. Once the alias is
  known a tombstone of either id is a tombstone of the entity. Once deletes are in play, the order
  in which bundles are applied can matter for a single pass (a randomized run with deletes saw about
  3 seeds in 100 differ after one pass); every such case heals once the replicas exchange.
- Healing of stale local writes covers plain references and rows under alias ids; ids inside JSON
  documents and derived keys written after the alias are rewritten on the receivers (decode) but not
  on the writer until the next alias involving them.
- Which of two events with one `dedupe_key` survives is the union's business (the first a replica
  holds stays), so replicas can keep different event ids for the same key.
- Merging two projects does not renumber the Planned queue: tasks of both can share a
  `planned_order` until the next reorder.
- A transaction alias is a normal merge: a delete of one copy followed by an edit of the other
  follows the usual edit-wins rule on the entity's clocks, and an unresolved `terminal_divergence`
  keeps the deterministic id it was raised with (its `entity_id` is rewritten to the canonical id).
- The hash re-derivation is best effort (above). It costs about two hashes per row when the stored
  hash matches an occurrence index, and up to 257 per row when it matches none (2,000 such rows took
  about 5.7 s); the chunked apply bounds it to a few hundred rows per writer slot
  ([Chunked capture backfill and chunked apply](#chunked-capture-backfill-and-chunked-apply)), and a
  future manual-entry path that stores its own hashes should cap or cache the search.
- A first merge of years of statements costs about two statements per collision, linear in their
  number (measured on an in-memory database: 5,000 collisions 11,119 statements and about 1.7 s;
  20,000 collisions 44,340 statements and about 7.8 s). The engine applies a bundle that large as
  chunks of a few hundred rows (measured in the chunked-apply section below), so no writer slot
  holds the queue for more than a fraction of a second in process. `canonical-identity.scale.test.ts` pins the statements per collision and
  `collections.test.ts` pins the helpers the path uses as linear.
- A stale task card saved under an alias id fails with `UNIQUE gtd_tasks.source_external_id` (the
  edit is rejected with an error, nothing is lost, and the next apply moves nothing because the
  save never happened); the UI slice should handle that error.
- `calendar_sync_links.task_id` is rewritten with `UPDATE OR IGNORE`: if a device had links on both
  copies of a task (calendar sync is off by default), the link of the alias copy keeps pointing at
  the alias id, and `healStaleLocalState` re-processes it on every apply without changing it.

#### Pomodoro, AI proposals, objectives and results

These tables were refused until the references slice; each now has a convergent rule. Sync is still
not user-enabled.

**Row-clock merge** (`merge-row.ts`, pure; `apply-rows.ts` is the glue). Capture stamps these tables as
a whole row (one `row_hlc`, a content hash, no field clocks), so the merge is whole-row: the state of
an entity is a live version (row and clock) or a tombstone, and the greatest state of a total order
wins, which makes the merge a join over one entity's live states: the later clock wins; an edit with a
clock equal to a delete's keeps the row (edit wins over delete); between two live versions a
table rule may rank first (terminal status), then the later clock, then the smaller canonical JSON.
The winner brings all its columns; a column the sender lacks keeps its local value. It is not a join in
every case: a tombstone of these tables carries no row (field-clock tables keep their last values since migration 48), so resurrection is not a join, and a
joined column (a segment's `ended_at`) is lost when a tombstone sits between two versions, so three
versions are not guaranteed to give one result in one pass in every order. In both cases replicas
converge once they exchange. The stored snapshot is the
content hash of the row as the stamper decodes it, so a verifying scan restamps nothing.

**Pomodoro** (`merge-pomodoro.ts`, `row-filter.ts`). Only TERMINAL sessions (`completed`, `cancelled`)
and the segments of a terminal session are published or accepted; a running or paused timer belongs to
the laptop it runs on and never leaves it, and neither do its segments or their metadata.

- Publishing is a function of the row's current state, not of when it was last stamped: the change
  set is the full state, so the first publish after a session completes carries it and every one of
  its segments although their clocks are older. Running or paused sessions keep being stamped
  locally (capture is unchanged) and simply are not read.
- Tombstones of Pomodoro rows are NOT published. A tombstone has no row, so nothing proves the row was
  ever terminal, and publishing it could reveal that a timer's segment existed; the private side is
  chosen. No product path deletes a terminal session or a segment of one (the only delete site removes
  a placeholder segment of a running or paused session), so nothing is lost today; a future
  delete-history feature must carry the session id in the tombstone first. Applying a tombstone from
  a peer is supported (edit wins over delete by clock) and tested with hand-built bundles.
- Applying: a bundle row for a non-terminal session, or a segment of a session the bundle carries as
  non-terminal or deleted, is refused for the whole bundle with `row_filter_violation` (checked before
  a writer slot is taken). A segment whose session is neither in the bundle nor a terminal session here
  is refused the same way; one whose session the bundle carries but this laptop deleted (its delete is
  later) is skipped with an informational `orphaned_child` conflict, so one laptop's delete never makes
  every later bundle from the other fail.
- A LOCAL running or paused timer is never touched: an incoming session with its id, a segment of it,
  or a delete of either aborts the bundle with `local_timer_conflict` (impossible between honest
  peers). Pulling the other laptop's completed sessions never changes the local session itself
  (`getPomodoroState().activeSession` stays the local one, given consistent clocks, see the last bullet) and counts toward the day: `computeDailyPomodoroStats` and the suggested `pomodoris` metric read all
  sessions.
- Two versions of one terminal session or segment (only a hand edit or a bug produces them): whole-row
  last-writer-wins; the loser's device logs an `overwritten_edit` with `field = "(row)"` (the whole
  row) when the replaced version carried a clock issued by that device (a version that had itself
  arrived from the peer and is replaced by that peer's later edit is ordinary propagation and is not
  logged; this holds for every whole-row rule, see the next section). A segment's `ended_at` is joined across both versions instead: non-null beats null, and two
  different ends keep the later timestamp, so the result does not depend on which version is newer.
  Delete against edit follows the clocks; because deletes are not published, a delete on one laptop
  never reaches the other: if the delete is later the session stays deleted only on the laptop that
  deleted it (known limit, no product path).
- Known limit, wall-clock skew: remote sessions feed the local cycle and idle-reset logic
  (`buildPomodoroState` / `shouldResetPomodoroCycleAfterIdle` in `engine.ts` read every session). With
  a laptop whose wall clock is far from the other's, a remote session can look like activity in the
  future or past and trigger an idle reset, so a live local break can be auto-completed
  (`completeExpiredPomodoroSessionsInternal`). A running focus is not affected (a live focus is never
  reset). The timer rows themselves are never modified by a pull.

**AI proposals** (`merge-proposal.ts`, `apply-proposals.ts`). Rows are whole-row too.

- A terminal status (`accepted`, `dismissed`, `expired`) beats `pending` whatever the clocks say, and
  brings its whole row (`decided_at` and `applied_entity_id` describe that decision). Two different
  terminals keep the smaller status (`mergeTerminalBeatsPending`: `accepted` before `dismissed` before
  `expired`) and write an unresolved `terminal_divergence` conflict (`entity_type = 'ai_proposals'`)
  with an id derived from the proposal alone. The replica that first meets both rows logs it (usually
  the one that adopts the winner); the other learns of it when conflicts travel in the personal bundle. An explicit user choice takes precedence over that provisional terminal tie-break.
  The same status on both sides, or two pending rows: the later clock.
- The registry's two partial unique indexes allow one pending proposal per message and type (and per
  message and goal for `goal_evaluation`). Two pending proposals for one key created on two laptops are
  resolved without the alias engine: among the incoming row and every stored pending row that shares a
  declared pending key (found with the index's own `where` and key expressions from the registry), the
  later row clock (then the greater id) keeps `pending`; every other one is stored as `expired`
  (same id, same clock, every other column kept) and a `pending_collision` conflict (informational,
  deterministic id) records it. It is stored, not dropped, so every replica holds the same rows, and
  because terminal beats pending a replica that still holds the loser as pending converges to
  `expired` whichever order things arrive in. The bundle never aborts for this; any OTHER unique
  violation still does (`natural_key_collision` / `unique_violation`). Pending suggestions compose with
  canonical identity: a suggestion of an aliased transaction is rewritten to the canonical transaction
  first, and the pending rule then decides between two pending suggestions for it.
- `ai_messages` is a grow-only union table applied BEFORE `ai_proposals` in the same bundle. A proposal
  whose message is not here is skipped (nothing written, `orphaned_child` conflict) without aborting the
  bundle, and a later bundle that brings the message applies it; re-applying is a no-op. The task id in
  `payload_json.taskId` and `applied_entity_id` of an aliased task are rewritten to the canonical id
  (`goalId` names annual goals, which are never aliased).
- Within one bundle, decided (terminal) proposals are applied before deletes and before pending ones,
  so a replica that holds P1 pending and receives {P1 accepted, P2 pending} never expires anything
  against a P1 that is about to stop being pending; a replica without P1 ends in the same state.
- Deletes. No current code path deletes a synced proposal: `clearPendingAiProposals` has no callers, and
  `saveCoachPulseEpisode` only deletes pending rows of the message it has just inserted. The merge still
  handles tombstones: a pending proposal follows the clocks (a later delete removes it everywhere, a
  later edit keeps it), and every terminal proposal (`accepted`, `dismissed`, `expired`) beats any tombstone whatever the clocks
  (`survivesDelete`), because the app only ever deletes pending rows, so a delete racing a decision means
  the deleter had not seen it. A row the engine itself expired for a pending collision is terminal too, so
  it also survives a later delete of the pending row it came from; whether a replica derived it before or
  after the delete arrived can differ in a single pass, and replicas agree exactly once they exchange.

**Objectives and results** (field-clock, `weekly_objective_results` is `ON DELETE CASCADE` of
`weekly_objectives`; `apply-references.ts`). Merged per field like the other personal tables, plus:

- Parents are applied before children; deletes of parents run after every table was applied (so
  children are deleted first). The parent row a bundle deletes stays until then.
- Parent tombstone wins, local children exist: the apply deletes the children itself and writes their
  tombstone meta in the same transaction (`deleted_at = row_hlc` = the parent's `deletedAt` when that is
  later than every clock the child retains, otherwise a clock issued by the APPLYING device; field clocks
  kept, snapshot dropped). Capture-off cascades therefore never leave "live meta, no row".
- A child edit that arrives for a parent that is deleted (here, or in this bundle) is not inserted: the
  child ends as a tombstone STRICTLY later than its own newest edit (an equal clock would keep the
  edit): the latest delete the child or its parent already has when that is later than the edit,
  otherwise a clock issued by the applying device, and an `orphaned_child` conflict (informational, one per child) records the
  discarded row. "Edit wins over delete" applies to the PARENT: a parent edit later than its delete
  resurrects it, and children whose own edit is later than their tombstone come back with it. A
  child whose parent was never heard of is skipped (nothing written, `orphaned_child`) and applied by the
  bundle that brings the parent. A child listed before its parent in a bundle is fine.
- The tombstone clocks the apply invents are never derived from another device's clock (for example
  "the child author's counter + 1", a value that author issues itself next and that would tie with its
  own edit). They are drawn from the applying device's clock store inside the apply transaction, after
  the bundle's clock was absorbed, so they are unique to that device and later than everything in the
  bundle; only `sync_identity`'s clock state moves (no dirty mark, no `change_counter`), and nothing is
  issued when a delete that outranks the edit already exists, so re-applying a bundle changes nothing.
  Consequence: replicas that each had to invent the tombstone of the same child hold different, all
  valid, clocks until they exchange; tombstone against tombstone keeps the later, so they converge
  (`references.convergence.test.ts` and `classes.convergence.test.ts` compare tombstone clocks masked in
  one pass and exactly after the exchange).
- Known limit: an invented tombstone (the forced one for a child edit that arrives for a deleted parent,
  or the cascade tombstone of a child edited after the parent's delete) is dated at the APPLYING
  device's clock when it applies. Every concurrent child edit dated before that tombstone is lost once
  the parent comes back (a later parent edit resurrects it, and the child tombstone outranks the older
  edit), including edits made after the parent's delete that this device never applied inside the
  window, and wall-clock skew on the applying device widens this. The replicas that applied the child
  edit while the parent was gone drop it; the others keep it until they hear the tombstone, which then
  wins everywhere. It can happen with just two laptops (A deletes the objective; B edits a result and A
  applies that bundle; B then edits the objective and A applies the new bundle: the result was dropped
  while the objective was gone). Deleting an objective is rare and results are small, so this was
  accepted (the dating rule is deliberate) rather than carrying orphaned child values.
- What the fresh clock fixes. An earlier version dated these tombstones as "the child author's newest
  clock + 1 counter". The scenario a review described for it (a child that survives its deleted parent
  forever) does not reproduce: foreign keys are enforced and the forced-orphan rule tombstones any
  child whose parent is gone, so such a child cannot stay. The real flaw was a duplicate clock: the
  invented tombstone could equal a clock the child's author issues itself next, and an equal clock ties
  with that edit. The tombstone is now drawn from the applying device's own clock store.

#### Finance tables, the categorization unit and statement anchors

All finance tables and `ai_memories` are merged now (they were refused until this slice). Sync is
still not user-enabled. Pure rules: `src/lib/sync/merge-finance.ts`; glue: `apply-finance.ts`
(transactions, splits, anchors), `apply-rows.ts` (everything else) and `apply-proposals.ts`
(pending suggestions); capture: `capture-finance.ts`.

**Plain rows** (`finance_people`, `_accounts`, `_categories`, `_rules`, `_merchant_memory`,
`_budget_entries`, `_budget_months`, `_recurring_series`, `_import_profiles`, `_import_batches`,
`ai_memories`; rule `generic-row`): whole-row last-writer-wins by row clock, the row's clock then its
smaller canonical JSON; edit wins over delete (a delete wins only with a strictly later clock); the
replica whose OWN value was replaced logs an `overwritten_edit` with `field = "(row)"`; the one that
keeps its value, and a receiver whose replaced version had itself come from a peer (a rename, a rule
counter bump, any ordinary propagated edit), log nothing: `merge-row.ts` reports an overwrite only
when the replaced row clock was issued by the applying device (the device id of the HLC against
`sync_identity`), otherwise whole-row last-writer-wins plus the flag would add a conflict row for
every propagated edit (`created_at` and `updated_at` alone are never a conflict, so two laptops that seeded the
same default categories do not conflict). Consequences worth knowing: counters that change on every
classification (`finance_rules.applied_count`, merchant-memory hit counts) merge with the whole row,
so a concurrent edit of the same row on the other laptop can lose one of the two; the rule and memory
JSON columns (`matcher_json`, `actions_json`) embed account, person and category ids; the ids of an
aliased account (`matcher_json.accountIds[]`) are rewritten to the canonical account.
`finance_recurring_series` has no natural key: two laptops that detect the same series independently
hold two rows after a merge (unconfirmed ones are removed by the next detection run).

**Import undo.** `undoFinanceImportBatch` hard-deletes the batch's non-`user` transactions (with their
splits and suggestions) and never touches the batch row, so a batch is not marked undone and its
counts stay as the import wrote them on every laptop. The deletes are ordinary tombstones: a
categorization of the same transaction on the other laptop whose clock is at least as late as the
undo resurrects the transaction (with its categorization and splits) on both laptops, one with an
earlier clock loses to the undo. The batch row is still the latest batch and still `completed`, so
the batch can be undone again, but only a row that is not `user`-categorized can be removed that way:
a row brought back by a rule, a reclassify, a note or any other edit is deleted by the second undo,
while a row brought back by a MANUAL categorization stays, because undo deliberately refuses
`user`-categorized rows (`refusedUserCategorized`) and the finance store has no other transaction
delete. That is the user's explicit choice (a manual categorization after an undo says "keep this
one"); the spec's "recoverable by undoing again" holds only for the non-`user` case. Both cases are
pinned in `finance-sync.scenarios.test.ts`.

**Categorization unit** (`finance_transactions` + `finance_transaction_splits`). The unit is
`{category_id, category_source, has_splits}`, the two descriptive columns the same decision writes
(`category_confidence`, `categorized_at`; a deliberate extension of the spec so a row never shows the
confidence of another decision) and every split child. Encoding, in the transaction's
`sync_entity_meta.field_clocks_json`: `categorization` (the clock `c` of the write),
`categorization_base` (`base_hlc`: the unit clock the capturing device held, absent for a creation)
and `categorization_user` (`p`: the clock of the latest `user` decision in the write's history).
Every other column keeps the row clock.

- *Order.* Units compare by `(p, c)`, then by the smaller canonical payload JSON: a total order, so the
  merge is a max and replicas converge in any arrival order (a randomized 3-replica test applies every
  permutation, grouping and repetition). A `user` write has `p = c`; an automatic write (`rule`,
  `memory`, `seed`, `ai`, `default`) inherits the `p` of the unit it replaced. Hence: a write that saw
  another (the device holds the maximum of everything it merged) wins even when it is automatic, which
  is the spec's example (B categorizes with splits as `user`; A receives it and removes the last
  split, which resets the parent to `default`; A's reset inherits B's `p` and has a later `c`, so it
  wins and B's old children are not restored when B republishes an unrelated edit); a peer
  republishing an unchanged row carries its old unit clocks and loses to any later write; of two
  concurrent writes a `user` one beats an automatic one whatever the clocks, and of two concurrent
  `user` writes the later HLC wins. The spec's pairwise wording ("if one write's `base_hlc` is at or
  after the other's clock it saw it and wins, otherwise compare sources") is not used as the order
  itself because it is not transitive: with a `user` write Y, an automatic X that saw Y and a later
  automatic Z that saw neither, X beats Y, Y beats Z and Z beats X, so the result would depend on the
  order the writes arrive in. `categorization_user` carries the same intent transitively. It differs
  from the pairwise rule only when `base >= c` numerically without the writer having seen the other
  write (a laggy laptop's older `user` decision still beats a newer automatic stage that never saw
  it).
- *Row versus unit.* The row winner (row clock) brings the non-unit columns; the unit winner brings
  the five unit columns and its clocks; the two may differ (an unrelated edit on one laptop and a
  categorization on the other both survive). The stored meta keeps the row winner's `row_hlc` and the
  unit winner's unit clocks.
- *Children travel with the unit as a set.* After the transaction merge, the unit winner decides the
  children: a remote winner (or a freshly inserted transaction) replaces the local set by the bundle's
  live children of that transaction (rows, meta with the child's own `row_hlc`, snapshot; local
  children the bundle does not carry are deleted with their meta, no tombstone); a local winner or the
  same write keeps the local set and ignores the bundle's children; a deleted transaction keeps none.
  Two sets are never mixed. A split whose transaction the bundle does not name is skipped with an
  informational `orphaned_child` conflict and never aborts the bundle (the bundle that brings its
  transaction brings it again). A split tombstone from a bundle is ignored.
- *Conflict log.* When a remote unit replaces a local `user` decision that the remote write had not
  seen (`categorization_base` before the local clock), the content differs and the local decision was
  issued by this device, the replaced replica logs an `overwritten_edit` with `field = "categorization"` (the payload and the splits of each
  side). An ordinary later edit by a peer that had synced, and an automatic value that lost, are not
  logged.
- *Re-categorization by the app keeps working*: the import pipeline (rules, memory, seeds, transfers),
  `reclassifyFinancePending`, AI results and `saveTransactionSplits` all write through the same
  columns and are stamped by the diff. One store change makes that cheap and safe: a classification
  pass that decides exactly what a row already says no longer writes it (no `updated_at` bump) and no
  longer bumps the matching rule's `applied_count` / `last_applied_at` (both stores, same behavior),
  so a re-run of the rules with nothing new stamps nothing and cannot win over a concurrent edit of
  another column on the other laptop. A pass that does change a row still rewrites it whole.
- *Not a join across a tombstone that is later resurrected*, like every row-clock merge: replicas
  converge once they exchange.

**Category suggestions** (`finance_category_suggestions`, monotonic status; same machinery as AI
proposals). A decided suggestion (`accepted`, `corrected`, `dismissed`, or `expired` by a collision)
beats `pending` whatever the clocks and beats any tombstone (the app only deletes pending
suggestions when a transaction is categorized, so a delete racing a decision means the deleter had not
seen it; the suggestions of a transaction removed by an import undo can therefore survive on a laptop
that decided them, harmlessly: decided suggestions are only read as dismissal memory by merchant and
category, never joined to their transaction). Two different decisions keep the smaller status
(`accepted` < `corrected` < `dismissed` < `expired`) and write an unresolved `terminal_divergence`
conflict, except that a user decision silently beats an engine `expired`. Two pending suggestions for
one transaction (the partial unique index `uniq_finance_suggestion_pending`) are resolved without the
alias engine: the later row clock (then the greater id) stays `pending`, the other is stored as
`expired` (a status the app itself never writes and the TypeScript type does not list; consumers read
`pending` and `dismissed` only) with an informational `pending_collision` conflict; the bundle never
aborts for it. Decided suggestions are applied before pending ones within a bundle. Known limit:
the expiry is sticky, so if the contender that took the slot is later decided or deleted on another
laptop, a replica that resolved the collision first holds `expired` where one that heard of the
decision first holds `pending`; they agree as soon as they exchange (the terminal status spreads). A
suggestion whose transaction has not arrived is stored (there is no foreign key) and fills in later.
Two more consequences of the sticky `expired`: it survives every delete (it is a decided status), and
rows can accumulate when several laptops each create a memory or rule suggestion for the same
transaction during a reclassify (one stays `pending`, each other one becomes an `expired` row that
is never removed). The randomized convergence tests (`classes.convergence.test.ts`,
`finance.convergence.test.ts`) are deterministic only for their committed seeds: ids are random UUIDs
and finance timestamps use the real clock, and the order dependence of a sticky `expired` makes
roughly 1-2% of other seeds fail a one-pass comparison (always healed by an exchange).

**Statement balance snapshots** (`finance_account_balance_snapshots`, `rowFilter` `source =
'statement'`). Only statement snapshots are published or accepted; `derived` rows (rebuilt by the daily
job) and their metadata never leave the machine, and a bundle row with another `source` aborts the
bundle (`row_filter_violation`, checked before a writer slot is taken; `manual` is declared by the
TypeScript type but nothing writes it). No tombstones are published or kept for this table. A
statement row beats a `derived` row at the same key whatever the clocks (the daily job never
overwrites a statement either). The statement import keeps ONE standing anchor per account (it deletes
the previous one) and re-bases `finance_accounts.opening_balance_minor`; because that delete is never
published, apply keeps, per account, the anchor with the later row clock (then the later statement
date): an incoming anchor that a local one beats is not stored, one that beats the local ones replaces
them with their meta and snapshot. Interplay with the account row: the re-based opening balance
travels in the `finance_accounts` row (whole-row last-writer-wins) and the anchor in its own row; the
merge does not recompute the opening balance, so after a merge that brings transactions dated before
the statement date from the other laptop the displayed balance on that date is off by their sum until
the next transaction write, import, undo or statement on either laptop re-anchors with the merged
set (`reanchorStatementAccounts`); this is the same "merge runs no domain side effect" rule as the
Planned-queue repair for tasks.

**Settings.** The finance-domain keys merge through the settings path (`updateSettings` stamps them
under `entity_type = 'setting'`) and travel only in the finance bundle.

**Privacy.** Finance and personal tables never appear in a `gtd` change set and are refused when a
`gtd` change set names them (`table_not_in_domain`, also for a finance bundle relabeled `gtd`);
`finance_alert_notifications`, derived snapshots and every secret never leave the machine; the tests in
`finance-privacy.test.ts` replay all of this with a gtd-only replica whose database ends with no
finance or personal row and no sidecar row of such an entity.

#### GTD task and recurring template rules

`gtd_tasks` and `recurring_task_templates` keep the generic per-field / OR-set merge for everything
that is not lifecycle (`title`, `notes`, `context_ids_json`, `deadline`, ...) and replace it for the
lifecycle (`src/lib/sync/merge-task.ts`; glue in `apply-gtd.ts`). The rules are pure and order
independent (`merge-task.test.ts` checks commutativity, idempotence and three-way associativity over
random states).

- **Lifecycle tuple.** `{status, bucket, completed_at, scheduled_for, planned_order, project_id}` merges as
  ONE unit; its clock is the newest clock of any member and the winner's member clocks (not a maximum)
  are kept. `project_id` is in the unit although the mobile spec lists it as an independent field: a
  planned task's order only means something inside its project, and with `project_id` merged on its
  own the "planned task lost its project" demotion fires in one merge order and not in another. The cost: a
  project re-filing racing a bucket change competes with it as a whole (the loser is logged). Order of
  the unit: (1) a terminal tuple (`completed`/`cancelled`) beats an active one whatever the clocks (terminal
  is absorbing: nothing in the app reopens a task), (2) the later tuple clock, (3) the smaller canonical
  JSON. The device whose bucket/schedule move lost logs an `overwritten_edit` with `field = "lifecycle"`
  (both tuples). A planned-order change alone, and two completions of the same task, are never logged.
- **Complete against cancel.** The later decision (tuple clock) is the provisional winner, the same on
  every replica, and `completed_at` is the winner's (a cancelled task has none). Each device also writes
  a `sync_conflicts` row `kind = 'terminal_divergence'` (`entity_type = 'gtd_tasks'`) with both tuples,
  unresolved. Its id is derived from the task alone (and the due date for an occurrence), so re-applying,
  republishing, or resolving later never creates a second one. The user can select either recorded outcome; the concrete decision and its HLC travel with the conflict, and the chosen tuple is applied on peers. Recurring conflicts retain the matching task snapshot when available so the chosen completion timestamp is preserved.
- **Normalization.** After the merge the row gets the save-time invariants of the app, as a pure function
  of the merged row so every replica agrees; it writes no clock and is re-derived by every merge: an
  active `planned` task needs a `project_id` that is not known to be deleted (a tombstone in
  `sync_entity_meta`; a project that has not arrived yet is NOT gone), else it is demoted as the desktop
  does (`next_action`, no scheduled date, no order); an active `scheduled` task needs `scheduled_for`,
  else `next_action`; `planned_order` exists only in the `planned` bucket. A completed planned task keeps
  its order, as on the desktop (`adjustPlannedFieldsForSave` retains it).
- **Planned queue.** Tasks merge one by one, so two laptops that reordered (or both appended) can leave
  duplicate `planned_order` values. When a project's active queue has a duplicate or missing order, the whole
  queue is renumbered `0..n-1` with `compactPlannedOrders` (same function and tie rules as the desktop),
  in memory before anything is written. Gaps are left alone. A re-applied bundle is idempotent except
  for this repair: it may renumber `planned_order` again (the stored orders and the incoming ones then
  disagree at the same clock), which settles after at most two applies and never produces an endless
  republish loop (a re-apply writes no clock). A deleted task keeps the repaired order among its tombstone's
  values, so that one value can move the same way: the re-apply then reports the tombstone as applied, once.
  The renumbering of the receiver's OWN queue members (rows the bundle does not carry) is written in
  batches of 250 rows per statement (`CASE id WHEN ... THEN ...`, `writePlannedOrders` in `apply-support.ts`),
  the same final rows as one `UPDATE` each: one incoming task that sorts ahead of a 5,000-task local queue costs
  about 100 statements in all (5,080 when each member was rewritten alone), `apply-chunked.scale.test.ts`.
  Renumbering writes orders without a clock, so it is not a join: replicas that repaired different
  intermediate states can hold different orders until the next exchange, which resolves the tie by the
  smaller tuple and repairs again. The order is cosmetic; no edit is lost.
- **Recurring instances** (`is_recurring_instance = 1`, id `recurring-task:<templateId>`, advanced in
  place). `recurrence_due_date`, the lifecycle tuple and `pending_past_recurrences` are scoped to an
  occurrence and RECOMPUTED after the occurrences merged, never merged: the due date is the latest
  occurrence; the tuple comes from the row(s) at that epoch whose status agrees with the merged outcome
  (a row from an older epoch contributes no lifecycle); the backlog is the number of `missed`
  occurrences after `cleared_through_date`. Title, notes, contexts and project merge per field. A
  template touched by the bundle's sidecars is recomputed even when the bundle carries no entity for it.
- **Occurrences** (`recurrence-occurrences.ts`). Per `(template_id, due_date)` a record has an outcome
  `active`, `missed`, `completed` or `cancelled`. Join: a user outcome beats `missed`, which beats `active`,
  whatever the clocks; then the later `outcome_hlc`; at an exact tie `completed`, then the larger device
  id. Complete against cancel is the same provisional-winner-plus-`terminal_divergence` rule. The clear
  watermark is a plain maximum.
- **Template.** Generic per field, except `last_generated_for_date`, which is the latest occurrence
  (when the template has any). `pending_missed_occurrences` stays a per-field value: it is a write-only
  mirror nothing reads.

Capture of the sidecars (`capture-recurrence.ts`, called by the stamper inside the same transaction,
derived from the snapshot diff of the instance row, not from the generators; the sidecars have no capture
triggers, so nothing is marked dirty and `change_counter` still grows once per stamped entity): a new
instance records its due date with the outcome its status shows, and an existing backlog of N as the N
due dates of the template's schedule before it, `missed`; a due date that moves forward `D1 -> D2` records
`D1` as `completed`/`cancelled` (if the row was in that state), then marks `missed` the passed-over dates
(`D1` itself when it was still active, plus every due date of the template strictly between them;
generation collapses a gap into one instance), bounded by the row's own backlog growth (see the limits
below), and `D2` as `active`;
leaving a terminal state also moves the clear watermark to `D1` (the desktop forgets the older backlog
when it generates the next instance). A due date that moves backwards (an early generation pulled back)
records only the new date. Same due date: a status that turns terminal records the outcome; a backlog that
goes from `N > 0` to `0` moves the watermark to the latest known `missed` date. Writes are joins, so an
unchanged outcome is not rewritten. `backfillSyncCapture` also records the baseline for instances that
have no record (stamped before the sidecars existed), once, bumping `change_counter` by one.

Time zones. Generation reads the device's local day, so a laptop whose day is behind another's sees
an instance the other one generated as "from the future". `prepareRecurringGeneration` then either pulls
it back to an earlier due date or, when there is none (the first occurrence), cancels the row and clears
the template's `last_generated_for_date`. That cancellation is bookkeeping, not a decision. Capture
recognizes it by its signature, a `cancelled` instance whose template watermark is cleared. The watermark
alone is not proof, because it is also `null` after a STALE editor (a template card loaded before the
template's first generation) saves the template with the `lastGeneratedForDate: null` it holds; pause /
resume and a fresh card keep it, and a user's own cancel leaves it set. So the two evidences are used
where they are sound: the stamp of a status that has just turned `cancelled` must also be due AFTER the
capturing laptop's local today (`getTodayDate()`, the generator's own source; branch 1 only runs then),
so a user's cancel of an instance that is due today or earlier is always recorded; residue already in a
snapshot or a row (a first stamp, the baseline pass, the forward advance below) is decided by the cleared
watermark alone, on, before or after its due date. A user CAN cancel a future-dated instance that reached
a lagging laptop through a merge; combined with a stale-editor null watermark that rare case is dropped
as a pull-back, and so is a user's cancel first seen by the stamper or the baseline pass while the
watermark is null (documented limits). A dropped or detected pull-back records no outcome and no clear.
When that laptop's generator later builds the next instance on the same row id,
the stamp sees a `cancelled` snapshot whose occurrence was left `active` or unrecorded: the date is
passed over (`missed`, counted in the backlog) like any active one, never upgraded to a user cancel.
The recorded occurrence stays `active` (or whatever a peer recorded, such as a completion), and the
merge trusts a recorded occurrence over a row's own status (a row's status only stands in when no record
exists), so a cancelled residue row is outvoted and every laptop ends with the occurrence it should. A
pull-back to an EARLIER due date is not undone the same way: the occurrence of the later date stays
`active`, so every merge restores the later date on the lagging laptop and its next generation pass
pulls it back again, until its local day catches up. That churn rewrites the row each sync (cosmetic),
and used to append a task event every time. `buildLifecycleEvents` now gives the events of a recurring
instance whose due date moved backwards a stable `dedupe_key`
(`<type>:pullback:<taskId>:<dueDate>`), so the first pull-back records its one event exactly as before
and the repeats are dropped by `persistEvents`' existing `ON CONFLICT(dedupe_key) DO NOTHING` (also in
the union apply). This touches product code that exists independent of sync
(`src/lib/gtd/engine.ts`); behavior for every other write is unchanged.

Other known limits:
- An advance records as `missed` only as many of the passed-over due dates as the row's own
  `pending_past_recurrences` grew (moving on from a completed or cancelled occurrence counts the whole new
  backlog), the latest ones first. Several advances collapsed into one stamp (capture disabled for a while,
  a failed flush) therefore cannot record an occurrence the user completed in between as missed; the dates
  before are simply not recorded. A gap longer than 3660 days is not expanded.
- The occurrence sidecars grow by about 365 rows a year per daily template, and the whole set travels in
  every `gtd` bundle; the size is to be measured in the transport slices.
- Merging does not run `reconcileProjectPlannedTasks` (the desktop's "promote the first planned task when a
  project has no next action"), so a merged project can sit without a next action until the next local
  mutation of that project.

Sync must still not be user-enabled before the remaining slices (engine, transport and UI) land.

Test-only clock: `TauriSqliteRepository` takes an optional third constructor argument, the wall clock
(epoch milliseconds) behind every sync clock it issues (default `Date.now`). Production never passes it;
the harness gives each simulated laptop its own.

### Tombstones carry the last field values

Migration 48. Before it a tombstone was only `deleted_at` plus the field clocks the row had, so a delete that
raced edits from two laptops that had not seen each other could lose one of them across a later resurrection
(logged as an overwritten edit whose local value was unknown). Now the tombstone of a FIELD-CLOCK entity
(`gtd_tasks`, `gtd_projects`, `gtd_contexts`, `recurring_task_templates`, `daily_entries`, the reviews, goals,
objectives and results: the tables that merge per field) also keeps the deleted row, so a tombstone and a live
row are two versions of the same entity and join the same way. Row-clock tables (finance, Pomodoro, proposals,
...) keep a tombstone without values: their merge compares whole rows by one clock, which is a total order that
needs no value.

**Where the values live.** `sync_entity_meta.deleted_row_json`: the deleted row by column name, with the raw
stored values (text, finite number or `NULL`, JSON columns as the text the table held), canonical JSON. `NULL`
means UNKNOWN. A row that exists again clears it (`INSERT OR REPLACE` of the meta row writes no value for a live
entity). The clocks that describe the values are the tombstone's `field_clocks_json`, as before.

**Capture.** The delete triggers of the field-clock tables (`AFTER DELETE`, and the delete mark of a rewritten
key) record `json_object(<every live column>, OLD.<column>...)` in `sync_dirty.old_row`; a repeated delete mark in
one transaction keeps the row of the last one, an `upsert` mark never reads it, and a statement made while a merge
applies records nothing. A table needs at most 60 columns for this (`MAX_OLD_ROW_COLUMNS`; every field-clock
table is far below it and has no BLOB column, both pinned by `capture-install.test.ts`). The stamper reads
`old_row` only for a row that is gone and writes it with the tombstone:

- an edit made earlier in the SAME transaction was never stamped (stamping happens once, at the end), so the
  stamper first stamps it with a clock of its own, then the delete one clock later: the values and the clocks
  describe one state, and the edit is part of what a resurrection recovers. (The recurring-instance sidecars are
  not told about such an intermediate edit: a task completed and deleted in one transaction records no
  occurrence outcome, as before.)
- a cascade (`weekly_objectives` -> `weekly_objective_results`) fires the child's delete trigger, so a locally
  cascaded child keeps its values; a child tombstoned by a MERGE (`apply-references.ts`) keeps the row it had;
- a mark without a row (made before migration 48, or by the verifying scan for a delete no trigger saw: the scan
  only upserts the mark's `op`, it no longer replaces a pending mark) stamps a tombstone of unknown values.

**Change set and bundle versions.** This build writes format 3 and reads formats 1, 2 and 3.
Format 2 added `deletedRow` for field-clock tombstones; a format 1 tombstone has unknown deleted
values. Format 3 adds the per-domain conflict sidecar, including the HLC of a resolution. Older
builds reject the new format at the manifest gate and ask for an update. An updated manifest can
still reference older domain bundles, each decoded by its own preamble. The sender reports schema
49 after migration; migration 49 adds the nullable resolution clock without changing existing rows.

**Merge** (`merge-entity.ts`, `merge-task.ts`). The live-live join of two versions of an entity is one function
(`joinFieldClockRows`); a tombstone's values and clocks feed it exactly like a live row's:

| Local | Incoming | Result |
|---|---|---|
| live row | tombstone, delete later than every edit | the row is deleted; the tombstone keeps the JOIN of the row and the tombstone's values (the clocks are the per-key maximum, as before) |
| live row | tombstone, an edit as late as the delete | the row stays; the tombstone's values join the row (an edit it swallowed that is newer than the row's field comes back; a map key / id it held and the row omits gets a removal dated at `deletedAt`) |
| tombstone | live row, edit later than the delete | the entity is resurrected with the JOIN of the tombstone's values and the row (nothing is lost; no "unknown" log) |
| tombstone | live row, delete later than the edit | stays deleted; the tombstone absorbs the row's values |
| tombstone | tombstone | the later `deletedAt`, the join of the values |
| a side with no values | the other side | the values of the side that HAS them, only if their clocks cover every clock the merged tombstone holds (`dominates`); otherwise the values are unknown (`NULL`) and the entity behaves as in format 1 |

The last row is the compatibility rule: a tombstone from before migration 48 (or from a format 1 peer) has clocks
and no values, so a join with it can only keep values it can vouch for; an unknown tombstone stays unknown until a
row that covers all its clocks meets it. A mixed set of old and new tombstones can therefore degrade to unknown in
one arrival order and keep values in another; the two states converge once the replicas exchange (equal clocks:
the side with values wins). A value is NEVER guessed.

The lifecycle tuple of a task (`status`, `bucket`, `completed_at`, `scheduled_for`, `planned_order`,
`project_id`) is one unit with its own total order (see [GTD task and recurring template
rules](#gtd-task-and-recurring-template-rules)), so a tombstone's lifecycle follows it too: a live merge chooses
the winner's values AND clocks, and a tombstone that swallows the same rows keeps the same tuple (the per-field
maximum would have mixed a later `bucket` into a completion nobody saw with it, and swallowing the same row twice
would have changed the tombstone). The recurring template's `last_generated_for_date`, derived from the occurrence
sidecars on a live merge, is joined per field inside a tombstone.

**What is logged.** A resurrection or a surviving row that replaces a value of the other side logs an
`overwritten_edit` exactly when the live-live merge would (the loser had not been seen by the sender), now with the
real values of both sides. `unknown: true` appears only for a tombstone WITHOUT values. A map key the delete
removed that an edit had added after the key's last clock is logged with its value and the removal clock. Logs
remain device-local and informational.

**References and aliases.** The values name ids like a row does (`project_id`, `parent_task_id`, context ids). When
an id becomes an alias, `alias-references.ts` rewrites the references inside the kept values of the local
tombstones (same transformation, no clock, the meta row is otherwise untouched), `alias-decode.ts` rewrites
`deletedRow` of an incoming tombstone like a row, and a tombstone moved to its canonical id carries its rewritten
values (`alias-sources.ts`).

**Size.** The bundle of 5,000 deleted tasks (the 1x synthetic database of `scale-measure.test.ts`, tasks only;
tombstones are dominated by their field clocks, about 2 KB each) measured 10.0 MB uncompressed and 400 KB gzip
without values, 12.7 MB and 502 KB with them: +2.6 MB (+26 %) uncompressed and +101 KB (+25 %) gzip, about 530
bytes and 20 bytes per tombstone. A real task has longer text, so the delta is larger for notes-heavy rows and
still small against the 64 MiB cap (tombstones are never pruned yet; pruning is a later slice). Live entities and
the other classes are unchanged byte for byte.

**Limits (declared).**

- Tombstones written before migration 48, by a format 1 peer, or by the verifying scan have no values: a delete
  racing edits that involves only such tombstones is as order-dependent as it ever was. Nothing recovers a
  deleted row after the fact.
- The lifecycle tuple drops the loser's higher clocks on a LIVE merge (the winner's clocks stand), so the
  "latest edit clock" the aliveness test compares with a delete is the tuple winner's. A tombstone follows the same
  rule, which is what makes swallowing and merging commute (pinned by the random tests), but a delete racing a
  lifecycle move that lost to a completion may still be judged alive on one replica and dead on another until they
  exchange. The random runs with deletes of shared tasks (any laptop, racing completions, moves and edits of the
  others) converged and were idempotent on every seed tried, including re-applying bundles chunk by chunk.
- `recurring_task_templates` joins `last_generated_for_date` per field inside a tombstone but derives it from the
  occurrence sidecars on a live merge; a tombstone's value of that column can differ between replicas until a live
  merge recomputes it (it is never read from a tombstone by the app).
- Map and id-list fields: commutativity and idempotence are tested for scalars, maps and id lists with and without
  values; three-replica associativity with tombstones that carry values is tested for scalars and id lists. The
  documented non-associativity of atomic-versus-per-key map clocks is unchanged (only a corrupt map value gets
  there).
- A task completed and deleted in one transaction records no recurring-occurrence outcome (above).

Tests: `capture-install.test.ts` (trigger SQL, hash, upgrade from a release without it, all field-clock tables
within the column limit), `capture-triggers.test.ts` and `capture-stamp.test.ts` (the recorded row, the edit before
the delete, repeated deletes, cascades, unknown marks, the scan), `migrations/sync-tombstone-values.test.ts`,
`change-set.test.ts` / `bundle.test.ts` / `engine-gates.test.ts` (format 1 and 2), `list-changes.test.ts`,
`merge-entity.test.ts` and `merge-task.test.ts` (the table above, `randomized commutative / idempotent /
associative` seeds with valued tombstones), `sync-scenarios.test.ts` (A deletes while B and C edit: all six
arrival orders), `sync-engine.test.ts` (three laptops through the folder), the shared-delete operations of
`random-ops.ts` under `merge.property.test.ts`, `sync-engine.property.test.ts` and
`apply-chunked.equivalence.test.ts` (with the seeds that found the tuple problem pinned), and
`canonical-identity.gtd.test.ts` (aliases).

### Work-profile guards in the repository

The data-layer guards keep personal and finance rows off a `work` database; the work profile is selectable during setup and join. The user-facing summary is in
[Multi-device sync](multi-device-sync.md#work-profile-guards-and-shell).

**`inspectSyncProfileData(options?)`** (`AppRepository`, `TauriSqliteRepository` implements it, `MemoryRepository`
rejects like every sync entry point). What the database holds per domain (`gtd`, `personal`, `finance`), seed rows
excluded, read-only, inside a writer slot. It counts (`profile-data.ts` decides, `profile-data-sql.ts` reads):
- the rows of every table the registry classifies in the domain (`tablesInDomain`);
- the SIDECAR rows that describe an entity of the domain, routed by their `entity_type`, not by the sidecar table's
  own classification: `sync_entity_meta` (clocks and tombstones, whose `deleted_row_json` keeps the deleted values),
  `sync_entity_snapshot` (a full copy of the row), `sync_id_aliases`, `sync_conflicts` (both versions of a value) and
  `sync_dirty`. `ENTITY_TYPED_SIDECARS` lists them; a test fails when the migrated schema has another table with an
  `entity_type` column. A `setting` entity is routed by its key's scope; an entity type this build does not know counts as
  `personal`;
- the `personal` and `finance` settings that differ from their defaults (device and `gtd` settings never count).
Seed rows are not data, but only while they are still the seed: the three system finance categories (migration 37) and the
default taxonomy (`seedFinanceDefaultCategories`) are exempt **only while the stored row equals the shipped definition** in
every user-editable column (name, parent, kind, archived, system and defers-to-next-month flags, sort order). A rename (say
"Pharmacie" to a medication), a re-parent, a re-kind, an archive, a flag or a sort-order change makes that row finance data; so
does a deleted seed (its tombstone counts). Only `created_at` and `updated_at` are ignored: seeding stamps the time it ran and
every save rewrites `updated_at`, so they carry no content, and no migration or startup step rewrites a seeded row. The
definition is `SYSTEM_FINANCE_CATEGORIES` and `DEFAULT_FINANCE_CATEGORIES` in `finance/default-categories.ts` (the in-memory store
uses the same system list; a test fails if a migrated database or the real seeding differs from them). The SQL compares each
category to the shipped values through a `VALUES` table of the ~55 seeds: no scan of other tables, and the cheap `LIMIT 1` probe
and the exact count run the same predicate, so a modified seed flips both. The meta, snapshot and dirty-mark rows of a seeded
category (the capture backfill stamps them) are exempt only while its live row is unmodified AND they retain no value (a
tombstone's `deleted_row_json`, a snapshot's `snapshot_json`, a delete mark's `old_row`; `finance_categories` merges as whole
rows, so none is written for it, and a value that is there is not provably the seed); once the row is modified, deleted or
missing, they count. `sync_conflicts` and `sync_id_aliases` rows of a seeded category always count (a conflict keeps both versions
of an edited value, even after the row was edited back). The settings the app writes itself on every database are not counted
either (`APP_MANAGED_SETTING_KEYS`: `dimancheNotesRelocatedAt`, `aiMaxTokensUpgradeDoneAt`, `financeCategoriesSeededAt`, and the
two relationship-draw processed dates); `financeEnabled` is not among them, so a database that ever enabled finance counts. There are no seeded GTD rows in this build: any task, project or context, the ones the relationship-draw
generator creates on a first start included, is data (`isVerifiedEmptyDatabase`).
`exact: false` (the startup check) stops at the first row of each source: 45 statements (the exact look of all three domains is 59,
counting ones), each a `LIMIT 1` probe of a table or a primary-key prefix probe of a sidecar per domain. The statement count does not
depend on the data (a test pins it for a database with thousands of rows and an empty one); one probe per sidecar table, the one that
looks for entity types this build does not know, scans that table's primary-key index (18 ms in process with 200,000
`sync_entity_meta` rows). Not measured: the time on a 130,000-transaction database and the per-statement IPC cost on a real
desktop. A count in this mode means "at least". `domains` narrows the look (the startup check only asks about `personal` and
`finance`).

**`applySyncBundle` checks the persisted profile** (`profile-guard.ts`). Inside the apply transaction, before the backfill
check and before anything is read or written, the repository reads `syncProfile` from the stored settings row and refuses the
change set with `SyncApplyError("domain_not_allowed")` unless the profile may hold everything in it: its `domain` label, and
independently of `validateChangeSet` every entity and tombstone (by table), union-row table, alias (by entity type) and
setting (by key). There is no profile parameter, so a caller cannot pass a permissive one; a settings row without the key is
`personal` (every database before the key existed), and a value that is neither profile refuses everything
(`profile_unknown`). The reads (`listSyncChanges`, `readSyncSnapshot`) do not check the profile: what a work device publishes
is decided by the engine and the transport routing.

**Row filters cover sidecar metadata.** A table's `rowFilter` is applied to the rows in the `SELECT`, and a row's
`sync_entity_meta` is published only together with its row, so a running or paused Pomodoro session and its segments leave no
clock, id or tombstone in a bundle, on either profile (`sync-engine.work-profile.test.ts`, `pomodoro-sync.test.ts`).
Conflict rows travel only in the owning entity or setting domain. Filtered tables publish a conflict only when its owner and both historical payloads can be shown to satisfy the row filter; receiving checks the same boundary. Alias rows of tables without aliased natural keys are not loaded.

**Engine re-check** (`engine-profile.ts`). A `work` engine looks (`exact: false`) before every pull and publish, memoized
for 10 minutes while the database is clean and repeated by every run while it is not. Personal rows pause the run
(`work_profile_data_present`, an error whose `detail` is `personal=N,finance=M` after one exact count); a look that fails pauses it
too (`profile_check_failed`, retried by the next run); an engine whose repository cannot inspect pauses. A paused pull lists no
folder and applies nothing, a paused publish reads and writes nothing. `getStatus()` reports `profileViolation`.

### Sync engine, transport seam and device profile

`src/lib/sync/sync-engine.ts` is the orchestration layer of multi-laptop sync: pull, then merge and
apply through `applySyncBundle`, then publish through `readSyncSnapshot` (`listSyncChanges` plus the covered counter). **Sync is
experimental and opt-in** ([Multi-device sync](multi-device-sync.md)): the app constructs the engine in
`src/lib/sync/sync-service.ts` (folder transports, per-device safety backup). Manual and automatic
startup, focus, periodic and quit triggers run it as described on that page. Tests construct it against the
in-memory folders of `src/lib/sync/test-support/memory-transport.ts` or the fake host of
`test-support/fake-folder-host.ts`. The `work` device profile is enforced by the engine, the repository and a
startup re-check ([Work-profile guards in the repository](#work-profile-guards-in-the-repository)) and can be selected during setup or join.

**Modules.** `sync-engine.ts` (the `SyncEngine` class and `createSyncEngine`), `engine-pull.ts`,
`engine-publish.ts`, `engine-gates.ts` (pure manifest gates), `engine-support.ts` (options, timeouts,
transport issues), `engine-types.ts` (reports and issue codes), `transport.ts` (the seam),
`profile.ts` (the device profile).

**Transport seam** (`transport.ts`). A `SyncTransport` has an `id`, a `domains` list and
`listPeers()`, `readBundle(peer, domain)`, `publish(domain, changeSet, meta)` and
`ownGeneration(domain)`. One transport serves ONE folder role: the shared GTD folder declares
`["gtd"]`, the personal folder `["personal", "finance"]`. The engine takes an array of them and routes
every read and publish by `domains`; two transports may not declare the same domain
(`SyncEngineError("invalid_transports")` at construction). `listPeers` already excludes this device and
ignores conflict copies. `readBundle` has verified `bytes` and `sha256`: a mismatch or partial download
is `{ notReady: true }`, never an exception; bytes that verify but do not parse are delivered as raw text
and rejected by the engine's validation. `SyncTransportError` has three codes: `unreachable`, `timeout` and
`stale_publish` (below). `SyncTransportFailure` (kinds `configuration`, `too_large`, `unsupported`, `internal`) is a
failure retrying cannot fix: the engine reports it as an `error` issue (`transport_failed`, or `publish_failed`) whose
`detail` is the kind, so the page can show it prominently instead of as a retry hint.
`PeerManifest.domains` is keyed by plain strings on purpose, so a manifest naming a domain nobody
declared can be represented, and refused. `ownGeneration` is what lets a folder configured later receive
bundles although the change counter is clean ("no bundle published yet").

**Publish fencing contract** (`PublishMeta.engineId`, `PublishMeta.publishSeq`). Every `transport.publish` call
carries the engine instance's id and a sequence number that grows with each call. The engine gives up on a
call that times out, but the operation keeps running inside the transport; if the engine then publishes a
newer snapshot and the old operation reaches its commit point afterwards, it would roll the folder back. A
transport must therefore refuse to commit an older `publishSeq` after a newer one for the same
(device, domain, `engineId`), rejecting with `SyncTransportError("stale_publish")` (which the engine treats
as "superseded", not as a failure), or serialize all publishes of a device in call order and run each to
completion before the next. The in-memory simulation fences at commit time (`setFencing(false)` models a
transport that does not).

**Device profile** (`profile.ts`). `DeviceProfile` is `"personal" | "work"`. `domainsReadable` and
`domainsPublishable` come from the registry: `personal` handles every domain, `work` only
`WORK_PROFILE_DOMAINS` (`gtd`). A value outside the type gets no domain. The engine applies it on both
sides: a work engine does not even list the peers of a transport that carries nothing it may read
(`transport_ignored`, an `error`-severity issue so `getStatus()` shows the misconfiguration), refuses manifest entries for other domains (`domain_not_allowed`, error, naming the
writer, bundle never read), re-checks with `assertDomainAllowed` right before `applySyncBundle`, and never
reads a snapshot (`readSyncSnapshot`) of a domain it cannot publish. The real boundary remains physical (a work laptop is
only given the GTD folder); the profile is the backstop.

**Pull** (`engine.pull(options)`). Transports in the order given, peers by device id, domains in registry
order (all `gtd` bundles before `personal`, before `finance`). Per peer, BEFORE any bundle is read:
1. a manifest that is not an object of the expected shape is `manifest_invalid` (error, skipped); an unknown
   `formatVersion` (anything but 1 or 2) is `format_version_unsupported` (warning, skipped);
2. a `schemaVersion` newer than the local highest migration is `update_required` ("Update TrackDidia to sync
   with <device>"; skipped, nothing read or merged); an older one is merged (unknown columns are ignored by
   apply);
3. a peer whose `writtenAt` is more than 90 days old (`peer_written_long_ago`), or that this laptop has not
   synced with for more than 90 days (`not_pulled_recently`, from `sync_peers.last_synced_at`), is `stale_peer`
   ("offline too long to merge safely, review"): nothing is applied unless the caller passes the device id in
   `approveStalePeers` (the review flow of a later slice). Exactly 90 days is still fine;
4. a peer whose `hlcHigh` runs more than five minutes ahead of local time is merged with a `clock_skew`
   warning (the repository itself still rejects one more than 24 hours ahead: `bundle_rejected` with detail
   `remote_too_far_ahead`);
5. each domain entry must be a sync domain, declared by the transport, readable by this profile and
   publishable by the peer's own profile, and well formed; otherwise it alone is refused.
A domain whose manifest `sha256` equals `sync_peers.last_applied_sha_by_domain` is `unchanged`: nothing is
read. (The content hash is the identity; `generation` is carried for display and ordering.) Otherwise
`readBundle`: `notReady` keeps the previous state and reports `bundle_not_ready` ("not yet"); the change set
is validated with `validateChangeSet` (failure: `bundle_invalid`, rejected as a whole, naming the peer);
its `domain` must be the one the manifest promised (`wrong_domain_bundle`) and its `deviceId` the peer's
(`bundle_device_mismatch`); then `applySyncBundle`. A `SyncApplyError`, `SyncClockError` or
`SyncChangeSetError` from it is `bundle_rejected` (the transaction rolled back, nothing kept) with the inner
code in `detail`; anything else is `bundle_failed`. A bundle applied in several chunks that fails at chunk
N > 1 is neither: the chunks before it are committed and stay, so the issue is `bundle_partially_merged`
(inner code or message in `detail`, `progress: { kept, total }`, and `DomainPullResult.partial` / `chunks`
carry the same numbers) and the page says so instead of "nothing was kept". `sync_peers` is written only after a successful apply
(`recordSyncPeerApplied`, merging the new hashes into the stored map), plus a contact record at most once a
day for peers whose domains are all unchanged, so a quiet peer never counts as "not pulled for 90 days"
(a refused stray domain entry does not prevent it). A peer with a domain that is not ready or was rejected
keeps its previous contact time (the hashes of what did apply are still remembered). What is stored of a
peer's manifest is what passed the gates: its own fields and the domain entries this device may read
(never the hash, size or row count of a refused domain), plus `mergedSchemas`, the (local schema, bundle schema) pair at the
last merge, per domain (`mergedSchemas`). Every peer, domain and transport fails alone; a failed
`listPeers` marks the transport unreachable for the run (`transport_unreachable` / `transport_timeout`
warnings, never a crash, nothing written) and its remaining reads are skipped.

**Two stages and the safety backup.** A pull first READS and validates every bundle that changed (stage 1),
then APPLIES what was read (stage 2); the safety backup sits between them, so it is decided from every
bundle about to be applied while the database is still untouched. The `beforeFirstMerge` option is called AT
MOST ONCE per pull, before the first apply, with the reasons: `first_merge` (no peer has ever been applied
here; the engine takes any database that is not a `verifiedEmptyJoiner` for one holding user rows) and
`schema_skew`. The skew is decided from each decoded bundle's OWN `schemaVersion`, not from the manifest's
(a peer may keep an older domain bundle in a folder whose manifest already reports a newer schema): a bundle
whose schema differs from ours needs a backup unless its (local schema, bundle schema) pair is the one recorded
for that domain of that peer at the last merge (`sync_peers` manifest `mergedSchemas`). A peer upgrade and a
local upgrade are both new skews; a contact that merged nothing does not update the recorded pairs. One
backup covers every domain of the run, whatever its pair: the hook runs before anything is applied.
`verifiedEmptyJoiner: true` (a pull option, decided by the join flow) skips it and the skip is recorded
(`safetyBackup.status = "skipped_empty_joiner"`). Guided join also requests an atomic emptiness recheck in the first apply transaction; a newly nonempty database refuses the merge. With no hook, or when it throws, NO bundle is applied: the
pull reports `safety_backup_required`, `complete: false`, `safetyBackup.status = "failed"` and the work in
`remaining`; `getStatus()` shows those peers as `error` with that message. A throttle for the hook, if
wanted, belongs to its implementation.

**Budget.** `budgetMs` (measured on the engine's injected clock) stops the engine STARTING new work. It is
checked before each `listPeers` and before each `readBundle`; it is never checked mid-apply, nor between a
read and the START of its apply: every bundle that has been read gets at least its first apply transaction, so
a run makes progress however small the budget. A bundle above the apply limits is applied as several
transactions ([chunked apply](#chunked-capture-backfill-and-chunked-apply)) and the budget is ALSO checked
between those chunks of one bundle (never mid-chunk, never before the first): when it runs out there, the
chunks already applied stay, the bundle is `deferred` (in `remaining`, hash not recorded) and the next pull
continues from the chunk it stopped at. "Applied" therefore means "applied completely" only for a bundle
that fits one chunk; for a larger one it means "at least the first chunk, and the rest unless the budget
stops it between chunks". What was left is in `PullReport.remaining`
(`{ transport, domain, peerId | null, peerName }`), `complete` is false, `getStatus()` shows such a peer as
`pending`, and a later `pull()` finishes it (unchanged bundles cost nothing). `transportTimeoutMs`
(default 30 s, `Infinity` disables it) cuts off a single transport call that never answers, so a hung folder
cannot hold the run slot forever (`transport_timeout`).

**Publish** (`engine.publish({ force })`). For each domain the profile can publish AND a transport carries
(registry order), when `change_counter > last_publish_counter`, or no bundle exists in that folder
(`ownGeneration` is `null`), or `force`: `readSyncSnapshot(domain)`, `assertRouted` (the transport declares
the domain and the bundle is of that domain; otherwise `publish_failed` with `domain_routing_violation` and
nothing is handed over), `transport.publish`. Every counter that decides, caches or records a publish is a
COMMITTED one, read through the writer queue: `readSyncPublishCounters()` for the decision, and
`readSyncSnapshot(domain)` for the change set together with the `change_counter` it covers (one writer slot,
so no other transaction's uncommitted, possibly rolled back, counter is ever seen). `getSyncStatus()` reads
outside the queue and is for showing "pending" in the UI only. The process remembers, per domain, the counter
its published snapshot covered; `markSyncPublished` is given the smallest covered counter, only if every
attempted domain succeeded, as a compare-and-set (it moves forward only, never past `change_counter`, never
backwards), so an edit made while a bundle is being written stays pending. A domain already published in this
process at a counter that is still current is not written again when a retry follows a partial failure. Failures are reported (`publish_failed`, or the
`transport_*` warnings), never thrown, and do not advance the counter. A domain with no transport is
`no_transport` and is never read from the repository; while the profile may publish a domain that nothing
carries (a folder that is not connected right now), the counter does NOT advance past the changes
(`pending_unpublished_domain`, info), so reconnecting the folder publishes everything edited in its absence
even though its manifest already lists a bundle. The personal profile is configured with both folders; a
deliberately single-folder personal setup therefore keeps showing pending changes. When a publish that timed
out eventually settles inside the transport (success or failure), the engine forgets what it had published for
that domain and calls `queueSyncRepublish()` (a durable counter bump), so the next publish rewrites the newest
snapshot even if that late commit rolled the folder back; a fencing transport rejects the late commit
(`stale_publish`) and the repair is just one extra publish.

**One run at a time.** `pull()`, `publish()` and `syncNow()` (pull, then publish; publishing is not
stopped by a failed or incomplete pull) share one slot. Asking again for the same kind while it runs
returns the in-flight promise (the second call's options are ignored); a different kind rejects with
`SyncEngineError("already_running")`. `getStatus()` returns readiness, pending changes, one state per known
peer (`synced`, `update_required`, `stale`, `format_unsupported`, `invalid_manifest`, `not_ready`, `pending`,
`error`, `unreachable`, `unknown`; the most serious across the folders a peer appears in) and the warnings and
errors of the last pull and publish.

Reports are plain data matched on `code`, never on `message`: `PullReport` (per-peer, per-domain outcomes
`applied | unchanged | not_ready | rejected | refused | deferred | unreachable | halted`, totals, issues,
`safetyBackup`, `remaining`, `complete`) and `PublishReport`.

**Repository additions** (SQLite; memory rejects with the browser-preview error; no schema change in this slice):
`recordSyncPeerApplied({ peerId, peerName, manifest, appliedShaByDomain, syncedAt })` upserts the
`sync_peers` row, merging the per-domain hashes into the stored map and replacing the manifest and the
contact time (`syncedAt: null` keeps the stored one)
(rejects an invalid device id, an unknown domain or a malformed hash); `markSyncPublished(counter)` is
the compare-and-set described above and returns `{ lastPublishCounter, advanced }`;
`readSyncPublishCounters()` and `readSyncSnapshot(domain)` are the queued, committed reads described under
Publish (`null` counters before the identity exists; a snapshot needs it); `queueSyncRepublish()`
bumps `change_counter` by one, and every domain's counter with it, without touching any row;
`recordSyncFirstMergeBackup(path)` stores `first_merge_backup_path` (migration 47). All go through the
writer queue (`writeTransaction`), with no nested public calls.

**Known limits.**
- `change_counter` is one counter for the whole database and still answers "anything to publish?". Which
  DOMAINS to rebuild is decided by the per-domain counters (migration 47): see
  [Per-domain change detection](#per-domain-change-detection-and-the-manifest-heartbeat). Before them an edit in any
  domain made every publishable domain republish, and because a republished bundle carries a newer `hlcHigh` its
  sha changes, so each peer downloaded it once more and applied 0 rows.
- A merge that changed rows is published too. The engine applies with `republish: true`, which bumps
  `change_counter` in the apply transaction (durable: a laptop that applied and quit before publishing
  still owes the publish at the next start). Several merge cases "heal on exchange" only if the merged
  state is exchanged again, e.g. a delete on A, an edit on B and a completion on W: without the republish
  W stayed `active` until A or B made an unrelated edit. It does not ping-pong: a re-apply of identical
  content reports `applied = 0` and bumps nothing, so a laptop republishes only when a merge actually
  moved its state, and the property and engine tests count the publishes until every laptop is quiet. A
  merge that is not idempotent (the delete-race limit below) could, in principle, keep two laptops
  republishing; nothing in the random runs does.
- Delete races (property-test finding, closed by migration 48): the merge used to be order dependent across a
  delete that raced edits from TWO other laptops the deleting laptop never saw, because a tombstone carried no
  field values. Tombstones of field-clock entities now carry them (see
  [Tombstones carry the last field values](#tombstones-carry-the-last-field-values)); the deterministic reproducer
  in `merge.property.test.ts` converges in every arrival order and the random generators delete shared tasks and
  goals too. The residual limits (tombstones written before the migration, the lifecycle tuple's clocks) are
  listed there.
- A bundle above the apply limits is applied as several transactions, each its own writer slot, and
  the peer's hash is recorded only after the last one; see
  [Chunked capture backfill and chunked apply](#chunked-capture-backfill-and-chunked-apply). A pull
  with a `budgetMs` checks it between those slots of one bundle (after at least the first, see the Budget
  paragraph of the engine section).

**Tests.** `sync-engine.test.ts` (the spec's scenarios through the real engine), `sync-engine.faults.test.ts`
(unreachable, not ready, corrupt, skew, stale, safety backup, budget), `sync-engine.routing.test.ts`,
`sync-engine.isolation.test.ts` (personal A, personal B and work W attached to the GTD folder only: no
personal or finance row on W beyond what a fresh database holds, no sentinel string in W's database or in
any file W can read, A and B converge, W converges on every `gtd` table), `engine-gates.test.ts`,
`profile.test.ts`, `test-support/memory-transport.test.ts`. The property tests are
`merge.property.test.ts` (random real repository operations on three laptops, random partial exchanges,
replays of stale bundles; shuffled application with repeats on fresh replicas must converge, and re-applying
must change nothing) and `sync-engine.property.test.ts` (the same through the engine, adding offline
laptops, folders that go away, budget-limited pulls, crashed publishes, damaged bundles, and a work
laptop). 20 and 16 seeds run by default; `SYNC_PROPERTY_SEEDS=300` (and `SYNC_PROPERTY_SEEDS_FROM`) run
more, `SYNC_PROPERTY_LOG_LINES` lengthens the operation log in a failure. The operation sequence is a pure
function of the seed; ids the repository mints itself (finance transactions, import batches, Pomodoro
sessions) and real-clock timestamps are not, so a failure reproduces in shape, with the printed seed and
operation log.

#### Per-domain change detection and the manifest heartbeat

Automatic publishing made "every edit republishes every domain" too expensive (reading the `finance`
domain for a bundle is the largest memory cost of a publish, see [Measured numbers](#measured-numbers)).
Migration 47 adds one column per bundle domain to `sync_identity`: `gtd_changed_counter`,
`personal_changed_counter`, `finance_changed_counter`. Each holds the value `change_counter` reached when
that domain LAST changed. `change_counter` itself is unchanged and still answers "anything to publish?"
(one comparison with `last_publish_counter`).

- **Who raises them** (`src/lib/sync/domain-counters.ts`, `bumpChangeCounterSql`; always in the same
  UPDATE and the same transaction as the change counter, so a rollback undoes both): the stamper
  (`stampDirtyEntities`: the domains of the tables it stamped, and of the keys of the settings it
  stamped, by the settings registry's scope), the grow-only-union counter triggers (their own table's
  domain; the trigger SQL changed, so `ensureSyncCapture` reinstalls them at the next start because
  the capture hash flips), the republish bump of an applied bundle (the applied bundle's domain only: a
  merge of the other laptop's tasks does not make `finance` pending), the occurrence step of the
  backfill (`gtd`) and `queueSyncRepublish` (every domain). A device-local setting raises none.
- **The publish rule** (`engine-publish.ts`): a domain is rebuilt when the change counter is above the last
  publish AND `domainChangedAt[domain] > max(last_publish_counter, what this process already wrote for the
  domain)`, when `force` is set, or when no transport holds a bundle of this device for it. A domain left
  alone is `clean` and counts as covered up to the counter the run read, so the compare-and-set
  `markSyncPublished(min(covered))` still advances. `readSyncPublishCounters()` returns `domainChangedAt`
  from the same writer slot as the other two counters.
- **Migration**: an existing row gets all three columns set to its `change_counter`, so the first publish
  after upgrading rebuilds every domain once (as before), and nothing is missed whatever the previous
  state.
- **The manifest heartbeat.** A folder's manifest `writtenAt` is what peers read as "this laptop was last
  online then" (a peer past 90 days is refused as stale). A publish used to rewrite every manifest; now a
  laptop that only edits tasks never rewrites the manifest of the folder holding its unchanged journal and
  finance. `SyncTransport.ownWrittenAtMs?()` (implemented by the folder transport from the own manifest the
  listing already returns) lets the engine look at that age at most once a day per transport; past
  `PUBLISH_HEARTBEAT_MS` (30 days) the first domain of that transport is republished whatever its counter
  says, which refreshes the shared manifest. `sync-engine.faults.test.ts` ("a peer that has been away too
  long") caught the problem before the heartbeat existed. The engine only evaluates it when a publish runs,
  and the lifecycle never publishes a clean device for pending changes, so the lifecycle schedules a
  pending-independent heartbeat run (at startup and then at most daily;
  [Automatic triggers](multi-device-sync.md#automatic-triggers)); `lifecycle.heartbeat.test.ts` pins the
  whole path.
- **First-merge safety backup, once.** The engine used to decide "first merge" from the peers' recorded
  hashes, which only exist after a bundle COMPLETES, so a first merge spread over several pulls (a budgeted
  or interrupted large bundle) took a backup on every pull and the retention (30 files per device) could
  eventually prune the one made before anything was merged. `first_merge_backup_path` records the backup
  (`recordSyncFirstMergeBackup`, surfaced as `SyncStatus.firstMergeBackupPath`); a pull needs the
  `first_merge` reason only while no bundle has completed AND nothing is recorded. A backup that failed is
  not recorded (the next pull tries again and merges nothing meanwhile). The `schema_skew` reason is
  independent. If recording itself fails, the engine remembers in memory for the process and reports a
  `bookkeeping_failed` warning; a restart may then take one more backup.

Tests: `sync-engine.domains.test.ts` (a task edit reads `gtd` only, a journal edit `personal` only, a union
event, shared and device settings, a merged bundle, `queueSyncRepublish`, a restarted engine, the
heartbeat, the backup taken once over budgeted pulls and over a restart), `migrations/sync-domain-counters.test.ts`.

### Chunked capture backfill and chunked apply

Two operations used to be one long writer slot each: the capture backfill done by `enableSyncCapture`
and the apply of a large incoming bundle. Both are bounded to avoid blocking the app. Backfill starts
during enable or join and can be resumed explicitly. A chunked apply is also run by the automatic pulls of the
[lifecycle](multi-device-sync.md#automatic-triggers) (startup, focus, hourly).

#### Why the slot length matters

All writes share one serial queue (`DbSerialQueue`). Its 15-second watchdog rejects a write that has
WAITED more than 15 s for its turn, so one slot that long makes every write queued behind it fail. A slot
is also a stretch in which the app cannot save. The rule for both operations is therefore a maximum slot
length, not a total time: a few hundred milliseconds in process, a few seconds at worst with the Tauri
IPC cost of every statement (the in-process test adapter has none; see
[Measured](#measured-numbers) for how that is projected).

#### Backfill: states and resumption

`sync_backfill_state` (migration 46, one row, device-local, never published) holds the progress of a
backfill pass. The two facts that used to be one are now separate:

| `captureInstalled` | backfill | State |
|---|---|---|
| no `sync_capture_state` row | n/a | capture never enabled (zero cost anywhere) |
| row | no `sync_backfill_state` row | complete: capture was enabled before the table existed (the old single-transaction backfill) |
| row | `status = 'running'` | **incomplete**: some entities still lack clocks and snapshots |
| row | `status = 'complete'` | complete |

`AppRepository.getSyncStatus()` reports `captureEnabled`, `backfillComplete` and `backfillProgress`
`{ pass, scannedRows, totalRows, stamped, startedAt }`.

- `enableSyncCapture(options?)` runs a short first transaction (triggers, trigger hash, a new pass with
  the row counts for the progress display) and then ONLY THE FIRST CHUNK. It returns
  `{ installed, backfilled, backfillComplete, remaining }`; a database smaller than one chunk (1,000
  rows) is complete when it returns, which keeps every small-database caller unchanged. A pass that is
  `running` is resumed, not restarted; a call after a `complete` pass starts a new verifying one (the old
  behaviour of every enable).
- `uninstallSyncChangeTracking()` removes capture triggers, pending marks and backfill progress in the writer queue after the sync controller has stopped. Application rows, databases, backups, folder files, entity clocks and snapshots remain. Re-enabling performs a verifying backfill of edits made while capture was off. Browser preview rejects this operation.
- `continueSyncCaptureBackfill({ maxChunks?, deadlineMs?, limits? })` runs further chunks, each in its own
  writer slot, and resolves with `{ complete, chunks, stamped, scanned, maxChunkStatements, remaining,
  cursor, progress }`. It is a no-op once complete and rejects when capture is not enabled. The
  deadline is checked between chunks, never inside one.
- `runSyncCaptureBackfill(repository, { onProgress, shouldStop, limits, yieldBetweenChunks })`
  (`backfill-driver.ts`) loops the chunks, yielding a macrotask between them so the UI paints and the
  queue serves what is waiting. It gives up with an error when the cursor does not move for three chunks in
  a row (a stuck pass would otherwise repeat forever). `enableSync` uses it, and so will a later
  background continuation.
- The startup path (`ensureSyncCapture` at `initialize()`) only repairs triggers by hash. It does not
  run a chunk: the 8-second bootstrap rule. An unfinished pass waits for an explicit continuation.
- **While a pass is running the engine neither publishes nor applies.** `listSyncChanges`,
  `readSyncSnapshot` (what a publish actually reads) and `applySyncBundle` throw
  `SyncApplyError("backfill_incomplete")`, each checked against the STORED state inside its own writer slot
  (the apply check inside its transaction), never against a status read taken earlier: a final chunk whose
  COMMIT fails after the status said "complete" rolls back, and the queued publisher must not emit a
  bundle without the entities that chunk did not stamp. The engine's pull and publish report a
  `backfill_incomplete` warning (a publish that is refused by the snapshot read reports the same warning),
  and `EngineStatus.ready` is false. Local edits keep being captured
  by the triggers and stamped by the normal path at their own commit.

**One chunk** (`runBackfillSlice`, `capture-backfill.ts`, inside one `writeTransaction`): up to
`rowsPerChunk` rows (default 1,000, plus live clock rows) of one or more steps, marked in `sync_dirty` and
stamped by the normal `stampDirtyEntities`, then the cursor and counters saved in the same transaction. A
chunk also ends when its scan has issued `statementsPerChunk` statements (default 200; at least one step is
always processed, so a chunk always progresses). The steps, in a fixed order: for each captured table in
registry order `rows:<table>` (keyset by primary key: `(a, b) > (cursor)` for a composite key, NULL-keyed rows
skipped as before) then `meta:<table>` (live clock rows by entity id; one whose row is gone is tombstoned),
then `settings`, then `occurrences` (the recurring-instance baseline). The baseline obeys both budgets too:
it takes whatever is left of `rowsPerChunk` (one unit per instance looked at, one per backlog date
recorded) and stops starting units once the statement budget is spent, with the cursor `[instance id,
backlog offset]` (offset 0: after that instance; N >= 1: inside its backlog, N - 1 dates written), saved in
the same transaction. A slice that reaches `occurrences` with no budget left ends first and does the step
in the next slice. The cursor is the step name plus the
last primary key as JSON; a cursor naming a step this build does not have restarts the pass at its
beginning, which is safe because the scan is idempotent.

Why interleaving with the user's edits is safe: a mark only says "look at this row". The stamper compares
the live row with the stored snapshot (or hash) and writes nothing when they agree, so an entity the
normal path already stamped (created, edited, deleted) is left alone and a newer clock or snapshot is
never overwritten; a row inserted ahead of the cursor is stamped by its own commit and found stamped; one
behind it never needed the scan. The queue is FIFO and the next chunk joins it only after the previous one
finished, so a write waits for at most one chunk. `capture-backfill.test.ts` (engine level, including
edits between slices and deletes of unstamped and stamped rows),
`storage/sync-backfill.test.ts` (resume after a restart, no double stamp, writes interleaved between
chunks, nothing run at startup) and `sync-engine.backfill.test.ts` pin this.

Unfinished enable. If the app quits mid-pass, `multiDeviceSyncEnabled` was never saved (it is saved after
the last chunk). The Settings card and the `/sync` page read the stored unfinished pass when they open,
even while sync is still off (`refresh()` reads the backfill state before it looks at the setting), and offer
"Reprendre l'initialisation" with the percentage; resuming runs the same flow again (every step is
repeatable).

#### Chunked apply

`applySyncBundle` stays ONE atomic `writeTransaction` per call. Chunking is above it, in three pure or
thin modules:

- `split-change-set.ts`: `planChangeSet` / `splitChangeSet(changeSet, limits)` cut a change set into an
  ordered list of valid sub-change-sets. A set that fits `ApplyLimits` is returned as is (`[changeSet]`),
  so a small bundle is applied by one call exactly as before.
- `split-groups.ts`: which entities must stay together.
- `apply-chunked.ts`: `applyChunked(repo, domain, changeSet, { limits, republish, onProgress, shouldStop,
  yieldBetweenChunks, startAt })` applies the chunks in order through `applySyncBundle`, sums the
  results and reports `{ chunks, chunksApplied, nextChunk, stopped, maxChunkMs, chunkMs, largestGroup,
  oversizedGroups, cutGroups }`. A failing chunk throws `ChunkedApplyError` (the original error is its `cause`, `partial`
  carries what the earlier chunks did).

**Split rules.** The chunks follow the order `mergeAll` itself applies tables in, so applying them in turn is
the same sequence of merges with a commit between:

1. aliases first, by entity type in registry order, `maxAliases` per chunk;
2. entity groups and grow-only-union rows, table by table in `orderByReferences` order (registry order,
   `gtd_tasks` last, a parent table before a child table), so a child never lands in an earlier chunk than
   its parent. The foreign keys come from the registry (`declaredForeignKeyEdges`); `registry.test.ts`
   checks they equal `PRAGMA foreign_key_list` on a migrated schema. A group that spans tables is placed at
   its LAST table;
3. the settings with the last chunk.

Aliases first and settings last are conventions, not requirements: one `mergeAll` call already learns
the aliases before it merges any entity and applies the settings after them, so putting the settings in the
first chunk, or letting an alias slice share a chunk with entities, changes no result (two mutation checks
confirmed it). Reference order, grouping and the per-table order below are the requirements.

Every chunk keeps the original header, so `hlcHigh` stays an upper bound of every clock it carries and
absorbing it again is a no-op for the local clock.

**Groups kept in one chunk** (a merge rule reads more than one entity of the same call; cutting them
would still be a valid merge but not the same one):

| Group | Why |
|---|---|
| a transaction and its splits | the categorization unit is one decision; the splits come from the same bundle |
| the balance snapshots of one account | one standing anchor per account |
| a Pomodoro session and its segments | a segment is judged by its session |
| a weekly objective and its results | `ON DELETE CASCADE`: a deleted parent removes its children after they were merged; split across calls, the cascade would tombstone children with a clock this laptop invents, and an edit of a result later than the delete could not be judged against the parent |
| a recurring template, its instance task and its occurrence/clear sidecars | the instance row and the template are recomputed from the merged occurrences |
| the NON-TERMINAL tasks of one project, in any bucket (the only group that may be cut, see the cap below; a natural key that no other entity of the same bundle carries ties nothing, so imported tasks with their own external id are still separable) | the Planned queue is renumbered over the tasks of a call, and a task that LEAVES the queue (moved to Next Actions) is still in its project, so it must be merged with the tasks that stay. Completed and cancelled tasks, deleted tasks and tasks without a project are not in this group. Any task piece WITHOUT a queue key (alone, or in a natural-key or template group) is applied FIRST, so a task that leaves the queue by being finished or deleted is already gone when the remaining tasks are merged, as in one call |
| entities of one table sharing a declared natural key (bare columns, `alias` or `name-prompt` resolution) with at least one OTHER entity of the bundle | a collision between two rows of the same bundle is resolved in one call |

**Ordered, not grouped: proposals and category suggestions.** A pending proposal (one per message and type or
goal) or suggestion (one per transaction) meets the stored pending rows that the earlier entities of the call
left, and `applyRowClockTable` applies these tables one entity at a time: decided rows first, then deletes, then
pending rows, each by id. A tombstone carries no message or transaction, so the splitter cannot group it with the
pending rows it frees; instead it keeps that order across chunks (`subOrderOf` in `split-groups.ts`), which is the
same sequence of single-entity merges with a commit in between. The review's example: a laptop clears its pending
proposal `pm` and regenerates `pb` of the same type while `pa` was dismissed; grouping `pa` and `pb` by message and
applying the tombstone of `pm` afterwards demoted `pm` to `expired` (a `pending_collision` conflict, and `pm` then
survives its own tombstone); the order puts the tombstone before `pb`.

**Cap and worst case.** `maxGroupEntities` (1,500) only ever cuts away **detachable** units: a task tied to its
group by its project's queue and nothing else (a natural key it alone carries does not count), or a set of tasks
that really share a natural key and nothing else (that set stays atomic, only its tie to the queue is cut). A
project's active tasks beyond the cap go in slices of at most 1,500 entities (whole units, in id order), before the
rest of the group. Everything else in a group is tied to its members by a rule that reads them
together and is **never cut**, whatever the cap: a transaction from its splits (children sort before the parent id,
an unknown parent skips them as orphans and the unit then deletes the local splits), a weekly objective from its
results, a Pomodoro session from its segments (a segment of an unknown session fails the whole bundle with
`row_filter_violation`, on every pull), the balance snapshots of an account, a template with its instance task,
rows sharing a natural key. A template's occurrence rows beyond `maxSidecarRows` go in slices of their own before its
entities (they are joins); the template, its instance and the remaining sidecar rows stay in the LAST slice, after
every task of the group was merged. `cutGroups` counts the groups actually cut, `oversizedGroups` the groups that
exceed `maxEntities` or `maxSidecarRows` and got a chunk of their own. The worst-case chunk is therefore about 1,500
queue tasks, measured at 1,619 statements (`apply-chunked.scale.test.ts`: a project of 5,000 planned tasks, 4,980
completed, is 13 chunks of at most 400; 5,000 active ones, with or without a distinct external id each, are 5 chunks, none above that bound). Before the cap and the
terminal-task rule such a project was one 5,315-statement slot. The groups that are never cut are not unbounded in
practice (a transaction has a handful of splits, an objective one result per week, a session a few segments) but they
do grow with the data; there is no cap on them by design. Collisions that only appear after an alias rewrote an account
id (two transactions that become one statement line) are found by the second chunk against the first chunk's rows, the
same path as a collision with a local row. `apply-chunked.cap.test.ts` pins all of it at a cap of 1.

**Declared residuals** (valid state, converges after one exchange, pinned by `apply-chunked.order.test.ts`):
- A task that leaves a project's queue by moving to ANOTHER project is in the destination project's group only,
  and the splitter cannot know the old queue from the incoming row alone. If the old project's remaining tasks are
  merged in an earlier chunk while the task still sits in their queue, and that queue has a duplicate or missing
  order, the renumbering differs from the whole apply (the queue repair writes orders without a clock and is not a
  join). The same holds inside a group cut by the cap.
- Because of the same repair, re-applying a `gtd` bundle that carries such a queue may renumber it again, in one
  call or in chunks alike: "re-applying changes nothing" holds for every other domain and table, a tombstone
  changes only in the `planned_order` it remembers (a task renumbered here, then deleted by a laptop that had not
  seen its last reorder), and the state after a re-apply equals the first pass except for `planned_order` (the test
  helper compares exactly that).

**Equivalence is proven by tests, not argued.** `apply-chunked.equivalence.test.ts` runs seeded random
operations on three senders and a target with local edits of its own (collisions, tombstones,
resurrections, cascades, recurring instances, finance units with splits, Pomodoro, proposals, settings, and the
two shapes the first review found: tasks leaving a Planned queue while the app renumbers the rest, and pending
proposals / suggestions cleared and regenerated; odd seeds keep the target stale until the end). It then applies
the senders' final bundles to two clones of the target, whole on one and in chunks of 1 to 3 entities on the
other, in the natural and in a shuffled order, and compares every row, clock, snapshot, alias, setting and logged
conflict. A third clone applies chunk by chunk and must pass `PRAGMA foreign_key_check`, have the apply flag down
and no mark left after EACH chunk; applying all chunks again must change nothing (except the `gtd` queue renumbering
above: no tombstone changes in anything but its `planned_order`, the state equals the first pass with
`planned_order` masked, and one more pass changes nothing else). A separate property (`expectGroupsIntact`) checks on every random bundle, with a cap of 1 and 2,
that no group other than a project's queue is ever cut. `apply-chunked.scenarios.test.ts` and
`apply-chunked.order.test.ts` build each group and each review repro deliberately; with the splitter as it was
(queue key on planned tasks only, proposals grouped by message) 11 and 39 of 40 random seeds, and those tests, fail.
The one declared tolerance of the comparison: a clock that the applying laptop INVENTS for a cascade or orphan
tombstone (`ReferenceGuard.freshClock`) is a counter of its own clock issued in the order the work happens, so
its value can differ between the two strategies (both are valid clocks above everything in the bundle); the
comparison normalises exactly those clocks.

**Every prefix is a valid state.** Each chunk is a complete change set merged by the same joins, so a
failure, a stop or a quit after any chunk leaves a database a smaller bundle could have produced; a child
never precedes its parent. The engine records the peer's applied hash only after the LAST chunk.

**Engine behaviour** (`engine-pull.ts`). `EngineOptions.applyLimits` (default `DEFAULT_APPLY_LIMITS`)
and `yieldBetweenChunks` configure it; the chunked apply lives in `applyStage` (stage 2 of the two-stage pull
above). The safety backup is decided in stage 1, from every decoded bundle, and taken once before anything is
applied, i.e. before the first chunk of the first bundle. After a bundle has been read the budget
(`PullOptions.budgetMs`) is checked ONLY between the chunks of that bundle, never inside one, and not before
its first chunk, so every read bundle gets its first chunk and every pull makes progress however tight the
budget. The bundle's hash and its `mergedSchemas` pair are recorded together, by `record`, only after its LAST
chunk. A pull that runs out of budget half way keeps
the chunks it applied, reports that bundle as `deferred` (shown as a `pending` peer) with the rest in
`remaining`, and remembers in
memory how far it got (keyed by peer, domain, bundle hash and limits): the next pull continues from there. After
a restart, or after a failed chunk, the bundle is applied again from its first chunk. **That repeat is not
cheap**: every chunk re-reads and re-compares its entities, measured at 60 to 95 percent of the cost of
applying them for the first time (below), because the merge has no persisted per-chunk "done" marker. It is correct
and bounded (each chunk is its own short slot), only slow; a persisted resume cursor is a follow-up. A chunk failure after at least one chunk was committed is reported as
a `bundle_partially_merged` issue naming the part ("part 3 of 12 failed; the 2 earlier part(s) were
kept"; French: "2 partie(s) sur 12 sont conservées"), with `DomainPullResult.partial = { kept, total }`, and the bundle is
retried whole at the next pull (a failure of the first chunk is `bundle_rejected` / `bundle_failed` as for a small bundle). `PullTotals` gains `chunksApplied` and `maxChunkMs`,
`DomainPullResult.chunks` gives `{ total, applied, maxMs }`. `republish` is passed to every chunk, so each
chunk that changed anything bumps `change_counter` in its own transaction (a crash between chunks cannot lose
the obligation to publish).

#### Limits

| Limit | Default | Meaning |
|---|---|---|
| backfill `rowsPerChunk` | 1,000 | rows (plus live clock rows) looked at per writer slot |
| backfill `statementsPerChunk` | 200 | statements the scan part of a chunk may issue (the recurring-instance baseline included: it takes what is left of `rowsPerChunk`, one unit per instance or backlog date) |
| apply `maxEntities` | 400 | entities per chunk (a group above it gets its own chunk) |
| apply `maxUnionRows` | 4,000 | grow-only-union rows per chunk (`gtd_task_events`, `ai_messages`) |
| apply `maxAliases` | 400 | alias rows per chunk |
| apply `maxSidecarRows` | 2,000 | recurrence occurrence/clear rows per chunk |
| apply `maxGroupEntities` | 1,500 | a group above this is cut into slices by id; the worst-case chunk (about 1,600 statements measured for 1,500 tasks) |

#### Measured numbers

`src/lib/sync/scale-measure.test.ts` (off unless `SYNC_SCALE_MEASURE=1`; the header documents the
command) over `test-support/synthetic-db.ts`: 5,000 tasks, 3,000 events, 50,000 finance transactions with
about 14,300 splits, 1,100 daily entries (about 70,400 entities, "1x") and twice that ("2x"), in-process
`node:sqlite` on an otherwise idle laptop (macOS, Node 22). A "slot" is one writer slot (one backfill
chunk or one `applySyncBundle` call). "+0.3 ms" means every SQL statement busy-waits 0.3 ms, standing in
for the Tauri IPC round trip that the in-process adapter does not have; the statements per slot are counted, so a real latency L gives a slot of about
`compute + statements x L`.

| Capture backfill (default limits) | 1x (70.4k entities) | 2x (140.8k) |
|---|---|---|
| single transaction, before this slice | 8.6 s, ONE slot, 5,146 statements | 17.1 s, ONE slot, 10,026 statements |
| chunked, in process | 7.6 s in 141 chunks | 15.7 s in 282 chunks |
| longest slot, in process | 110 ms | 325 ms (p95 111 ms) |
| statements per chunk | 63 median, 180 max | 74 median, 180 max |
| total statements | 7,538 | 14,857 |
| chunked, +0.3 ms per statement | 10.1 s, longest slot 151 ms | 19.8 s, longest slot 172 ms |

| First merge of a peer bundle whose transactions collide with the target's (chunks of 400) | 5,000 collisions | 20,000 collisions |
|---|---|---|
| chunks | 13 | 51 |
| statements per chunk | 1,727 median, 1,741 max | 2,078 median, 2,091 max |
| total statements | 21,678 | 104,073 |
| in process: total / longest slot | 2.5 s / 188 ms | 13.6 s / 331 ms (median 266 ms) |
| +0.3 ms per statement: total / longest slot | 9.2 s / 742 ms | 45.8 s / 955 ms (median 904 ms) |

The 20,000-collision merge (target of 70,400 entities, 25,000 aliases created) is about 8 s of work in one
slot before this slice; chunked, no slot exceeds a third of a second in process. A run on a machine that was busy
with other work saw one 2.3 s slot at +0.3 ms, so treat the longest slot as "about one second, up to a few
under load". **Projection for the real app:** a slot lasts about 0.3 s plus 2,091 statements times the IPC
latency per statement, i.e. about 0.9 s at 0.3 ms, 2.4 s at 1 ms, and stays under the 3 s target up to about
1.3 ms per statement. The backfill slot (180 statements at most) stays under half a second even at 1 ms.
Measure the real latency before changing the limits.

| Whole `finance` domain into an empty database (`applyChunked`, defaults) | 1x (64.3k entities) | 2x (128.6k) |
|---|---|---|
| chunks / total / longest slot | 161 / 9.9 s / 140 ms | 322 / 19.7 s / 87 ms |
| statements per chunk | 450 median, 1,230 max | 450 median, 1,230 max |
| the same bundle applied AGAIN (every chunk unchanged) | 6.1 s (62 %), longest 61 ms | 12.3 s (63 %), longest 66 ms |

The repeat is the cost of an interrupted run that restarts, and of nothing else: after a complete run the
peer's hash is recorded and the bundle is not read at all.

**Memory of the big `finance` bundle** (fresh process per stage group; `heapUsed` sampled every 4 ms where the
event loop runs, resident set from a helper process sampling `ps` every 20 ms; Node 22 / V8, NOT measured inside
the WKWebView):

| Stage | 1x | 2x |
|---|---|---|
| `listSyncChanges("finance")`: change set kept in memory | 80 MB heap, +174 to +207 MB resident while reading | 133 MB heap, +376 to +394 MB resident |
| encode (gzip): sampled heap peak | 110 MB | 167 MB |
| decode + validate: sampled heap peak | 83 MB | 132 MB |
| chunked apply of that set | flat at the set's size (80 MB), no growth per chunk | flat (130 MB) |
| bundle on disk: gzip / uncompressed | 1.7 MB / 48.7 MB | 3.4 MB / 97.4 MB |
| smallest `--max-old-space-size` the stages ran in (vitest itself uses about 30 MB) | between 160 and 224 MB | between 320 and 448 MB |

**Go / no-go for the webview.** The chunked apply adds no memory of its own: sub-change-sets share the rows of
the decoded set, so a 2x domain costs the decoded set (about 130 MB) plus the chunk being merged. The transient
peak is in READING the domain for a publish (`listSyncChanges`): a 2x finance domain needs 350 to 450 MB of
JavaScript heap at that moment, a 1x one stays under 224 MB. That is acceptable for a manual "Synchroniser maintenant"
on a desktop WebKit view, and it was the number to watch before publishes became frequent. The lifecycle slice
pairs automatic publishing with [per-domain change detection](#per-domain-change-detection-and-the-manifest-heartbeat),
so an ordinary edit reads only its own domain (a task edit never reads `finance`). **The heap inside the real
webview has still NOT been measured**: there is no desktop in the development environment, so the 350 to 450 MB
figure is a Node measurement and the first automatic publish of a very large `finance` domain (after the upgrade
that adds the counters, or the 30-day heartbeat) remains an unmeasured risk. Memory of a work laptop (`gtd` only)
is an order of magnitude lower (the `gtd` domain of the 2x database is about 10,000 entities).

**Honest limits of the measurement.** The adapter is in-process and synchronous; the per-statement delay is
busy waiting, not a real IPC and not the real SQLite file; one idle laptop; the data is synthetic and regular
(compresses 29x, real data compresses about 12x: [Sync bundle format and folder transport](#sync-bundle-format-and-folder-transport)).
The statement counts are exact and machine independent; `canonical-identity.scale.test.ts` pins the statements per
collision.

#### Not done here, on purpose

- A persisted per-chunk resume cursor for the apply. The lifecycle slice chose NOT to persist one: automatic pulls
  never pass a budget (the startup pull has a 4 s WAIT budget, after which the same pull simply continues in the
  background), so the in-memory index only matters to a manual or test caller, and a restart in the middle of a very
  large first merge repeats the bundle from its first chunk at about 60 % of the cost, unbudgeted. See
  [Automatic triggers](multi-device-sync.md#automatic-triggers).
- Running a backfill chunk from any automatic trigger: still not done. Startup only repairs the capture
  triggers, and while the backfill is unfinished the engine skips pull and publish with a visible status.
- Per-domain change detection for publishing: done in the lifecycle slice (see above). The real IPC latency per
  statement (which turns the statement counts of this section into slot lengths) is still unmeasured, and the
  lifecycle only logs the numbers that let a desktop session read it off (`statusReadMs`, `maxChunkMs`).

### Sync folder commands

`src-tauri/src/sync_folder.rs` (with `sync_folder/folder.rs`, `publish.rs`, `peers.rs`) is the native
half of the folder protocol: four commands registered in `main.rs` and wrapped by
`src/lib/sync/folder-api.ts`. They are called only through the folder transport
([Sync bundle format and folder transport](#sync-bundle-format-and-folder-transport)) and the enable flow of the
experimental sync ([Multi-device sync](multi-device-sync.md)); nothing calls them at startup. They are in-app commands, so like
`ensure_backup_dir` they need no Tauri capability entry.

**Path discipline (mirrors `backup.rs`).** Every command takes the user-chosen folder root, a
`role` (`gtd` or `personal`), an `environment` (`development` or `production`) and, where relevant,
device ids. Never a path inside the folder, a file name, or any other path. Device ids are
validated with the `device_id.rs` rule (`dev:` + lowercase UUID v4), so one can never contain a path
separator or `..`. Everything is built from `<root>/<sync|sync-dev>/dev-<uuid>/`; development builds
use `sync-dev/` and production `sync/`, exactly like `backups-dev/` and `backups/`.

**Device directory name.** The directory is the device id with `dev:` spelled `dev-`
(`dev:3f1c...` is `dev-3f1c...`), built and parsed only by `device_dir_name` /
`device_id_from_dir_name` in `sync_folder.rs`. A colon is illegal in Windows file names, Finder shows
it as `/`, and Drive for desktop may rename or skip such names, and changing the layout after anything
ships is expensive. The manifest's `deviceId` stays `dev:<uuid>`. Listing and reading map the
directory name to the id, and the manifest's `deviceId` must equal that mapped id. The parse is
strict (exactly `dev-` plus a lowercase UUID v4); anything else, including a `dev:<uuid>` directory,
is an invalid entry reported in `ignored`. **This deliberately differs from the spec text**
(`specs/done/multi-laptop-sync.md`, "Folder protocol", which writes `<deviceId>/`); the spec's tree is
updated in the final documentation slice. The root must
already exist: an unmounted Google Drive path is `folder_not_found`, and no command ever creates it
(or any parent). The root is canonicalized once (a `~/Google Drive` symlink is followed there);
inside the sync directory symlinks (device directories, manifests, bundles) are never followed.

**Roles and the marker.** A role decides which domains a folder may hold: `gtd` accepts only the
`gtd` domain, `personal` accepts `personal` and `finance`. Any other pair is `domain_not_allowed`,
checked before anything is written, so a `personal` bundle cannot be written into the shared GTD
folder by passing the wrong role. `sync_prepare_folder(folderDir, role, environment,
otherFolderDir?)` is the configuration-time call. It writes `.trackdidia-folder-role`
(`{"role": "gtd", "formatVersion": 1}`) at the root (temp file, fsync, rename; never over an
existing marker), creates `sync/` or `sync-dev/`, and refuses (`role_mismatch` / `nested_folder`,
writing nothing) a folder that:

- already carries the OTHER role's marker, or an unreadable/unknown marker (never overwritten);
- is to be the `gtd` folder and contains `backups/` or `backups-dev/` (it looks like the personal
  backup folder, whose database copies hold everything);
- is nested with the other role's folder: the same folder or a path prefix of `otherFolderDir`
  (compared canonically when the other folder exists, lexically when it is unmounted), a folder of
  the other role found by marker in any ancestor, or one directly beneath it.

The other three commands re-check the cheap parts on every call: the root exists, carries THIS
role's marker (a never-prepared folder is `folder_not_prepared`, so nothing is written into an
unchecked folder) and, for `gtd`, still has no `backups/`. A user who later points the backup
destination at the shared GTD folder therefore stops publishing instead of silently sharing backups.

**Publish.** `sync_publish(folderDir, role, environment, deviceId, domain, bundleBase64, rows,
manifestJson)` writes, in `<sync>/dev-<uuid>/`:

1. `<domain>-<generation>.bundle.partial`, fsync, rename to `<domain>-<generation>.bundle`, then a
   directory flush so the bundle's name is durable before the manifest can be;
2. `manifest.json.partial`, fsync, rename to `manifest.json`: the manifest is written LAST and is the
   commit point, then another directory flush;
3. housekeeping that can never fail the publish: keep this domain's new generation and the
   previously COMMITTED one (a reader mid-download of the old one does not lose it; with no readable
   previous manifest, the newest older bundle on disk), delete every other bundle of the domain
   (orphans of crashed publishes and older generations) and any leftover `.partial` of ours. A
   deletion that fails is returned as a warning.

The manifest is built and size-checked (1 MiB) BEFORE the bundle is written, so a refused manifest
(`too_large`) leaves no orphan bundle behind. A device directory holding more than 2000 files refuses
the publish (`io`) rather than guessing generations from a truncated listing.

Leftover partials are removed before being recreated and the new one is created exclusively, so a
write can never follow a planted symlink. Rust owns the generation: the previous generation of this
domain in the device's manifest, or the highest `<domain>-<n>.bundle` already on disk (an orphan from
a publish that crashed before its manifest), plus one, so a name a peer may be reading is never
reused. Rust computes `sha256` and `bytes` of the stored bundle and writes the per-domain entry
`{generation, file, sha256, bytes, rows}`, MERGED into the device's existing manifest, so publishing
`finance` keeps an earlier `personal` entry. `manifestJson` carries everything else (`deviceName`,
`schemaVersion`, `profile`, ...) and its `deviceId` must equal the `deviceId` argument
(`device_id_invalid`); any `domains` in it is discarded. If the device's existing manifest cannot be READ
(an I/O failure such as a permission error or a failing Drive download, as opposed to malformed JSON)
the publish aborts with `io` before writing the bundle or the manifest, so the other domains'
committed entries are never dropped from discovery; the caller retries. A manifest that is readable
but malformed is replaced (with a `previous_manifest_ignored` warning), and a missing one is the
first publish. A crash between the bundle and the
manifest leaves the previous manifest valid and its bundle intact. A directory flush the volume does
not support is a warning (`directory_sync_failed`), not an error: a cloud-synced folder may not
implement it, and the reader's `bytes`/`sha256` check, not the flush, is what keeps a manifest that
outlived its bundle from ever being applied.

**Publish lock and timeouts.** Publishes to one device directory are serialized by an in-process lock
held for the whole publish (no lock file: it would sync to Drive and survive a crash). All four
commands run their blocking I/O on the blocking thread pool under a timeout (prepare and list 20 s,
read and publish 45 s) and reject with `timeout` instead of hanging on an online-only Drive file. A
timed-out call cannot be interrupted: a read stays blocked in its thread until the OS returns, and a
publish that was already running finishes underneath, which is why the lock exists. A publish whose
caller timed out while it was still WAITING for the lock never starts; `sync_prepare_folder` behaves
the same behind its own lock (a queued prepare that timed out writes no marker and creates no
`sync/`). After a `timeout` the caller
cannot know whether a publish committed; the next `sync_list_peers` shows it in `own`.

**List.** `sync_list_peers(folderDir, role, environment, ownDeviceId)` returns `{peers, own,
ignored}`. `peers` are the other devices' manifests, sorted by device id; `own` is this device's own
manifest (its generations, so a transport needs no fifth command). A missing `sync/` directory is an
empty result. Nothing under `sync/` is trusted and nothing is an error: a directory whose name is not
a valid device id (a Drive "(1)" copy), a non-directory, a symlink, an unreadable, non-JSON,
non-object or oversized (over 1 MiB) manifest, a manifest whose `deviceId` differs from its directory,
or a `manifest (1).json` conflict copy is skipped and listed in `ignored: [{path, reason}]` (paths
relative to the sync directory, at most 100 reported). `.partial` files and dotfiles are skipped
silently. In a returned manifest, `domains` entries the role does not allow, or that are not exactly
`{generation, file, sha256, bytes, rows}` with `file == "<domain>-<generation>.bundle"`, are REMOVED
and reported (`domain_not_allowed`, `invalid_domain_entry`); the engine still filters, this is
defense in depth.

**Read.** `sync_read_bundle(folderDir, role, environment, ownDeviceId, peerDeviceId, domain)` reads
the peer's manifest again in Rust and takes the file name from it (the webview never supplies one;
a manifest naming any other file is invalid). The peer directory must be a real direct child of the
sync directory and the bundle a regular file inside it (a symlink, FIFO or device node is refused).
On unix every read of a manifest, marker or bundle opens the file with `O_NOFOLLOW | O_NONBLOCK` and
judges the type and size from the OPENED handle (`fstat`), so a regular file swapped for a symlink
between a path check and the open is rejected (`ELOOP` is a not-regular entry, never an error that
aborts a listing) and a FIFO can never block the open; only the last path component is covered, the
directories above it are validated separately. Non-unix builds keep the weaker check-then-open order. Size must equal the manifest's `bytes` and the SHA-256 its
`sha256`. The result is `{status: "ok", bytesBase64, generation, sha256, bytes, rows}`, or
`{status: "notReady", reason}` for a missing peer directory, manifest, domain or file, a size or
hash mismatch (`size_mismatch`, `hash_mismatch`), or an unreadable peer manifest
(`manifest_unreadable`), i.e. a download Drive has not finished or a transient failure. In listings,
`manifest_unreadable` is the one RETRYABLE `ignored` reason (nothing is remembered; the next listing
reads the file again), unlike the malformed reasons. Only an
unreachable or unprepared folder, a refused request, `too_large` or `timeout` is an error. The
generation and sha returned are those of the manifest read at that moment, which can be newer than
the one the caller listed.

**Errors** are `{code, message}`: `folder_not_found`, `folder_not_prepared`, `role_mismatch`,
`nested_folder`, `domain_not_allowed`, `device_id_invalid`, `too_large`, `timeout`, `io`,
`invalid_argument` (unknown role/environment, bad base64 or manifest JSON). `folder-api.ts` turns
them into `SyncFolderError` with the same `code`.

**Limits and IPC encoding.** Rust treats a bundle as opaque bytes; it never decodes one. Bytes cross
the IPC boundary as base64 text inside the JSON message (simple, testable, one encoding in both
directions), about 4/3 of the bundle size, and the webview holds the string, the decoded bytes and
its parsed copy at once, so peak memory is several times the bundle. The cap is 64 MiB per bundle
(`MAX_BUNDLE_BYTES`; real bundles are on the order of a megabyte), manifests are capped at 1 MiB, the
marker at 4 KiB, directory scans at 2000 entries. Dependencies: `sha2` and `base64`, both already in
the lockfile transitively.

**Known limits and obligations for later slices.**

- The settings slice must ALWAYS pass the configured backup destination as `otherFolderDir` when
  preparing the shared GTD folder (and the GTD folder when preparing the personal one): the nesting
  check by path only exists when the other folder is given.
- `prune_backups` must receive the device id whenever `buildBackupFileName` does; a tagged file name
  pruned without the id would never be selected (and the legacy group would never shrink).
- Publish serialization is an in-process lock. Two app processes with the same device identity would
  not exclude each other; `tauri-plugin-single-instance` is needed before any Windows or Linux build
  (macOS launches one instance per app bundle).
- CI (`.github/workflows/ci.yml`) runs `cargo check` and `cargo clippy` but never `cargo test`, so the
  Rust tests described here run only locally (`npm run verify:all` does not run them either).
- Directory scans stop at 2000 entries (listing reports `too_many_entries`).

**Tests.** Rust unit tests in `sync_folder/tests.rs` (temp directories only) cover path building and
dev/prod separation, device id and traversal refusals, symlinks, partial leftovers, the manifest-last
crash window, manifest merge, generation pruning, hash/size mismatch, an unmounted root creating
nothing, the marker rules, the role/domain matrix, conflict copies, size caps, concurrent and queued
publishes and the read timeout path; `src/lib/sync/folder-api.test.ts` covers the wrappers and error
mapping with a mocked `invoke`.

### Sync bundle format and folder transport

`src/lib/sync/bundle.ts` encodes a `SyncChangeSet` to the bytes stored in the folder and decodes them back;
`src/lib/sync/transport-folder.ts` implements `SyncTransport` over the folder commands. Both are used only by
the experimental, manual sync ([Multi-device sync](multi-device-sync.md)).

**Format** (`formatVersion` 3; formats 1 and 2 are still read, see [Tombstones carry the last field values](#tombstones-carry-the-last-field-values)). One plain-ASCII preamble line, then the body:

```text
trackdidia-sync-bundle 3 gzip\n         preamble: magic, format version, compression (gzip | none)
<body>                                   a gzip stream of the following lines (or the raw text with `none`)
  {"kind":"header","formatVersion":3,"domain":"gtd","deviceId":...,"schemaVersion":49,"hlcHigh":...,
   "counts":{"entities":n,"settings":n,"occurrences":n,"clears":n,"aliases":n,"conflicts":n,"unionTables":{"<table>":n}}}
  ["e", <entity>]  ["u", "<table>", <row>]  ["s", <setting>]  ["o", <occurrence>]  ["c", <clear>]  ["a", <alias>]  ["x", <conflict>]
```

One record per line, so neither side builds the whole change set as one string: encoding feeds the compressor
batches of about 1 MiB of lines; decoding parses line by line as the decompressor produces them. The header's
`counts` (every union table is listed, empty ones too) let the reader prove it received everything.
`decodeBundle` returns the SHAPE of a change set, unvalidated; `validateChangeSet` is the gate and runs on it
unchanged, and `validateChangeSet(decodeBundle(encodeBundle(x)))` deep-equals `x` (tests cover unicode, lone
surrogates, multi-megabyte strings, own `__proto__` keys, empty change sets and empty union tables).
`manifest.rows` is the number of records.

**Compression** is the platform's `CompressionStream` / `DecompressionStream` (Safari 16.4+, Chromium, Node 18+): no
dependency is added (`fflate` is not in the lockfile). Where the runtime has none, a bundle is written with
`none`; a gzip bundle cannot be read there (`compression_unavailable`, reported as an `unsupported` transport
failure naming a required update, not as a corrupt peer).

**Hostile input** is rejected with a typed `SyncBundleError` before anything reaches a database: no/foreign preamble
(`bad_preamble`), a format other than 1 or 2, or a header that names another format than its preamble (`unknown_version`), an unknown compression, a stream that is not gzip, was
cut or damaged (`bad_gzip`), a body that inflates beyond **8 x 64 MiB = 512 MiB** or an uncompressed body over it
(`decoded_too_large`: the output is counted while it streams and the decompressor is cancelled, so a bomb never
materializes), a line over 16 MiB, invalid UTF-8 or JSON, a malformed header or record, a header declaring another
domain when the caller asks for one (`wrong_domain`, checked before any record), and records that do not match
the header counts (`count_mismatch`: truncated, padded, or rows of an unlisted table). A decode failure of VERIFIED
bytes reaches the engine as text it cannot validate, so the engine rejects the bundle with the peer's name
(`bundle_invalid`); the reason code goes to the debug log, never any content.

**Measured sizes** (synthetic database, `node:sqlite`; ids and hashes random, so the compression ratio is conservative):

| Domain | Records | Uncompressed body | gzip bundle | Encode | Decode | `validateChangeSet` |
|---|---|---|---|---|---|---|
| `gtd` (5,000 tasks, 3,000 events, 40 projects) | 8,040 | 13.7 MiB | 0.86 MiB (16x) | 136 ms | 77 ms | 85 ms |
| `personal` (1,100 daily entries) | 1,101 | 4.0 MiB | 0.14 MiB (29x) | 21 ms | 23 ms | 25 ms |
| `finance` (50,000 transactions, 15,000 splits) | 65,005 | 61.9 MiB | 5.27 MiB (12x) | 449 ms | 221 ms | 174 ms |
| `finance` at twice that (100,000 tx, 30,000 splits) | 130,005 | 123.9 MiB | 10.57 MiB | 889 ms | 453 ms | 377 ms |
| `gtd` at twice that (10,000 tasks, 30,000 events) | 40,040 | 33.3 MiB | 2.27 MiB | 286 ms | 115 ms | 176 ms |

The 64 MiB cap is therefore about six times the largest bundle measured (10.6 MiB); base64 over the IPC makes it 14.1 MiB.
The text is far larger than the file: the webview holds the inflated text's objects while it validates, so a very large
`finance` domain needs a few hundred MiB of heap at that moment. Over the cap, publish and read are a permanent
`too_large` (see below); if real bundles approach about 16 MiB the IPC should switch to raw binary.

**Folder transport.** One `FolderTransport` per folder role (`createFolderTransport`): `gtd` declares `["gtd"]`,
`personal` declares `["personal", "finance"]`; the role, folder and environment travel with every command, and a
domain the folder does not carry is refused before it is encoded (`internal`, never reaching the host, which would
refuse it as `domain_not_allowed` too).

- `listPeers` passes through the host's defensively parsed manifests (non-objects dropped; the engine's gates do the rest) and
  keeps what the host ignored (`lastListing()`), which the `/sync` page lists. Stray files never throw.
- `readBundle` returns `{ notReady }` for the host's `notReady`, and also when the manifest moved between the listing and
  the read (the hash the engine would record must be the hash applied). Otherwise it decodes.
- `publish` encodes, refuses over 64 MiB locally (`too_large`, no IPC), sends the manifest fields the engine and the page need
  (`formatVersion`, `deviceId`, `deviceName`, `appVersion`, `schemaVersion`, `writtenAt`, `hlcHigh` (the highest clock published to
  this folder across domains), `profile`, `calendarSyncEnabled`; the host merges the domain entry) and serializes this
  device's publishes. The encoder enforces the decoder's 16 MiB line cap: one record over it fails at publish with
  `line_too_long`, reported as a persistent `too_large` failure (no IPC), not as a bundle every reader would reject. The same
  holds for the total: the encoder counts the uncompressed body while it streams and stops at the decoder's own cap
  (`MAX_DECODED_BUNDLE_BYTES`, 512 MiB; `EncodeBundleOptions.maxBodyBytes` lowers it for tests) with `body_too_large`,
  mapped to the same persistent `too_large` failure with no IPC. Before this, a highly compressible domain (513 records of
  about 1 MiB encode to well under a megabyte) was published successfully and then rejected by every reader
  (`decoded_too_large`). Property-style tests sweep sets just under and just over the cap and assert that exactly the
  accepted ones decode under it.
- `ownGeneration` reads the device's own manifest from `sync_list_peers`.
- Error mapping: `folder_not_found`, `folder_not_prepared`, `io` -> `SyncTransportError("unreachable")` (a retryable warning: an
  unmounted Drive, or a marker still downloading); `timeout` -> `"timeout"`; `role_mismatch`, `nested_folder` ->
  `SyncTransportFailure("configuration")`, which the page shows prominently with "choose another folder";
  `too_large` -> `"too_large"` (persistent); `domain_not_allowed`, `device_id_invalid`, `invalid_argument` and anything
  unrecognized -> `"internal"` (a bug, not a retry).
- `SyncTransportError` carries the host's code as `reason` (`folder_not_prepared`, `io`, ...), which becomes the issue's
  `detail`, so `/sync` can say "use Revérifier les dossiers" for a never-prepared folder instead of "Drive unmounted".
- Timeouts: the engine gives up on a transport call after 30 s while the host's own publish and read timeouts are 45 s
  (prepare and list 20 s). The engine's 30 s therefore usually fires first; the host call keeps running underneath, which
  is why publishes are serialized. The transport reconciles a publish through the device's own manifest only when the host itself reports the timeout; when the engine abandons the call first, that later result is discarded and the next run republishes the same data as one extra generation (harmless).
- **Fencing** (the contract above). The folder transport implements both halves: (1) every publish of the device goes
  through one FIFO queue that holds for the WHOLE operation (encode, `sync_publish`, the read-back after a host timeout)
  and keeps holding when the engine abandons a call, because the abandoned operation is still in the queue and the
  next publish waits for it, so commits happen in call order; (2) at the commit point (checked when the operation
  starts and again right before `sync_publish`) a publish whose `publishSeq` is older than one that already
  committed, or older than one requested since for the same (`engineId`, domain), is rejected with
  `SyncTransportError("stale_publish")` and writes nothing: a snapshot queued behind a slow one supersedes it. A publish
  that is already running cannot be recalled, so after the engine's timeout the older snapshot may commit first; the
  newer one commits after it, and the engine's late-completion repair republishes if anything is still missing. Tests:
  `transport-folder.test.ts` ("fencing"), including the engine with a publish held past its timeout.
- A **publish that times out** may still commit in the host (it keeps running underneath). The transport reads its own manifest
  back: when the new bundle (same SHA-256) is there it reports success with that generation instead of a failure that would
  publish a second generation of the same data; otherwise it reports the timeout.

### Legacy email triage tables (unused)

The email triage feature was removed (see [LLM bridge](llm-bridge.md) for the replacement),
but migrations are append-only, so migrations 29–32 still create these tables and the app
never reads or writes them: `email_triage_settings`, `email_triage_accounts`,
`email_triage_conversations`, `email_triage_aliases`, `email_triage_messages`,
`email_triage_classification_attempts`, `email_triage_reviews`, `email_triage_evaluations`,
`email_triage_desired_effects`, and `email_triage_audit_events`. Existing user databases keep
whatever they contain; nothing deletes it. `gtd_tasks.source_url` (added by migration 29) is
live: it holds the link-back URL of tasks created through the MCP `add_tasks` tool, and
tasks created by the old triage keep `source = 'email_triage'`.

Provider refresh tokens and the triage classifier key that the old feature wrote to the OS
vault are no longer addressable (`vault.rs` only resolves `calendar_credentials`, `calendar_freebusy`, `oura_client`, `oura_tokens`, `google_health_client`, `google_health_credentials`, `renpho_client` and `renpho_session`); they remain
as orphaned entries in the macOS Keychain under the `trackdidia` service until deleted there.

### Finance tables

Migration 37 is purely additive (no `ALTER TABLE` on any existing table) and creates
every `finance_*` table in one migration. See
[finance.md](finance.md) for the full data model and repository contract; this is the
storage-layer summary.

- `finance_people`, `finance_accounts`, `finance_categories`: household, account, and
  category taxonomy. `finance_accounts.external_key` is a nullable unique column
  binding an imported file's account label to an account.
- `finance_transactions`: one row per transaction, `UNIQUE(account_id, dedupe_hash)` so
  re-importing the same file inserts nothing. `category_source = 'user'` is never
  touched by any automatic stage.
- `finance_transaction_splits`: a transaction's amount, split across categories; the
  parent keeps the full amount and reports expand splits when present.
- `finance_rules`, `finance_merchant_memory`, `finance_category_suggestions`: the
  classification/learning loop's inputs and pending-review queue. A partial unique
  index keeps at most one pending suggestion per transaction.
- `finance_budget_entries`, `finance_budget_months`: YNAB-style envelope assignments
  and advisory month-close state (Phase 5; schema ships now, no arithmetic yet).
- `finance_recurring_series`, `finance_account_balance_snapshots`: recurring-bill
  detection (Phase 6) and daily balance history, also read by the Phase 7
  forecast engine (active series and `onBudgetBalance` respectively). Snapshot
  `source` is `derived` (daily job) or `statement` (written by
  `applyFinanceStatementBalance`, which also re-bases
  `finance_accounts.opening_balance_minor`; see
  [finance.md](finance.md#statement-import-financesimport-relevé-de-compte-pdf)).
  No schema change: both values already fit the existing columns.
- `finance_import_profiles`, `finance_import_batches`: saved column-mapping profiles
  (unique by header signature) and one row per import run, used by
  `undoFinanceImportBatch`.

Multi-device sync of these tables (experimental and opt-in) is described in
[Finance tables, the categorization unit and statement anchors](#finance-tables-the-categorization-unit-and-statement-anchors).

The three system categories (`fincat:non-categorise`, `fincat:transfert`,
`fincat:split`) are inserted by migration 37 itself, because engine code
hard-references those ids. The deterministic default French taxonomy
(`fincat:alimentation`, …) is **not** in the migration: `src/lib/finance/default-categories.ts`
holds the fixed-id list, seeded idempotently (`INSERT OR IGNORE`) through
`seedFinanceDefaultCategories()` on both repositories, gated on
`AppSettings.financeCategoriesSeededAt`.

Migration 39 (`create_finance_alert_notifications`, additive, next free id
after 38) adds a single small table, `finance_alert_notifications
(alert_key, notified_on_date, notified_at)` with primary key
`(alert_key, notified_on_date)`. It exists only to rate-limit the Phase 7
desktop notification to once per day per alert key (see
[finance.md](finance.md#forecasting-and-proactive-alerts-phase-7)); it is
never read when rendering the alerts list itself. Like every other finance
table, it is included in `VACUUM INTO` backups automatically.

## Backup behavior

Backups require a destination folder stored in `AppSettings.backupDestinationDir`.
Until that folder is chosen, manual export is disabled and automatic backup checks
skip without updating `lastBackupAt`. Desktop mode shows an app-wide banner linking
to Settings when automatic backup is enabled and no folder is set. There is no
Google OAuth or Drive API; Drive sync happens only if the chosen folder is already
managed by Google Drive for Desktop.

The chosen destination must already exist at backup time. The host creates only the
environment subdirectory under it (`backups/` or `backups-dev/`). If Google Drive
for Desktop is unmounted, the backup fails instead of recreating a local shadow of
the Drive path.

**Backups and automatic sync take turns.** While the automatic sync triggers are active (debug mode on and
`multiDeviceSyncEnabled`), `useAutoBackupScheduler` runs each backup in the app's exclusive lane, the same serial
queue every automatic pull and publish (the startup pull and its background tail included, and the safety backup
inside a pull, and "Synchroniser maintenant") runs in. A backup that waited for a sync checks again that it is still due once it has the lane
(the sync's own safety backup may have made it unnecessary). A manual backup from Settings is not queued (the
writer queue serializes its SQL anyway). With sync off the scheduler gets no lane and behaves as it always did.

Manual and automatic backups then:

1. Confirm the chosen destination exists, then create `{destination}/backups/` or
   `{destination}/backups-dev/`.
2. Call:

```sql
VACUUM INTO '<absolute backup path>'
```

3. Best-effort keep only the newest 30 files whose names match
   `trackdidia-(manual|auto)-backup-*.db`. Other files in the folder are ignored.
   Manual and automatic snapshots share the same cap. Sort uses the timestamp in the
   filename so mixed kinds stay chronological. A prune failure does not fail the
   backup or block `lastBackupAt`; undeletable files are skipped and logged.
   Retention is counted per group (see below); today there is only the legacy group.

This creates a self-contained SQLite snapshot without copying live WAL files.
Filenames contain the backup kind (`manual` or `auto`) and a sanitized timestamp.

**Per-device names.** `buildBackupFileName(createdAt, kind, deviceId?)` in
`src/lib/backup.ts` and the `prune_backups` command accept an optional device id, so two laptops
backing up into one `backups/` do not prune each other's snapshots. With a device id the name is
`trackdidia-(manual|auto)-backup-<deviceTag>-<timestamp>.db`, where `<deviceTag>` is the first eight
hex digits of the id's UUID (`dev:3f1c0b9c-...` gives `3f1c0b9c`; the id is validated first, so a tag
can never hold a path separator). A legacy timestamp starts with a year (`2026-...`), so the two forms
are never confused, and `is_backup_file_name` recognizes both. Retention is 30 files per group: each
tagged device keeps its own 30, the legacy untagged files form their own group, and a prune only ever
selects files of ITS group. A device never prunes another device's files, a caller without a device id
never touches tagged files, and a tagged caller never touches legacy files (they cannot be attributed
to a device).

`AppRepository.createBackup(kind, { deviceId? })` is the single place a backup is named and pruned. With an
explicit id (the sync safety backup) it uses it; otherwise, **while `multiDeviceSyncEnabled` is on**, the
SQLite repository reads this device's id from the NATIVE device-id file (`sync_device_id`, injected into the
repository), so every manual, automatic and safety backup of a sync-enabled laptop is tagged. It never reads the
`sync_identity` row for this: a database copied or restored from another laptop carries that laptop's identity, and
naming or pruning backups under its tag would evict its snapshots. An unreadable native id falls back to the legacy
name. The same id is passed to `prune_backups` whenever the file name carries it (a
tagged file pruned without the id would never be selected). An id that is not a valid device id, or a native id that cannot be read, never blocks a
backup: the legacy name and an unlabeled prune are used. With sync off, backup behavior (names, one 30-file cap)
is exactly the legacy one. Two devices sharing a tag would share a group (about a one-in-four-billion chance);
nothing else would go wrong.

**The shared GTD sync folder never receives a backup.** A backup is a full copy of the database (finance, journal,
AI memory). While `syncGtdFolderDir` is set, `createBackup` (manual, automatic, safety) throws a typed
`BackupDestinationError` (`overlaps_sync_folder`, French message) before anything is written when `backupDestinationDir`
is the same folder, a folder inside it or a folder around it (`backupDestinationOverlap`, the same text rule as the
picker). The Settings backup-folder picker refuses such a choice, and an app-wide banner says backups are stopped while the
stored settings overlap (so the scheduler does not fail silently). With no GTD folder set nothing changes. The native
`ensure_backup_dir` also refuses a destination that is, lies inside, or directly contains a directory carrying a `gtd`
`.trackdidia-folder-role` marker, before creating `backups/` (`gtd_marker_around` in `sync_folder/folder.rs`).
The directory that actually receives the database is judged too, not only the root it hangs from
(`refuse_aliased_backup_dir` in `backup.rs`): a `backups` / `backups-dev` that is a **symlink is refused whatever it
points to** (a link to the shared folder would pass the root check and `VACUUM INTO` would follow it; a link to an
ordinary folder, or a dangling one, is refused too, by decision: a backup folder is a real directory); an existing real
one must not be or contain a `gtd`-marked folder; and what the name resolves to must be exactly `<canonical root>/<name>`
(which also catches aliases `is_symlink` does not report, such as a Windows junction), checked before and after
`create_dir_all`. A destination ROOT that is a symlink is still followed once, and is judged by its canonical target. The
same check guards `prune_backups`, so retention never deletes through an alias. Refusals start with
`overlaps_sync_folder:`; `createBackup` turns that rejection into the typed `BackupDestinationError` (`toBackupDirError`),
and any other native rejection stays an `Error` with its message, so Settings, the scheduler log and the safety backup
(`/sync`: `safety_backup_required`, nothing merged) show the real reason instead of a generic fallback.

Backups include all AI tables (`ai_messages`, `ai_proposals`, `ai_memories`) plus
settings JSON (OpenRouter and RescueTime keys). Distilled personal statements in
`ai_memories` are therefore part of every backup copy. `pastor_verse` rows in
`ai_messages` (surface for the "Pasteur IA" verse-of-the-day card) are ordinary rows
in the same table — no migration was needed to add that surface, since `surface` is
`TEXT NOT NULL` without a `CHECK` constraint. The checked-in `verses.json` catalog
itself lives in the repository, not in SQLite, so it is not part of a backup.

Finance data (`finance_*` tables) lives only in the local SQLite file and is
therefore included in every `VACUUM INTO` backup like any other table. There is no
separate finance export or redaction step. Because an import is the largest single
write the app has ever performed and a restore replaces everything at once, take a
manual backup from Settings before the first real import.

Automatic backups:

- default to enabled;
- default interval is 24 hours;
- are checked at startup and every hour while the app remains open;
- run only when a destination folder is set and `lastBackupAt` is old enough;
- use an in-memory guard to avoid concurrent backup attempts;
- update `lastBackupAt` and `lastBackupPath` after a successful snapshot, even if
  retention cannot delete older files.

The Settings screen can choose the destination folder, change the enable flag and
interval, and create a manual backup. Folder picking and backup buttons are disabled
in browser preview. The backup-directory card shows the resolved environment
subdirectory, or "Mode preview" in browser preview.

Native helpers: `ensure_backup_dir` and `prune_backups` in `src-tauri/src/backup.rs`
both take the chosen destination and environment (`prune_backups` also an optional device id);
they do not accept an arbitrary path. Folder picking uses `tauri-plugin-dialog`.

## Recovery

Settings → Sauvegarde → "Restaurer une sauvegarde…" (`src-tauri/src/restore.rs`):

1. The chosen file must pass SQLite's integrity check, carry a schema no newer than the app, and
   not come from the other environment's backup folder. A refusal changes nothing.
2. A copy is staged beside the database with multi-device sync switched off, and the app restarts.
3. Before the first connection, the current database and its `-wal`/`-shm` files are renamed to
   `<database>.before-restore-<unix time>` and the staged copy takes their place. Nothing is
   deleted; remove those files by hand once you are satisfied.

Older backups are migrated forward on that start. Read
[multi-device sync](multi-device-sync.md) before turning sync back on for restored data.

The manual procedure still works when the app cannot start:

1. Fully quit TrackDidia.
2. Preserve the current database and any `-wal`/`-shm` files before changing them.
3. Choose a verified backup from the matching environment subdirectory of the
   configured destination (`backups/` or `backups-dev/`). At most 30 snapshots are
   kept there (per device once per-device names are in use).
4. Replace the matching environment database file with a copy of that backup.
5. Restart the application and verify entries, tasks, and settings.

Leave the `device-id`/`device-id.dev` file in place when restoring; it identifies this
installation, not the data.

Do not restore a development backup over production (or the reverse) without
explicitly choosing that outcome. Do not perform this operation automatically in a
code task.

## Data safety and privacy

- The database contains personal journals, principles, goals, tasks, and AI
  configuration.
- `app_settings.value` may contain the OpenRouter API key and the RescueTime API key in plaintext.
- `time_entries` can hold window titles, commit subjects and chat conversation names (see
  [time-allocation.md](time-allocation.md#privacy)); a backup keeps what it was made with.
- Backups contain the same sensitive data as the source database.
- Treat locally built `dist/` artifacts and database backups as sensitive.

## Related documentation

- [Architecture](architecture.md)
- [GTD](gtd.md)
- [AI, settings, and privacy](ai-settings-and-privacy.md)
- [Calendar sync](calendar-sync.md)
- [Desktop builds](desktop-builds.md)


A backup made under the work profile is refused by the native host when its canonical destination
is inside, contains, or is a personal-role folder. The host checks the destination subtree and
ancestors, refuses unreadable markers and aliases it cannot safely verify, and checks before
creating the backup directory and again after. The same profile is supplied for manual, automatic
and sync safety backups and retention. Personal backups retain their existing behavior.
