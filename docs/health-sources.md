# Health sources (Oura, Google Health)

Back to [Documentation Index](index.md). Chronology: [logs/health-sources.md](logs/health-sources.md).

TrackDidia can hold daily health metrics from two providers, **Oura Ring** and **Google
Health** (the successor of the Fitbit Web API), and merge them per metric by a configurable
source precedence. This page documents what is **shipped**: the storage layer and the pure
merge engine. Provider clients, fetching, the Settings UI and the Today/review integration
are separate slices and are not described here until they ship.

The merged value is a **suggestion only**. An explicit value the user entered in a daily
entry always wins elsewhere in the app, exactly like the suggested GTD/Pomodoro metrics in
[daily-routines.md](daily-routines.md). Daily-entry formulas are unchanged.

## Source files

| Concern | File |
|---|---|
| Types, merge engine, preferences, record normalization (pure, no I/O) | `src/domain/health.ts` |
| SQLite store / in-memory store | `src/lib/storage/health-sqlite-store.ts`, `src/lib/storage/health-memory-store.ts` |
| Repository methods | `AppRepository` in `src/lib/storage/repository.ts`, both `TauriSqliteRepository` and `MemoryRepository` |
| Schema | migration 50 `create_health_sources` in `src/lib/storage/migrations/index.ts` |

## Data model

### `HealthDailyRecord` (table `health_daily_records`)

One normalized row per `(source, date)`; `source` is `oura` or `google_health` (also a
`CHECK` constraint) and `date` is the local calendar day `YYYY-MM-DD` (the day the sleep
ends on). Every metric is nullable:

| Field | Meaning |
|---|---|
| `sleepMinutes` | Total time asleep, minutes |
| `sleepStart` / `sleepEnd` | ISO timestamps (explicit `Z`/offset) of the main sleep; kept only when both are valid and `sleepEnd` is after `sleepStart`, otherwise both are `null` |
| `sleepStages` | `{ deepMin, remMin, lightMin, awakeMin }` or `null` (all-or-nothing; stored as four columns) |
| `sleepEfficiency` | Provider-reported efficiency; display only, not a merge metric |
| `sleepScore`, `readinessScore` | Provider scores |
| `hrvMs`, `restingHeartRate` | Nightly HRV and resting heart rate |
| `steps`, `activeCalories`, `totalCalories` | Daily activity |
| `sourceUpdatedAt` | The provider's own last-modified stamp, when it gives one |
| `fetchedAt` | When TrackDidia fetched the row (ISO instant with an explicit `Z`/offset) |

Normalization (`normalizeHealthDailyRecord`, applied by **both** repositories so they store
identical values): an unknown source, an impossible date or an invalid `fetchedAt`
**throws** (and rejects the whole batch). `fetchedAt` must be a real calendar instant with a
four-digit year and an explicit `Z` or `±hh:mm` offset (`parseHealthTimestamp`): a timezone-free
stamp or an impossible date such as `2026-02-30T12:00:00Z` is rejected rather than rolled over or
read in the local zone, because it decides which snapshot wins. A negative or non-finite number
becomes `null`. `fetchedAt` is rewritten with `toISOString()` so two stamps compare exactly as
strings. A sleep period with an unparsable, timezone-free or out-of-order end is stored as no
timing (both `null`), and the merge re-checks this, so a malformed period on the preferred
source falls back to the next source instead of hiding it.

### `HealthConnection` (table `health_connections`)

One row per source, created on first save. Reading a source that was never saved returns the
default (`enabled: false`, `connected: false`, `lastSyncStatus: "never"`). Fields: `enabled`,
`connected`, `accountLabel`, `connectedAt`, `lastSyncAt`, `lastSyncStatus`
(`never` | `ok` | `error`), `lastError`, `needsReconnect`, `updatedAt`.

### Merge preferences

