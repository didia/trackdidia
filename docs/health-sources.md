# Health sources (Oura, Google Health, RENPHO)

Back to [Documentation Index](index.md). Chronology: [logs/health-sources.md](logs/health-sources.md).

TrackDidia can hold daily health metrics from three providers, **Oura Ring**, **Google
Health** (the successor of the Fitbit Web API) and **RENPHO** (body weight from a smart scale), and
merge them per metric by a configurable source precedence. This page documents what is **shipped**: the storage layer, the pure merge
engine, the provider clients ([Oura](#oura-client), [Google Health](#google-health-client),
[RENPHO](#renpho-client)), the [sync orchestrator](#sync) with its app lifecycle hook, the
[Settings UI](#settings), the [weight page](#weight-page) and the
[daily-entry integration](#daily-entry-integration).

The merged value is a **suggestion only**. An explicit value the user entered in a daily
entry always wins, exactly like the suggested GTD/Pomodoro metrics in
[daily-routines.md](daily-routines.md). Daily-entry formulas are unchanged.

## Source files

| Concern | File |
|---|---|
| Types, merge engine, preferences, record normalization (pure, no I/O) | `src/domain/health.ts` |
| Suggested daily metrics from a merged day (pure) | `src/domain/health-suggestions.ts` |
| Weight by day, smoothed trend, weekly rate (pure) | `src/domain/weight-trend.ts` |
| Loading merged days for daily reads, and the trend for annual goals | `src/lib/storage/health-days.ts` |
| Weight milestones and rewards (pure) | `src/domain/weight-milestones.ts` |
| Unlocking rewards after startup and each sync | `src/app/use-weight-rewards.ts` |
| Milestone card, rewards on Today | `src/components/WeightMilestonesCard.tsx`, `src/components/WeightRewardsCard.tsx` |
| Weight page and chart | `src/pages/WeightPage.tsx`, `src/components/WeightChart.tsx` |
| SQLite store / in-memory store | `src/lib/storage/health-sqlite-store.ts`, `src/lib/storage/health-memory-store.ts` |
| Repository methods | `AppRepository` in `src/lib/storage/repository.ts`, both `TauriSqliteRepository` and `MemoryRepository` |
| Sync orchestrator (windows, single-flight, connect/disconnect, provider seam) | `src/lib/health-sync/` |
| App lifecycle hook and context fields | `src/app/use-health-sync.ts`, `src/app/app-context.tsx` |
| Settings UI and its pure rules | `src/components/settings/HealthSourcesSection.tsx`, `src/components/settings/health/`, `src/domain/health-precedence.ts`, `src/lib/health-sync/ui-state.ts`, `client-ids.ts` |
| Schema | migrations 50 `create_health_sources` and 57 `add_renpho_weight` in `src/lib/storage/migrations/index.ts` |

## Data model

### `HealthDailyRecord` (table `health_daily_records`)

One normalized row per `(source, date)`; `source` is `oura`, `google_health` or `renpho` (also
a `CHECK` constraint) and `date` is the local calendar day `YYYY-MM-DD` (the day the sleep
ends on, the day the activity happened on). Every metric is nullable:

| Field | Meaning |
|---|---|
| `sleepMinutes` | Total time asleep, minutes |
| `sleepStart` / `sleepEnd` | ISO timestamps (explicit `Z`/offset) of the main sleep; kept only when both are valid and `sleepEnd` is after `sleepStart`, otherwise both are `null` |
| `sleepStages` | `{ deepMin, remMin, lightMin, awakeMin }` or `null` (all-or-nothing; stored as four columns) |
| `sleepEfficiency` | Provider-reported efficiency; display only, not a merge metric |
| `sleepScore`, `readinessScore` | Provider scores |
| `hrvMs`, `restingHeartRate` | Nightly HRV and resting heart rate |
| `steps`, `activeCalories`, `totalCalories` | Daily activity |
| `weightKg` | Body weight in kilograms, one value per day: the day's [lowest weigh-in](#one-weight-per-day). Zero is "no weight", not a value |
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
  | `weight` | RENPHO (the only source that can give it) |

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
`getHealthConnection(source)`, `listHealthConnections()` (every source, `oura` first),
`saveHealthConnection(connection)`, `getHealthMergePreferences()`,
`saveHealthMergePreferences(preferences)`.

Upsert is idempotent and keyed by `(source, date)`: the incoming row **replaces the whole
row** (a metric the provider stopped reporting is cleared; partial fetches are handled by the
[sync](#error-semantics) before the upsert) unless the stored row has a **newer** `fetchedAt`, in
which case it is kept. A batch is all-or-nothing: it is validated (a missing entry, such as a
hole in a sparse array, rejects it) before anything is written; the SQLite repository snapshots the validated batch before queueing it (a caller
reusing its array cannot drop it), and its range reads go through the same serialized writer
queue as the writes, so a read never observes a batch that later rolls back (it may wait up to
5 minutes behind a slow write before reporting a stuck queue). The one exception
is [daily-entry decoration](#daily-entry-integration), which reads like the other decoration
sources, outside the queue.
`deleteHealthDailyRecords` removes one source's records and leaves its connection
row and the other sources untouched (it is the data half of a disconnect; the caller also
updates the connection).

## Privacy

- **No raw provider payloads** are stored, only the derived numbers above.
- **No tokens or secrets** are in these tables or in the settings JSON. Credentials belong in
  the OS credential vault (the pattern used by [calendar-sync.md](calendar-sync.md)).
- Health data is sensitive personal data. TrackDidia never uploads it to a TrackDidia service
  and it is **excluded from sync bundles**; it is only requested from the providers by the
  device that stores it. The exception to "stays local" is the optional AI coach: a suggested
  value counts as that day's metric value (see
  [daily-entry integration](#daily-entry-integration)), so when AI is enabled, steps, calories
  and the sleep score can be part of the metrics sent to the configured AI provider, under the
  same `aiPayloadScope` rules as typed ones
  ([ai-settings-and-privacy.md](ai-settings-and-privacy.md)). The weight is no daily metric, so it
  leaves only as the value of an [annual goal](#annual-goal) bound to it. Health data **is included in full database
  backups** (below): a backup is a
  complete copy of the database, so if the backup destination is a cloud-managed folder (for
  example Google Drive for Desktop), the health tables are written there, and that folder's
  provider then holds them. Pick the backup folder with that in mind.

## Multi-device sync and backups

- **Device-local, not synced.** Both tables are registered `device-local` in the sync registry
  (`src/lib/sync/registry.ts`) and the settings `healthMergePreferences`
  and `weightMilestones` are `device`-scope, so none of it enters a change set or bundle. Each laptop fetches from the providers itself. See
  [multi-device-sync.md](multi-device-sync.md).
- **Backups.** Manual and automatic backups use `VACUUM INTO`, which copies the whole database,
  so both tables and the preferences are included without any backup change. A restored
  database keeps the records but connection rows say a source is connected while the
  credential vault may not hold its token on another machine; a source whose credential is missing
  fails its fetch with a reconnect-class result, which the [sync](#sync) turns into `needsReconnect`.
- Browser preview (`MemoryRepository`) implements the same semantics but is non-persistent.

## Oura client

The Oura Ring API v2 client lives in `src/lib/oura/` (the sync orchestrator in
`src/lib/health-sync/` drives it, and it is connected from [Settings](#settings)). It is verified against Oura's published OpenAPI
document (`https://cloud.ouraring.com/v2/docs`) and authentication page.

| Concern | File |
|---|---|
| Public API (`connectOura`, `disconnectOura`, `fetchOuraDailyRecords`, `describeOuraError`) | `src/lib/oura/index.ts`, `service.ts` |
| OAuth URL / token / refresh / revoke primitives | `src/lib/oura/oauth.ts` |
| Single-use refresh-token rotation, serialized | `src/lib/oura/token-manager.ts` |
| Collection reads: 401 retry, 429 backoff, `next_token` paging | `src/lib/oura/api-client.ts` |
| Pure mappers to `HealthDailyRecord` | `src/lib/oura/mappers.ts` |
| Credential store interface and vault implementation | `src/lib/oura/credential-store.ts` |
| Typed errors and French UI messages | `src/lib/oura/errors.ts` |

### OAuth and scopes

Authorization-code flow with PKCE (S256), driven by `runLoopbackAuthorization` with owner
`oura`, fixed port `47822` and host `localhost`, so the redirect URI is exactly
`http://localhost:47822/oauth/callback` (`OAUTH_LOCALHOST_REDIRECT_URI`). Authorize URL
`https://cloud.ouraring.com/oauth/authorize`; token URL `https://api.ouraring.com/oauth/token`
(form POST, `client_id` and the confidential `client_secret` in the body, for both the code
exchange and refresh).

Requested scopes: `email personal daily`. `daily` covers `daily_sleep`, `sleep`,
`daily_readiness` and `daily_activity`; `email` and `personal` only serve the account label
(`personal_info`, masked e-mail), and a failure to read it never fails a connection or a sync.
`heartrate` is not requested: HRV and lowest heart rate come from the sleep period.

### Endpoints used

All under `https://api.ouraring.com/v2/usercollection/`, with `start_date` / `end_date`
(`YYYY-MM-DD`) and `next_token` pagination (page cap 50):

| Endpoint | Fields read |
|---|---|
| `daily_sleep` | `day`, `score` |
| `sleep` | only `type = long_sleep` periods: `day`, `total_sleep_duration`, `bedtime_start`, `bedtime_end`, `deep_sleep_duration`, `rem_sleep_duration`, `light_sleep_duration`, `awake_time`, `efficiency`, `average_hrv`, `lowest_heart_rate` |
| `daily_readiness` | `day`, `score` |
| `daily_activity` | `day`, `steps`, `active_calories`, `total_calories` |
| `personal_info` | `email` (account label only) |

Mapping rules: Oura's `day` is already the local calendar date (wake-up day for sleep) and is
kept as the record `date`; seconds become whole minutes; timestamps are normalized to UTC ISO;
missing values are `null`; stages are all-or-nothing; naps (`sleep`, `late_nap`), `rest` and
`deleted` periods are ignored. When several `long_sleep` periods share a day, the longest wins
(ties: later bedtime, then larger id). `end_date` is requested one day past the range (the
sleep endpoint treats it as exclusive in practice) and the result is filtered on `day`. One
record per day, only for days with at least one metric; `fetchedAt` comes from the injected
clock and `sourceUpdatedAt` is `null` (Oura gives no modification stamp).

### Token rotation

Oura refresh tokens are **single-use**: every refresh returns a new one and invalidates the
old. `token-manager.ts` therefore (1) serializes all refreshes through one module-level
`SerialQueue`, re-reading the vault inside the queue so a waiting caller reuses the token the
first one stored; (2) persists the rotated access + refresh pair in one vault entry **before**
the new access token is handed out; if it cannot be stored (two attempts) the stored tokens
are dropped and `token_persist_failed` is raised, because the old refresh token is already
burned; (3) on `invalid_grant` clears the stored tokens and raises `needs_reconnect` instead
of retrying; no other refresh failure drops the stored tokens (another 4xx is `api_error` and the
next sync tries again). The vault writes of refresh, connect and disconnect all go through that
queue, and connect and disconnect each start a new connection epoch: a fetch that overlaps either
one sends no further request and is discarded (`connection_changed`), and a disconnect that
arrives while a connect is still waiting wins. A 401 on a read triggers exactly one refresh and one retry; a second 401 is
`needs_reconnect`. `fetchOuraDailyRecords` turns every reconnect-class failure (no tokens,
`needs_reconnect`, `token_persist_failed`, `invalid_client`) into
`{ records: [], needsReconnect: true }`; other failures throw a typed `OuraError`.

A 429 waits `Retry-After` (up to 30 s, at most 2 retries) and otherwise raises `rate_limited`
with the value, so a long limit never freezes a sync. `Retry-After` reaches TypeScript through
the optional `retryAfterSeconds` field that `provider_http_request` now returns; the host
allowlist gained `api.ouraring.com` (HTTPS only). Every request carries a `User-Agent`
(`TrackDidia/1.0`), which Oura requires.

### What is stored where

| Data | Location |
|---|---|
| Client id + secret (entered in [Settings](#settings)) | OS vault kind `oura_client` (`health-oura-client`), JSON |
| Access token, refresh token, expiry, scope | OS vault kind `oura_tokens` (`health-oura-tokens`), one JSON entry |
| Account label, connected state, errors | `health_connections` (no secret) |
| Daily numbers | `health_daily_records` |

`OuraCredentialStore` is the injection seam for the orchestrator and Settings;
`createVaultOuraCredentialStore()` is the default and `createMemoryOuraCredentialStore()` is
for tests and the non-persistent browser preview. Secrets and tokens never appear in
`OuraError` messages (an error's message is its code), logs, fixtures or SQLite.
`disconnectOura` wipes `oura_tokens` (after any in-flight refresh), then revokes the latest access
token best-effort (`GET /oauth/revoke?access_token=`). It keeps `oura_client` unless `forgetClientCredentials` is set; deleting
local records stays the caller's job (`deleteHealthDailyRecords`).

## Google Health client

Shipped in `src/lib/google-health/` (the sync orchestrator in `src/lib/health-sync/` drives it,
and it is connected from [Settings](#settings)). It talks to the **Google Health API**
(`https://health.googleapis.com/v4`, the Fitbit Web API successor). The retired Fitbit Web API is
not implemented. All provider HTTP goes through the Rust `provider_http_request` command
(`src/lib/provider-http.ts`); every function accepts injectable dependencies (HTTP client,
credential store, clock, backoff sleeper, authorizer) so it is tested without Tauri.

### Setup the user must do

1. In Google Cloud, enable the Google Health API and create an OAuth client of type **Web
   application** whose only authorized redirect URI is `http://localhost:47822/oauth/callback`.
   Its client id and **client secret** are entered in [Settings](#settings) and saved with
   `saveGoogleHealthClientCredentials`.
2. Before consent, link a Google Health profile in the **Google Health mobile app** with the same
   Google Account (or migrate the Fitbit account). Google OAuth cannot check this.
3. The consent screen should be `In production` so refresh tokens persist (a `Testing` consent
   screen expires refresh tokens after 7 days).

### OAuth

`connectGoogleHealth` runs `runLoopbackAuthorization({ owner: "google_health", fixedPort:
OAUTH_FIXED_PORT, redirectHost: "localhost", usePkce: true })` (see
`src/lib/oauth/loopback-authorization.ts`) against
`https://accounts.google.com/o/oauth2/v2/auth` with `access_type=offline`, `prompt=consent`,
`state` and a PKCE challenge, then exchanges the code at `https://oauth2.googleapis.com/token`
**with the client secret** (the shared installed-app helpers carry no secret, so
`src/lib/google-health/oauth.ts` has its own small token calls). Refresh uses the same endpoint;
disconnect revokes at `https://oauth2.googleapis.com/revoke`.

Read-only scopes requested:

| Scope | Data |
|---|---|
| `https://www.googleapis.com/auth/googlehealth.sleep.readonly` | sleep |
| `https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly` | steps, total calories, active calories |
| `https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly` | resting heart rate, HRV |

After the exchange, connect calls `users.getIdentity` (`GET /users/me/identity`) and only then
stores the refresh token. The account label is `Google Health (…<last 4 of healthUserId>)`
(the API returns no e-mail).

### Endpoints and data types

| `HealthDailyRecord` field | Data type | Call |
|---|---|---|
| `sleepMinutes`, `sleepStart`, `sleepEnd`, `sleepStages`, `sleepEfficiency`, `sourceUpdatedAt` | `sleep` | `GET /users/me/dataTypes/sleep/dataPoints:reconcile`, `filter=sleep.interval.civil_end_time >= "<from>" AND … < "<to+1>"`, `pageSize=25` (the cap), following `nextPageToken` |
| `steps` | `steps` | `POST …/dataPoints:dailyRollUp` (`steps.countSum`), ranges in chunks of 90 days |
| `totalCalories` | `total-calories` | `POST …/dataPoints:dailyRollUp` (`totalCalories.kcalSum`), chunks of 14 days (the documented cap) |
| `activeCalories` | `active-energy-burned` | `POST …/dataPoints:dailyRollUp` (`activeEnergyBurned.kcalSum`), chunks of 90 days |
| `restingHeartRate` | `daily-resting-heart-rate` | `GET …/dataPoints`, `filter=daily_resting_heart_rate.date >= … AND … < …` |
| `hrvMs` | `daily-heart-rate-variability` | `GET …/dataPoints`, `filter=daily_heart_rate_variability.date …` (`averageHeartRateVariabilityMilliseconds`, RMSSD) |

`sleepScore` and `readinessScore` stay `null` (Google Health has no such score). Raw `heart-rate`
samples are not fetched because `HealthDailyRecord` has nowhere to put them. The data source family
is the API default (`all-sources`, reconciled). Both calorie rollups read the `kcalSum` field, as published in the API schemas for
[`TotalCaloriesRollupValue`](https://developers.google.com/health/reference/rest/v4/TotalCaloriesRollupValue)
and
[`ActiveEnergyBurnedRollupValue`](https://developers.google.com/health/reference/rest/v4/ActiveEnergyBurnedRollupValue);
steps use `countSum`. A response without the field maps to `null`, not to a wrong number.

Reads are paged with `nextPageToken`. Sleep and the two daily types are fetched in chunks of at
most 366 civil days (sleep returns 25 points per page), so a long backfill stays far below the
200-page safety bound. Reaching that bound with a next page pending, or receiving a repeated page
token, fails the fetch with `invalid_response`: a truncated history is never reported as complete.

All requests and token calls must target a host in the native allowlist
(`ALLOWED_HOSTS` in `src-tauri/src/provider_http.rs`): `health.googleapis.com`,
`oauth2.googleapis.com` (token and revoke) and `accounts.google.com`. The injected HTTP mocks of
the unit tests bypass that gate, so `src/lib/google-health/allowlist.test.ts` checks every
endpoint constant and every host the client really requests against the Rust list.

### Day attribution

All dates are local calendar `YYYY-MM-DD`; no date comes from slicing a UTC ISO string.

- **Sleep** belongs to the day the session **ends** on: `interval.civilEndTime.date` when present,
  otherwise the end instant shifted by its recorded `endUtcOffset`, otherwise (last resort) the
  `timeZone` option (IANA, default the device zone). A session ending at 23:30 local on the 20th is
  the 20th even though it is the 21st in UTC. Naps (`metadata.mainSleep: false` or `metadata.nap: true`) are ignored.
  Google designates `mainSleep` (preferring a session with stages), so a session flagged
  `mainSleep: true` beats any unflagged one, even a longer one; within the same priority the one
  with the most sleep wins, then the later end, then the earlier start (deterministic).
- **Rollups** use closed-open **civil** ranges (`[from 00:00, to+1 00:00)`) with `windowSizeDays:
  1`, so Google applies the user's own offsets and DST days; the response's `civilStartTime.date` is
  the record date. A window with no value (device not worn) yields `null`, never a fake zero.
- **Daily types** carry their own civil `date`.
- Stages come from `summary.stagesSummary` (else the sum of the stage intervals); `CLASSIC` logs
  have no stage breakdown (`null`). Efficiency is `round(minutesAsleep / minutesInSleepPeriod ×
  100)`. All data types of a day are merged into one record with `source: "google_health"`;
  `fetchedAt` comes from an injected clock. A day with no metric produces no record.

### Public API (`src/lib/google-health/index.ts`)

`connectGoogleHealth(options?)`, `disconnectGoogleHealth(options?, { forgetClient? })`,
`fetchGoogleHealthDailyRecords({ from, to, now?, timeZone? }, options?)` →
`{ records, needsReconnect?, warnings? }`, `describeGoogleHealthError(error)` (French, UI-safe),
`saveGoogleHealthClientCredentials(client, options?)`, `readGoogleHealthCredentialStatus(options?)`
(client id, never the secret) and the typed `GoogleHealthError`.

### Connection epoch and failed reconnects

The session (`src/lib/google-health/session.ts`) keeps a per-store connection epoch that every
connect and disconnect bumps. A refresh remembers the epoch it started under; if it changed
while Google was answering (another account connected, or the user disconnected) the result is
discarded: no access-token cache write, no vault write (so a rotated refresh token of the old
account cannot overwrite the new one or resurrect a disconnected connection) and the caller gets
`connection_changed`. `fetchGoogleHealthDailyRecords` compares the epoch before and after it runs
and discards its records the same way. Connect records the epoch when it starts and stores nothing
if it has changed by the time it commits (a disconnect arrived while the browser, token exchange
or identity call was pending). The vault steps of refresh, connect and disconnect run
one at a time through a per-store lock.

When a connect fails after the code exchange (identity lookup fails, `ACCOUNT_NOT_LINKED`, zero
scopes), the new grant is revoked at Google **only if no connection is stored yet**. With an
existing connection, Google shares the grant between old and new tokens for the same account and
client, so revoking the new refresh token could kill the working one; the new tokens are just
dropped and the stored credentials stay intact. (If a different account was authorized and then
failed, its grant lingers at Google until the user removes it in their Google Account.)

### Error and warning states

| Situation | Surfaces as |
|---|---|
| User unticks some scopes | Connect succeeds with the granted subset and returns a typed `partial_scopes` warning (with `missingScopes`); later fetches skip the missing data groups and put a French warning in `warnings` |
| User ticks none | `GoogleHealthError("no_scopes_granted")`; nothing stored. A first connection also revokes the new grant; a *re*connect never revokes (see above) |
| No Google Health profile | 400 `ACCOUNT_NOT_LINKED` on `getIdentity` (or any data call) → `GoogleHealthError("account_not_linked")` with a message telling the user to sign in to the Google Health mobile app first; at connect nothing is stored (and, for a first connection, the grant is revoked) |
| Refresh token revoked/expired (`invalid_grant`), no stored token, or a second 401 after a refresh | `fetchGoogleHealthDailyRecords` resolves with `needsReconnect: true` (records fetched so far are returned); never retried in a loop |
| 401 | one serialized refresh (concurrent callers share it), one retry |
| Scopes removed since the last sync | The access token is obtained first and the scopes are re-read from the vault before each data group, so a refresh that reports fewer scopes (also mid-fetch after a 401) skips the removed groups with a `partial_scopes` warning instead of requesting them; no usable scope left → `needsReconnect: true` |
| 429 / 500 / 502 / 503 / 504 | at most 3 retries. The server's `Retry-After` (`retryAfterSeconds` from the native wrapper) is the wait when present, otherwise backoff 1 s, 2 s, 4 s. A requested wait above 30 s, or more than 60 s of total waiting, is not awaited: the call fails at once with `rate_limited` / `server_error` (carrying `retryAfterSeconds`) |
| Connection replaced or disconnected mid-refresh/mid-fetch | `GoogleHealthError("connection_changed")`; the stale result is discarded (see above) |
| Pagination does not terminate | `GoogleHealthError("invalid_response")` (repeated token or 200-page bound) |
| Hanging request | 30 s timeout → `timeout`; transport failure → `network` |
| 403 on one data group | that group is skipped with a warning; other groups still sync |
| Consent denied/closed, port busy, another OAuth running, timeout | `access_denied`, `port_in_use`, `oauth_busy`, `authorization_timeout` |

Errors carry only a code, an HTTP status and a short provider error identifier. Response bodies,
tokens and the client secret are never put in an error, log or `lastError`.

### What is stored where

| Item | Location |
|---|---|
| Client id + client secret (JSON) | OS vault kind `google_health_client` (native key `health-google-client`) |
| Refresh token, granted scopes (JSON) | OS vault kind `google_health_credentials` (native key `health-google-credentials`) |
| Access token | In-memory only, per credential store, never persisted |
| Normalized daily numbers | `health_daily_records` (written by the [sync orchestrator](#sync)) |

The vault entries are device-local like the rest of the health data and are never synced or put in
SQLite, settings, backups or logs. Disconnect revokes the grant at Google (best effort), deletes the
refresh token and the cached access token, and keeps the client id/secret unless `forgetClient` is
set; deleting stored records remains `deleteHealthDailyRecords("google_health")`.

## RENPHO client

`src/lib/renpho/` reads the body weight of a RENPHO smart scale from RENPHO's cloud. **There is no
official API**: the protocol comes from public reverse-engineering notes
([danvaneijck/renpho-api](https://github.com/danvaneijck/renpho-api)), none of whose code is used.
It can stop working without notice; the other sources are not affected.

| Concern | File |
|---|---|
| Public API (`connectRenpho`, `disconnectRenpho`, `fetchRenphoDailyRecords`, `describeRenphoError`) | `index.ts`, `service.ts` |
| Endpoints and protocol constants | `constants.ts` |
| One request: wrapping, headers, error classification | `api.ts` |
| AES-128-ECB payloads over WebCrypto | `crypto.ts` |
| JSON with 19-digit ids kept as text | `json.ts` |
| Rows to one weight per day | `mappers.ts` |
| Vault entries | `credential-store.ts` |

Every call is a `POST` to `https://cloud.renpho.com` whose body and answer are encrypted with a fixed
key that is the same in every copy of the RENPHO app and published in the notes above. It protects
nothing; HTTPS does. The native transport allows that host over HTTPS only and never follows a
redirect for it, since the session token travels in headers of its own.

### One session per account

RENPHO keeps **one session per account**: logging in anywhere ends the previous one. So:

- Connecting TrackDidia with the account used on the phone **signs the phone app out**, and signing
  in again on the phone ends TrackDidia's session.
- Only the user's click on Connect or Reconnect ever logs in. A sync reuses the stored session (about
  90 days) and, when it has ended, sets `needsReconnect` and stops. It never logs in by itself.
- **Recommended: a secondary account.** The user creates a second RENPHO account, makes it a friend of
  the main one in the RENPHO app, and gives TrackDidia the secondary account plus the e-mail or name of
  the main one. The phone stays signed in. RENPHO gives a friend one weight per day, the day's last
  weigh-in, instead of all of them.

An account created with Google or Apple has no password and cannot be used directly.

### Connecting again

The stored days are about one person: the **subject** a session reads, which is the friend in
secondary-account mode and the signed-in account otherwise. They are told apart by RENPHO's user id,
kept in the vault session, never by the masked label, which two accounts can share.

| Reconnect | Stored days |
|---|---|
| Same subject (also the same person read directly, then as a friend) | Kept, then replaced by the first import |
| Another account, or another friend to read | Deleted before the new session is stored |
| No stored session to compare with | Deleted |

So the weight page and goals never show the previous subject under the new one, also when the new
first import is empty or fails; the next sync then takes the whole history. `connectRenpho` only logs
in: it returns a `commit` that the [sync orchestrator](#connection-management-for-settings) runs in turn
with the syncs, so a sync in flight finishes before the session changes and its days go with the rest.
If the days cannot be deleted the previous session stays; if the session cannot be stored after they
were, it still stays and its whole history is imported again.

### Only the user's own weight

Everyone who uses the scale is in the same tables. Requests name the signed-in user's id, and each
returned row is checked again: a row of anyone else is dropped before it is mapped, a row that names
nobody fails the whole fetch, and weigh-ins of a baby held on the scale are ignored. In secondary-account
mode the friend must match the typed e-mail or name exactly and alone; it is never guessed. Only the
weight is read; body composition is not.

### One weight per day

The day is the calendar day where the weigh-in happened (the time zone RENPHO stores with it, else the
computer's). Of several weigh-ins in a day **the lowest counts**, as in
[Happy Scale](https://happyscale.com/support).

RENPHO is reported to send kilograms whatever unit its app displays, but does not document it. Since a
BMI is always metric, `sqrt(weight / BMI)` is the person's height; when its median over a fetch exceeds
2.3 m the weights were in pounds and are converted. Without any BMI, kilograms are assumed.

### Paging and errors

Own rows are in the tables the account's table list names for it, in two stores (body composition and
plain scale). That list is known to count 0 rows for a table that has some, so a 0 rules nothing out:
every store that lists a table is read, and both stores when none of them counts a row (or when no
table is listed, for the table of the user id). A store that does not list a table another one counts
rows in is not asked for it.

Own rows come 50 a page, with no date filter and no documented order, and one page in order says
nothing about the next: **every page is read on every sync**, up to the short or repeated page that ends
the table. Only the days of the [window](#what-a-run-does) are written. A friend's points come about
four weeks at a time and are paged by end date, back to the first wanted day or to an empty answer. An
answer with rows but no readable weight older than those already read (an end date ignored, say) does
not end the history: it fails the fetch (`history_stalled`). Any failure, or 400 pages of one store or
of a friend's points without an end, fails the fetch: a partial history is never stored as complete.

An ended session (401 or 403) gives `{ records: [], needsReconnect: true }`; everything else throws a
`RenphoError`, whose message is its machine code only. Connect and disconnect bump a connection epoch, so
a slow login or fetch of a previous connection is discarded (`connection_changed`).

### What is stored where

| Data | Where |
|---|---|
| E-mail, password, account to read (JSON) | OS vault kind `renpho_client` (native key `health-renpho-client`) |
| Session token, user id, friend id, expiry (JSON) | OS vault kind `renpho_session` (native key `health-renpho-session`) |
| Daily weight | `health_daily_records.weight_kg` |

The password is kept so that reconnecting is one click. Disconnecting forgets the session (RENPHO
documents no way to revoke it) and, if asked, the account.

## Sync

`src/lib/health-sync/` is the orchestrator between the provider clients and the repository; it has
no React. The provider clients sit behind the injectable `HealthProvider` interface
(`providers.ts`: `createHealthProviders()` wires the real clients, tests
pass fakes), so nothing in it needs the network, tokens or Tauri to be tested.

### What a run does

`syncHealthSources({ repository, providers?, now?, force?, sources?, minIntervalMs? })` runs, in
order `oura`, `google_health`, `renpho`, every source that is `enabled && connected &&
!needsReconnect`; others are reported as `skipped` with a `skipReason` (`disabled`,
`not_connected`, `needs_reconnect`, `throttled`). It resolves a typed `HealthSyncSummary`
(`results` per source with `status`, window, `recordCount`, `changed`, `warnings`, `error`, plus
`changed` overall) and never rejects.

| Rule | Behavior |
|---|---|
| Window | Local calendar dates only (`src/lib/date.ts`, no UTC arithmetic), ending today. First sync, or after a failed attempt (`lastSyncStatus !== "ok"`): the last `HEALTH_BACKFILL_DAYS` = 30 days. Otherwise the last `HEALTH_REFETCH_DAYS` = 7 days (providers revise recent sleep and activity); if the previous successful sync was on an earlier day, the window starts 6 days before that day instead, so a laptop that slept for two weeks leaves no gap, capped at the 30-day backfill. |
| Window, RENPHO | The whole history (`HEALTH_FULL_HISTORY_FROM`) until a first import is stored, then from 6 days before the newest stored day. After a failed later sync the window stays; a new connection takes the whole history again (see [connecting again](#connecting-again)). Own rows are paged in full whatever the window ([paging](#paging-and-errors)). |
| Deleted at the source | RENPHO fetches are complete, so a stored day of the window that is no longer returned is emptied. A fetch that returns nothing at all empties nothing. |
| `fetchedAt` | One stamp per source run (the run's `now`), written on every record; the record `source` is forced to the source being synced. |
| Automatic throttle | An automatic run (no `force`) skips a source whose `lastSyncAt` (the last attempt, successful or not) is younger than `HEALTH_MIN_AUTO_SYNC_INTERVAL_MS` = 30 minutes. The first automatic run of a new local day always goes through, as does a `lastSyncAt` in the future (clock set back). |
| `force` (manual) | Bypasses the throttle. It never bypasses `needsReconnect`: a source that needs the user stays skipped until reconnected. |
| Isolation | Sources run one after the other and a failure of one never blocks the other. |
| `changed` | A source is `changed` only when a stored day is new or differs (ignoring `fetchedAt`); an unchanged re-fetch does not signal the UI. |

### Single-flight and ordering

All writers for one repository (a sync, `connectHealthSource`'s `commit` and row write,
`disconnectHealthSource`, `setHealthSourceEnabled`) go through one serial queue. A second
`syncHealthSources` call while an equivalent run is queued or running **joins it** (it receives
the same promise); a forced call behind an automatic run waits for it and then runs forced, so a
manual request is never lost. Consequences: two syncs never overlap, and a disconnect that arrives
during a sync waits for it, so the run's upsert can never resurrect records after
`deleteHealthDailyRecords`.

### Error semantics

| Outcome | Stored in the connection row |
|---|---|
| Success | `lastSyncStatus: "ok"`, `lastSyncAt`, `lastError: null`, `needsReconnect: false` |
| Provider throws | `lastSyncStatus: "error"`, `lastSyncAt`, `lastError` = the provider's French UI-safe message (`describeOuraError` / `describeGoogleHealthError` / `describeRenphoError`), `needsReconnect: false`. The next run retries the full backfill. |
| Provider reports `needsReconnect` | Nothing is written, even if Google returned partial records (an upsert replaces whole days; reconnecting backfills 30 days). `lastSyncStatus: "error"`, `needsReconnect: true`, `lastError` = `HEALTH_NEEDS_RECONNECT_MESSAGE`. |
| Provider did not read some data groups (Google scope not granted or group refused) | The fetch lists those fields in `unfetchedFields`; for each returned day the stored values of exactly those fields are kept (`preserveHealthFields`), and fields that were read are replaced, `null` included. A day the fetch did not return is left as it is. |
| Local storage fails | `lastError` = `HEALTH_STORAGE_ERROR_MESSAGE`; the row bookkeeping is attempted, and a failure of even that is logged by source name only. |

Provider warnings (Google partial scopes, a refused data group) are returned in the summary's
per-source `warnings`; they are not persisted. No token, secret or response body ever reaches
`lastError`, the summary or a log. A failed connect or fetch is logged in the debug panel
(`health.connect`, `health.sync`) with the source and the provider's machine code.

### Connection management (for Settings)

- For RENPHO the client id and secret are the e-mail and password (sent untrimmed), `readAccount` is the
  friend to read or `null`, and there is no consent flow: connecting logs in. Its grant is not stored
  by the login: `connect` returns a `commit`, which the orchestrator runs inside the queue, before the
  row is written, with the call that deletes this source's days ([connecting again](#connecting-again)).
- `connectHealthSource(source, { clientId?, clientSecret?, readAccount? }, options)`: saves the client
  id/secret in the provider's vault store when given (both or neither; omit to reuse the saved
  ones), runs the consent flow **outside** the queue (it can take minutes), then writes the row
  (`enabled`, `connected`, `accountLabel`, `connectedAt`, `needsReconnect: false`, `lastError:
  null`, sync stamps reset) and, unless `syncAfterConnect: false`, runs a forced backfill of that
  source. It resolves `{ ok: true, connection, warnings, sync }` or `{ ok: false, code, message }`
  and never throws; `warnings` carries provider details such as Google's `partial_scopes`, `code`
  carries `account_not_linked`, `access_denied`, `not_configured`, and so on. If the row cannot be
  written after the grant was stored, the grant is revoked again. A disconnect requested while the
  connect was still pending wins: no row is written and the result is `connection_changed`. A
  provided but empty client id and secret are rejected like half a pair.
- `disconnectHealthSource(source, { forgetClient? })`: provider disconnect (revoke and token wipe),
  then `deleteHealthDailyRecords(source)` and a reset connection row. If the provider cannot
  disconnect, nothing local changes and `{ ok: false, message }` is returned, so there are never
  orphan records without a connection. The client id/secret stay in the vault unless
  `forgetClient`.
- `setHealthSourceEnabled(source, enabled)`: flips `enabled` on the freshest row.

### App lifecycle

`useHealthSync` (`src/app/use-health-sync.ts`, mounted by `AppProvider` next to the calendar sync
hook) starts automatic runs and never takes part in bootstrap:

| Trigger | Detail |
|---|---|
| Startup | One run `HEALTH_SYNC_STARTUP_DELAY_MS` = 5 s after startup has settled (`allowStart`: bootstrap finished without falling back). |
| Local-day boundary | A timer at the next local midnight (+1 s), and a change of the reconciled `calendarDay`; the first run of a new day bypasses the throttle. |
| Focus / visibility | Window `focus` and `visibilitychange` to visible; throttled to one run per source per 30 minutes. |
| Prepared evening | Opening the Evening page while **Préparer mes soirées** is on runs a sync with the same 30-minute throttle; the page does not wait for it and re-reads through `healthRevision`. |
| Evening run | A `start_run` of kind `evening` through the [LLM bridge](llm-bridge.md), from a client that may open a run, syncs first (same throttle) and waits at most 10 seconds (`EVENING_SYNC_LIMIT_MS`, `src/lib/health-sync/before-evening.ts`); other requests are not held, and a slow or failing provider never holds the run back. |

It is a complete no-op in the browser preview, under the in-memory startup fallback (no
`allowStart`), without a repository, and on the work profile (health data is personal).
Overlapping triggers collapse through the single-flight rule above.

`AppContextValue` exposes `healthSyncState` (`{ status: "idle" | "running", lastRun }`),
`triggerHealthSync(options?)` (forced by default; resolves `null` when unavailable),
`healthSyncAvailable` (false in the cases listed above), `healthRevision` (increments when a sync
stored new or changed data, or a write failed and rolled back) and
`notifyHealthDataChanged()` (for connect/disconnect and precedence
changes, which write outside a sync). Mounted health views reload when `healthRevision` changes;
which daily screens react is listed under [Daily-entry integration](#daily-entry-integration).

### Device-local

Sync state is per device: each laptop fetches for itself, `health_connections` and
`health_daily_records` are never synced (see [Multi-device sync and backups](#multi-device-sync-and-backups)),
and the vault entries never leave the machine.

## Settings

The **Données de santé** section of the Settings page
(`src/components/settings/HealthSourcesSection.tsx`).

### Availability

The section is replaced by an explanation, with no controls and no vault or database reads, in the
browser preview, on the work profile, and whenever health sync is not running in this session
(`healthSyncAvailable` false: startup not settled or the in-memory startup fallback).

### Source cards

One card per source (Oura Ring, Google Health, RENPHO), plus the redirect URI to register at Oura and
Google (`http://localhost:47822/oauth/callback`) shown once above them. The Google card warns that Google
may show an "unverified app" screen for the user's own OAuth client.

| Control | Behavior |
|---|---|
| Client id, client secret | The saved client **id** is pre-filled from the vault; the secret is a password field that is never read back into the UI and is cleared on submit. Leaving it empty with an unchanged id reuses the saved pair; changing or clearing the id requires both. |
| RENPHO fields | A choice between **Un compte secondaire (conseillé)** and **Mon compte principal**, each with what it does to the phone app, then e-mail, password and, for a secondary account, the e-mail or name of the account to read. The same saved-pair rule applies; changing any of them requires the password again. |
| Connect / Reconnect | `connectHealthSource` (consent in the system browser, then a first backfill). Warnings (partial scopes, refused data groups, a failed backfill) are listed; failures show the provider's message, for `account_not_linked` the instruction to sign in to the Google Health mobile app first. While one source is in consent, the other source's connect button is disabled (shared loopback port). |
| Enable toggle | `setHealthSourceEnabled`; a disabled source keeps its data and is not synced. |
| Synchroniser maintenant | `triggerHealthSync({ force: true, sources: [source] })`; disabled while a sync runs, when the source is disabled or when it needs reconnection. |
| Disconnect | Asks for confirmation, stating that this source's local records will be deleted, with an option to also forget the client id/secret, then `disconnectHealthSource`. |
| Forget saved client | Offered when the source is not connected but a client id is saved (failed first connect, or a disconnect that kept it). Asks for confirmation, then `disconnectHealthSource(source, { forgetClient: true })`. |
| Status | State (not configured, disconnected, connected, reconnection required, connected with a failed sync), account label, connection date, last sync time and result, and `lastError`, all as text. |

### Merge precedence

Five groups each choose a primary source; the other is the fallback. The mapping is the pure module
`src/domain/health-precedence.ts`:

| Group | Metrics | Default primary |
|---|---|---|
| Sleep duration and timing | `sleepDuration`, `sleepTiming` | Google Health |
| Sleep stages and score | `sleepStages`, `sleepScore` | Oura |
| Readiness, HRV, resting heart rate | `readinessScore`, `hrv`, `restingHeartRate` | Oura |
| Steps | `steps` | Google Health |
| Calories | `activeCalories`, `totalCalories` | Google Health |

A change is saved immediately with `saveHealthMergePreferences`, then
`notifyHealthDataChanged()`. A group whose metrics disagree in the stored preferences is shown as a
custom order and left alone until a source is picked. "Restaurer les valeurs par défaut" saves the
defaults.

### Recent data

**Dernières données** lists the last 7 local days (ending on the app's current day, newest first):
merged sleep duration, steps and total calories from `mergeHealthRange`, each with a badge naming
the chosen source. Where the engine flags a [disagreement](#merge-rules), the cell says "Écart entre
sources" and shows the other source's value. It reloads when `healthRevision` changes, after a
finished sync and on a new day. It is read-only.

### Latest values

**Dernières valeurs** (`src/components/settings/health/HealthLatestValues.tsx`) shows, per metric,
the last merged value of the past 30 days, its age in days and the source it came from
(`latestHealthValues`, `src/domain/health-latest.ts`), so a source that stopped answering is visible
even while the card still says connected. When enabled sources need reconnecting it says which, with
a single **Reconnecter** button that runs their consent flows one after the other, stops at the first
failure and shows the same warnings as a card. A source you turned off is left alone, and the button
is locked while a card's consent flow is open. RENPHO is never part of that button: a new login can sign
the phone out, so it is reconnected from its own card, which says so.

## Weight page

`/poids` (**Poids**, personal profile only, group Vie) shows the smoothed weight. It reads the stored
records only and works offline.

- **Tendance**, the main figure: the trend at the last weigh-in. Then the weekly rate and the last
  weigh-in itself.
- **Évolution**: weigh-ins as dots and the trend as a line, over 1 month, 3 months, 1 year or everything.
  The range only hides older days; the trend always uses the whole history. Pointer, touch or arrow keys
  read one day; **Voir les pesées** lists the same days as a table.
- **Synchroniser** syncs RENPHO now. An ended session or a failed sync is said at the top.

Weights are shown in kilograms.

### Trend

`buildWeightTrend` (`src/domain/weight-trend.ts`) follows **Happy Scale's recommended smoothing**. Happy
Scale [publishes](https://happyscale.com/support) no formula, only that this method uses past and later
weigh-ins. The rule below was inferred from 71 figures shown by the app and gives 70 of them to the
decimal. The part about the newest days rests on two readings only (the newest weigh-in, right after a
17-day gap and again a day later), so it is the least certain. It is not Happy Scale's code.

For one day:

1. Take the lowest weight of each day, and fill missing days on a straight line.
2. Read up to 30 days before it and as many after it. Near the first or last weigh-in both sides shrink to
   the shorter one, but not below 14 days near the last. The later days that do not exist yet are read on
   the least-squares line through the newest day and the 14 before it.
3. Run `average = average + 0.1 × (weight − average)` from the oldest of the days before up to the day, and
   again from the furthest of the days after back to it. Each starts from the mean of its own side.
4. The trend is the average of the two.

| Case | Rule |
|---|---|
| First weigh-in | No day before it, so the trend equals the weight |
| Newest weigh-in | An average: a morning 1 kg off a steady weight moves it by about 0.3 kg. It does not run late on a steady loss or gain |
| First weigh-in after a gap of two weeks or more | Practically the weight itself while it is the newest: the filled days are a straight line to it. Later weigh-ins then move it like any other recent day |
| Recent days | The trend of the last 30 days moves as weigh-ins arrive |
| Missing days | Filled for the calculation only: no point is shown or stored for them |
| Break of more than 30 days | The trend starts again after it. This is TrackDidia's choice: a line drawn over months would bend the days on both sides |
| Import out of order | Recomputed from all the days in date order, so the order does not matter |
| Impossible date or weight | Ignored |

The **weekly rate** (`weeklyChangeKg`) is the trend minus the trend 14 days earlier, divided by 2, also as
in Happy Scale. Until a stretch is 14 days long the page says so instead of showing a rate.

### Milestones and rewards

The card **Jalons et récompenses** on the weight page cuts a weight objective into equal milestones (20 by
default, 1 to 100, at least 0.1 kg apart). The form takes the starting weight (the current trend is filled
in), the target, the number of milestones and the rewards, one per line: the first line goes to the first
milestone, and a shorter list starts over. It is kept in the `weightMilestones` setting (device-local).

A milestone is **reached by the trend**, compared as displayed (one decimal), not by one weigh-in:

- The [trend](#trend) of the newest days rests on estimated later days, so a day counts only once the
  weigh-ins go 3 days past it on each side (`MILESTONE_CONFIRM_DAYS`). Until then the card says that the milestone is being
  confirmed.
- Days before the objective was set unlock nothing.

**A reward is unlocked once.** `useWeightRewards` writes it (weight, day, text) after startup, on a new day,
when weigh-ins arrive and when the objective changes, whichever page is open. The record stays if the weight
goes back up or the trend is corrected, and reaching the same weight again gives nothing. After a change of
objective, milestones at or above the lowest one already won, or reached by the same displayed
trend (78.99 and 78.91 both need 78.9), count as reached without a new reward. The starting weight and the target take two decimals at most. Deleting
the objective deletes the rewards and this memory too, after a confirmation.

Rewards waiting to be enjoyed are listed on the card and on Today, until "J'en ai profité".

### Annual goal

The source **Poids (tendance lissée, kg)** (`health_weight_trend`) gives an
[annual goal](reviews-and-goals.md) the trend at the last weigh-in of its year: in the current
year that is the newest smoothed weight ([Trend](#trend)). It reads the same trend as the page, including the
weigh-ins just after the date asked when there are some. Health data is
device-local, so a laptop where RENPHO is not connected shows no value for that goal.

## Daily-entry integration

Merged health data reaches the daily routine as **suggested metric values**, next to the
GTD/Pomodoro suggestions (`DailyEntry.suggestedMetrics`). Nothing is written to `daily_entries`
and there is no new metric, setting or migration.

### Mapping

| Daily metric | Health value | Conversion |
|---|---|---|
| `marche` (steps) | `steps` | rounded to a whole number |
| `depenseCalorique` (kcal) | `totalCalories` | rounded to a whole number |
| `qualiteSommeil` (0-100) | `sleepScore` | rounded; a value above 100 is dropped, not clamped |

`totalCalories` is used because the app's calorie target (3800 kcal a day) is a total
expenditure; `activeCalories` is never used as a stand-in. `sleepScore` is only reported by
Oura. Sleep duration, timing, stages and efficiency, the readiness score, HRV, resting heart
rate and active calories have no daily metric with a matching meaning, so they are stored and
merged but not shown on daily screens.

### Precedence

```text
explicit value ?? GTD/Pomodoro suggestion ?? health suggestion ?? null
```

Between providers, the [merge rules](#merge-rules) and the saved preferences decide
which value is suggested. No metric currently has both a GTD/Pomodoro and a health source; the
order above is what the code does if one ever did. A real `0` is a value; a missing value
suggests nothing. Total calories and steps for **today** are the provider's partial figures at
the last sync, and later syncs revise them.

### Where it applies

- Repository daily reads (`getDailyEntry`, `listDailyEntries*`) and
  `computeWeeklyReviewSummary` are decorated with the health data covering their dates, so
  every consumer of `resolveMetricValue` sees the same values: weekly (Sunday-Saturday) and
  monthly aggregates, annual goals, the mid-week review, insights, commitment resolution and
  coach snapshots. Days with no entry row are covered where those paths synthesize one.
- A suggested value therefore counts as answered: "Finaliser hier" does not ask for it. It does
  not count toward entry completion, which reads explicit values only.
- A failed health read only means no health suggestions; the daily read itself still succeeds.
- Decoration looks at stored records, whatever the connection state: a disabled source's stored
  days keep suggesting until a disconnect deletes them.
- Without records (nothing connected, browser preview, startup fallback) entries are unchanged.

### What the user sees

On the metric fields of the morning, evening, history and "Finaliser hier" screens, an empty
field with a health or calculated (GTD/Pomodoro) suggestion shows the value as a fact with a
"Corriger" link that opens the input, with `Source : Oura.` or
`Source : Google Health.` for health values and, when the providers differ by at least the
[disagreement threshold](#merge-rules), `Désaccord entre les sources.` in words. Both lines go
away while an explicit value is set. Review screens show the values without provenance, like
pomodoro suggestions.

### Refresh after a sync

When `healthRevision` changes, mounted daily screens re-read their entry (unsaved edits are
kept), the history editor refreshes only the suggestions, and `/semaine` recomputes its summary
and its mid-week comparison. The monthly review, annual goals, mid-week review and journal
pages pick the new values up the next time they load.