`HealthMergePreferences` is an ordered list of sources per metric. It is stored as the
`healthMergePreferences` key of the settings JSON (see [storage-and-backups.md](storage-and-backups.md#app_settings)),
always complete after `normalizeAppSettings`, and read/written with
`getHealthMergePreferences` / `saveHealthMergePreferences`.

## Merge rules

`mergeHealthDay(date, recordsForDate, preferences?)` and
`mergeHealthRange(records, from, to, preferences?)` return `MergedHealthDay` values: per
metric `{ value, chosenSource, alternatives, disagreement }`.

- **Precedence.** The first source in the metric's order that has a non-null value wins; a
  missing value falls down the list. Zero is a value, not "missing". Sleep timing is one unit
  (start and end), as are sleep stages.
- **Alternatives.** The other sources' non-null values, in preference order.
- **Defaults** (the user finds Fitbit data via Google Health more accurate for sleep):

  | Metric | Order |
  |---|---|
  | `sleepDuration`, `sleepTiming` | Google Health, Oura |
  | `sleepStages`, `sleepScore`, `readinessScore`, `hrv`, `restingHeartRate` | Oura, Google Health |
  | `steps`, `activeCalories`, `totalCalories` | Google Health, Oura |

- **Normalization of preferences** (`normalizeHealthMergePreferences`): unknown sources,
  duplicates and unknown metrics are dropped; a missing or empty metric entry takes the
  default; a known source the user's list omits is appended after the listed ones (it stays a
  last-resort fallback so stored data is never silently ignored).
- **Disagreement** is flagged when the chosen value and some alternative differ by at least
  the threshold (constants exported from `src/domain/health.ts`): sleep duration
  `SLEEP_DISAGREEMENT_MINUTES` = 30 minutes; steps `STEPS_DISAGREEMENT_RATIO` = 20 %;
  active and total calories `CALORIES_DISAGREEMENT_RATIO` = 15 %. Relative difference is
  `|a − b| / max(a, b)`. Other metrics have no threshold and are never flagged.
- `mergeHealthRange` is inclusive, ascending, and omits dates that have no record.

## Repository contract

`listHealthDailyRecords({ from, to, source? })` (inclusive, ordered by date then source),
`upsertHealthDailyRecords(records)`, `deleteHealthDailyRecords(source)`,
`getHealthConnection(source)`, `listHealthConnections()` (both sources, `oura` first),
`saveHealthConnection(connection)`, `getHealthMergePreferences()`,
`saveHealthMergePreferences(preferences)`.

Upsert is idempotent and keyed by `(source, date)`: the incoming row **replaces the whole
row** (a metric the provider stopped reporting is cleared) unless the stored row has a
**newer** `fetchedAt`, in which case it is kept. A batch is validated before anything is
written; the SQLite repository snapshots the validated batch before queueing it (a caller
reusing its array cannot drop it), and its range reads go through the same serialized writer
queue as the writes, so a read never observes a batch that later rolls back.
`deleteHealthDailyRecords` removes one source's records and leaves its connection
row and the other source untouched (it is the data half of a disconnect; the caller also
updates the connection).

## Privacy

- **No raw provider payloads** are stored, only the derived numbers above.
- **No tokens or secrets** are in these tables or in the settings JSON. Credentials belong in
  the OS credential vault (the pattern used by [calendar-sync.md](calendar-sync.md)).
- Health data is sensitive personal data. TrackDidia never uploads it to a TrackDidia service
  and it is **excluded from sync bundles**; it is only requested from the providers by the
  device that stores it. It **is included in full database backups** (below): a backup is a
  complete copy of the database, so if the backup destination is a cloud-managed folder (for
  example Google Drive for Desktop), the health tables are written there, and that folder's
  provider then holds them. Pick the backup folder with that in mind.

## Multi-device sync and backups

- **Device-local, not synced.** Both tables are registered `device-local` in the sync registry
  (`src/lib/sync/registry.ts`) and `healthMergePreferences` is a `device`-scope setting, so
  none of it enters a change set or bundle. Each laptop fetches from the providers itself. See
  [multi-device-sync.md](multi-device-sync.md).
- **Backups.** Manual and automatic backups use `VACUUM INTO`, which copies the whole database,
  so both tables and the preferences are included without any backup change. A restored
  database keeps the records but connection rows say a source is connected while the
  credential vault may not hold its token on another machine; the later sync slices treat a
  missing credential as `needsReconnect`.
- Browser preview (`MemoryRepository`) implements the same semantics but is non-persistent.
