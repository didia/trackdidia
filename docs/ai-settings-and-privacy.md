# AI, Settings, Relationship Draws, and Privacy

See also: [changelog](logs/ai-settings-and-privacy.md).

The Settings screen combines several local operational features. AI is optional;
all core tracking, GTD, reviews, and coaching fallbacks work without a network.

## Settings storage

`AppSettings` is serialized as one JSON value in the singleton `app_settings` row.
On every read, the saved object is merged with `defaultAppSettings()`, so newly
added properties receive defaults on older installations. A stored `aiMaxTokens` of
`700` (the previous factory default) is upgraded once at bootstrap to `4096` when
`aiMaxTokensUpgradeDoneAt` is empty; after that marker is set, `700` round-trips
like any other value.

Defaults, normalization and the one-time legacy token-budget upgrade live in
`src/domain/settings.ts`; the previous exports remain compatibility aliases.

Multi-device sync settings, `aiBaseUrl`, the provider choice and its subscription models, and secret keys are device-local and never enter sync bundles; see
[Multi-device sync](multi-device-sync.md#settings) for the profile and folder controls. A work task that
syncs to a personal laptop can be included in its OpenRouter coach payload when the configured scope is `full`.

Application writers use `updateSettings(current => next)`. Desktop reads, applies
and writes inside one serialized transaction; memory preview does the same work
synchronously against an isolated snapshot. An error leaves stored settings intact.
The context publishes the persisted result after success. Pulse first-open times,
backup metadata, review completion, relationship draw dates and startup markers
merge only their changed fields. The Settings screen submits only edited fields
in the saved section and retains unsaved edits when background settings refresh. On/off switches
for AI, relationship draws, finance alerts and finance AI, and automatic backups save as soon as
they are flipped; turning finance or calendar sync on still goes through its save button.
`saveSettings` remains a compatibility full-row replacement API for explicit
initialization, rather than the application's normal update path.

Default highlights:

| Setting | Default |
|---|---|
| Language | French |
| Storage mode | SQLite |
| AI enabled | No |
| AI provider (`aiProvider`) | `openrouter` ([who answers](#who-answers)) |
| Claude model (`aiClaudeModel`) | `claude-opus-5-6` |
| ChatGPT model (`aiChatgptModel`) | empty, for Codex's own default |
| AI base URL | `https://openrouter.ai/api/v1` |
| AI model | `moonshotai/kimi-k2.6` |
| AI payload scope | `full` |
| AI max tokens | `4096` |
| AI timeout | `20000` ms |
| AI cost estimate rate | `1` USD / million tokens (approximate) |
| AI memory enabled | Yes |
| AI surface models | `{}` (falls back to `aiModel`) |
| Pulse enabled | Yes |
| Pulse slots (local hours) | `5`, `13`, `20` |
| Pulse OS notifications | Yes (weekdays Mon–Fri, max 2/day, second consecutive stall only) |
| Pasteur IA (`aiPastorEnabled`) | No |
| Pasteur IA custom verses (`aiPastorCustomVerses`) | `[]` |
| RescueTime API key | Empty |
| Time allocation (`timeAllocation*`) | `America/Toronto`, 7 recent days, 30 days of titles, no repository, AI off (see [time-allocation.md](time-allocation.md#settings)) |
| Automatic backup | Enabled, 24 hours, destination folder empty until chosen |
| Relationship draws | Enabled |

The settings object also holds internal timestamps for GTD bootstrap normalizations,
the last backup, and per-category relationship processing.

## Health sources connection (Oura, Google Health, RENPHO)

The desktop Settings page (personal profile only) connects Oura Ring and Google Health with the
user's own OAuth client, and RENPHO with an account's e-mail and password; see [health-sources.md](health-sources.md#settings) for the controls.

- **What leaves the machine:** the OAuth consent (client id, requested read-only scopes) in the
  system browser, the token exchange (client id, client secret, authorization code or refresh
  token) and read requests for a local date range, sent to the connected provider; disconnect
  sends a revocation. No TrackDidia data is uploaded to the providers and no TrackDidia service is
  involved.
- **The AI coach:** when AI is enabled, a suggested value counts as that day's metric value, so
  steps, total calories and the sleep score derived from health data can be sent to the configured
  AI provider, under the same `aiPayloadScope` rules as typed metrics
  ([health-sources.md](health-sources.md#daily-entry-integration)). The weight is sent only as the
  value of an annual goal bound to it, like any goal value.
- **RENPHO:** the e-mail and password are sent to RENPHO only when Connect or Reconnect is pressed; a
  login [ends the account's other session](health-sources.md#one-session-per-account).
- **Where secrets live:** client id/secret, the RENPHO password and tokens are in the OS credential vault (Google's
  access token stays in memory), never in SQLite, settings, backups, sync bundles or logs. The
  Settings page reads back the client id only; the secret field is cleared on submit.
- **Local data:** the derived daily numbers are plaintext in the local database and in full
  backups ([health-sources.md](health-sources.md#privacy)). Disconnecting deletes that source's
  records from this device.

## Google Calendar connection

The desktop Settings card can connect, reconnect, or disconnect one Google account and
create its dedicated TrackDidia calendar. Browser preview shows an unavailable notice.
When enabled, the desktop reconciler sends eligible dated tasks to that calendar on
startup, focus, mutation nudges, and a 15-minute backstop. Browser preview and startup
fallback never start it. See [calendar sidecar storage](storage-and-backups.md#calendar-sync-tables)
for settings, links, and identity generations.

OAuth uses PKCE and a loopback callback, requesting `calendar.app.created` and the
non-sensitive `email` scope to identify the account through Google's userinfo endpoint.
The refresh token lives only in the OS vault's `calendar_credentials` entry (the vault also
holds the separate health-source kinds, see [health-sources.md](health-sources.md), and
`calendar_freebusy`, see [busy times](calendar-sync.md#busy-times-reading)); access tokens
are cached in memory. The shared OAuth lease remains held through profile lookup, calendar
creation, and the vault/settings commit, preventing a second calendar OAuth flow
from interleaving it.

Calendar preference saves, connects, disconnects, and reconciler commits share an ordered
mutation queue that survives Settings remounts. Reconciler commits read the current row
inside the queue and stop if sync was disabled, disconnected, or the connection changed.
Remote requests wait outside the queue so a disconnect can complete during a request.
Calendar recovery checks the connection before creating a replacement and before
committing its id; old links are cleared only by that committed identity change.

A preference save reads the latest row inside that queue and changes only `enabled` and `oauthClientId` (plus `updatedAt`), preserving connection identity
and links. The card waits for its initial load, offers retry on a load failure, and disables
all calendar controls while a local action is running. Rapid clicks share a synchronous
guard. Consent denial displays a French cancellation message; unknown callback errors use
a generic translated error.

A connection attempt reads the previous vault secret before creating a calendar. If the
vault/settings commit fails, it clears the access-token cache, restores the previous secret
(or removes the new one on first connect), and attempts to delete only a calendar created
by that attempt. Both compensations are attempted even if one fails; cleanup failures are
reported as a failed connection. Same-account reconnect reuses the stored calendar id.
Disconnect commits `disconnected` and disables sync before deleting credentials, keeping
identity and links for reconnect. A failed settings write leaves credentials intact; a
failed credential deletion leaves sync safely disabled. The card reloads stored status
after failed actions as well as successful ones.

Calendar API requests retry one HTTP 401 after forcing a token refresh. Only a missing
credential or revoked refresh grant requires reconnect; a repeated 401 or transient refresh
failure remains retryable. Event lookup exhausts pagination before adopting or inserting,
and preserves rate limits as `rate_limited` rather than a generic lookup failure.
Both returned lookup rate limits and thrown HTTP rate limits stop the current pass and
pause automatic triggers for 15 minutes without increasing per-link failure counts.
Manual retries bypass that cooldown. The manual sync and mass-delete confirmation
buttons are disabled when syncing is off, and unsuccessful outcomes display French
feedback, including non-throwing no-ops. Stored error codes use translated messages
with a generic fallback; confirmation and reconnect states have their own banners.

## Coach modes (`coach_pulse`)

TrackDidia uses a unified **`coach_pulse`** surface with stance-aware structured
JSON output.

| Stance | When | Page |
|---|---|---|
| `open` | First pulse of the day (anchored to first app open) | `/` |
| `steer` | Midday catch-up slot (default 13:00 local) | `/` |
| `wind_down` | Evening catch-up slot (default 20:00 local) | `/` |
| `close` | Evening closure page opens + explicit request | `/fermeture-soir` |

Pulse scheduling is **catch-up, not cron**: evaluated on app startup and every
five minutes while the app is open. Missed slots are recorded as skipped
(`delta_class = idle`) and never backfilled; opening late coalesces to the
latest due slot only.

### Delta gate (before any model call)

Since the previous pulse, a deterministic window classifies movement:

| Class | Meaning | Model call |
|---|---|---|
| `progress` | At least one focus session or completed task | Yes |
| `stall` | No movement, app open ≥ 30 continuous minutes | Yes |
| `unknown` | No movement, app open &lt; 30 minutes | No — local question (except `open`) |
| `idle` | No meaningful app-open time, or weekend no-movement | No (except `open`) |

The morning **`open`** slot is the exception: it calls the model even when the window is
`unknown` or `idle`, including Saturday and Sunday, because the day has no movement yet
and the brief is anchored on yesterday. `steer` and `wind_down` stay gated. A missed
`open` slot (late first open coalesced onto a later slot) is still recorded as skipped
and is not backfilled.

The daily snapshot includes `previousDay`: the calendar day before the pulse date
(`addDays(date, -1)`), or `null` when that date has no saved row. At `full` scope,
`previousDay.notes` includes yesterday's `tomorrowFocus` (the intention set for today),
`nightReflection`, and `morningIntention`. Metric and principle values are included at
every scope; free text is stripped below `full`. The `open` prompt anchors
`intentionDraft` and `move` on `tomorrowFocus` only when that note is present in the
payload. When `previousDay` is missing, or present without notes (restricted scopes),
the model is told to omit `intentionDraft` and not invent one.

On **Saturday and Sunday**, no-movement windows still downgrade to `idle`. That skips
the model for `steer` and `wind_down` only; the due `open` slot still calls it. Pulses
still run and update the Today panel. Today reloads the stored thread when the pulse
engine persists a new message (`pulseRevision`).

### Notifications

Pulses are **silent by default** (panel update only). An OS notification fires
only on the **second consecutive weekday `stall`**, respects
`aiPulseMaxNotificationsPerDay`, never fires during an active Pomodoro focus
session, and never fires on weekends.

Settings → Paramètres IA exposes pulse toggles, slot hours, notification cap, and
the AI max-tokens cap.
Pulse slot hours must be **exactly three unique local hours (0–23)**, saved sorted;
invalid input is rejected on save with inline feedback. Extra hours in legacy stored
settings are capped to the first three unique sorted values at scheduling time.

### Local coach

`CoachPulseService` always prepares a deterministic local brief from the insight
engine's top finding with meaningful sample size (`buildLocalCoachPulse`). On Today,
this renders immediately on page load without waiting for RescueTime or OpenRouter.

The [GTD health report](gtd.md#gtd-health) is the no-model coach for the list and the Pomodoro; it
does not depend on `aiEnabled`.

When AI is disabled or the API key is empty:

- only the local brief renders, from a persisted pulse or the deterministic fallback;
- **Régénérer** stays disabled, and auto-load surfaces show the reason as visible text next to the actions (`disabled.aiOff` / `disabled.missingKey`).

### Auto-load trigger (Today and evening close)

Both pages load the coach through one hook, `useCoachPulse`
(`src/app/use-coach-pulse.ts`), which delegates the store, local, then AI decision
to `loadPassiveCoachPulse` and explicit refreshes to `refreshCoachPulse` in
`src/lib/ai/coach-pulse-loader.ts`. Failures are reported with
`logDebug("error", "ai.coach", ...)`. The slot hour of a stored pulse is read with
`parseSlotHourFromScopeKey` (`src/lib/ai/pulse/slot-resolution.ts`).

When AI is configured, Today auto-loads the coach on page open
(journal edits on the page do not retrigger this):

1. if a scheduled pulse for today is already persisted (`open`/`steer`/`wind_down`, never `close`), that thread is shown;
2. otherwise a fast local brief from snapshot inputs that skip the live RescueTime fetch;
3. then an AI call (cache-first) once the full snapshot is ready.

Scheduled pulses call the model when the window classifies as `progress` or `stall`.
The due `open` slot also calls the model on `idle` and `unknown` (weekends included)
so a morning with no data yet can still be coached from `previousDay`.

Evening closure (`/fermeture-soir`) auto-loads the `close` stance on page open:

1. due commitments for today are finalized idempotently, even when AI is off;
2. if a `status = ok` close pulse for today is already persisted (`scopeKey` `YYYY-MM-DD#close`), that thread is shown immediately;
3. a stored `ok` close pulse stops there: no hash check and no model call, so reopening the page or accepting suggestions keeps the same assessment. Only when none is stored does `buildPulse` run (with `skipRescueTimeFetch`, so a live RescueTime blip cannot bust the input hash), or build a local brief when AI is not configured. `fallback`/`skipped` rows are not reused; the next open retries. Edits made while the page is open do not retrigger auto-load.

**Régénérer** fetches RescueTime and bypasses the `ai_messages` input-hash cache deliberately.

There is **no** gate requiring the user to write journal text first, and no
**Demander au coach** button on Today or evening close while auto-load is active.

One exception to automatic text: once an assistant routine completed the evening, week or month
(`routineRan`, `src/lib/assistant/routine-ran.ts`), evening close, the `wind_down` slot and the weekly
and monthly syntheses write nothing of their own for it. The card shows **Demander au coach** instead
([assistant.md](assistant.md#one-voice)).

### Shared structured generation

`src/lib/ai/structured-generation.ts` owns cache lookup, message construction,
one repair attempt, usage addition, proposal episode persistence and fallback
handling for coach pulse, weekly synthesis, monthly synthesis, goal pacing and
Pastor verse. Each service still builds its own snapshot, input hash, validator,
local response and proposal payloads. Generic failure copy lives in the French
`common` locale.

An automatic call held back by a [pause after a plan limit](#who-answers) returns the local answer with the
reason.

The services pass their existing policies explicitly:

- Weekly, monthly and goal pacing reuse successful AI cache entries, or skipped
  local entries when AI is unconfigured. A cache hit keeps its stored message; every new
  attempt is a new one. A new attempt on the same input replaces the pending drafts of an earlier
  failed or local one, and a failed attempt adds none beside a successful one.
- Coach pulse reuses successful episodes, retains its delta gate and resolves
  due close commitments on cached and persisted outcomes. Automatic local paint
  without a delta remains ephemeral.
- Pastor's loader owns date-sticky caching. Offline picks persist as `local`;
  temporary local paint and failed explicit regeneration do not enter history.
  Accepted Pastor bodies store validated JSON; other services retain raw provider JSON.

A second invalid response records both calls' usage, except weekly synthesis, which
persists its own fallback row with the configured model and null usage. A thrown
provider, repair or persistence error follows the existing fallback policy: the
configured model and null usage are recorded. Cache hashes, prompt versions and
surface-specific parsing remain unchanged.

### Structured output and accept-step

The model returns JSON validated against the S1 `coach_pulse` schema (stance-aware).
On invalid JSON: one repair retry, then deterministic local fallback.

Phase 3 proposal types:

| Type | Accept applies |
|---|---|
| `intention_draft` | Saves `morningIntention` and the proposal decision atomically |
| `tomorrow_focus_draft` | Saves `tomorrowFocus` and the proposal decision atomically |
| `commitment` | Creates an `ai_memories` row (`kind=commitment`, expires next local day) |
| `memory` | Creates an `ai_memories` row from a distillation candidate |

Accepting `memory` or `commitment` persists the memory row and proposal decision
atomically via `acceptAiProposal(proposalId, effect)`, using a stable memory id
derived from the proposal id so retries reconcile instead of duplicating. This
primitive also handles daily notes, goal evaluations, weekly objectives, weekly/monthly ritual notes, and GTD
actions; each effect and its decision share one write boundary. Repeat accepts
return the stored applied ID with `effectApplied: false`, without applying the effect
again; a fresh committed effect returns `effectApplied: true`. GTD actions read
the current task in that boundary, reuse a pure mutation helper, and leave missing
or inactive tasks pending. Dropping a recurring task also resets the template
backlog in the same boundary.

Proposals are stored in `ai_proposals` with `pending | accepted | dismissed | expired`
status. `decodeProposal` validates all persisted payloads into a typed union; malformed
payloads produce an invalid result and cannot be applied. `applyCoachProposal` is
the shared application entry point, including the memory compatibility wrapper.
Screens use its returned proposal and UI effects rather than dispatching by type.
Daily and review draft acceptance joins the corresponding autosave queue. Later
manual edits remain editable and persist after the atomic accept; a later edit of
the same field wins. Repeat accepts return the stored decision without draft UI
effects, so they cannot replace a manual note or mark an unwritten snapshot saved.
Today, Evening, Weekly, and Monthly screens share `useProposalDecisions`
(`src/app/use-proposal-decisions.ts`) and render suggestions through `ProposalList`
(`src/components/ProposalList.tsx`, per-surface label map plus `proposalPreviewText`).
Previews are written for reading: a section draft shows the ritual section's title, a goal
evaluation shows the goal's title (`previewContext.goalTitles`, with "objectif" when it is
unknown) and a GTD action shows its French verb (Planifier, Reporter, Déléguer, Abandonner);
internal ids and enum values are never shown. A saved coach message keeps its real source
(`sourceFromStatus`): only a stored model answer is labelled "IA en cache", a stored local
or fallback message stays "Guide local" / "Fallback local".
The hook exposes `accept`, `dismiss`, and `isApplying(id)`: a ref-backed in-flight set
rejects repeat clicks synchronously (before the next render) and keeps both buttons
disabled for the whole accept or dismiss; it also ignores proposals not in the current
result. Each screen supplies only its `onAccept` side effects; the hook swaps in the
decided row (or marks the proposal dismissed) and logs failures with `logDebug`.
A failed accept releases the guard, leaves the proposal pending, and rolls back the
entity and decision together.
Goal evaluation effects read the current goal inside the writer, preserving other
months and goal fields. Missing or inactive tasks stay pending; the monthly screen
still dismisses a missing goal and displays its existing notice.

### Suggestion expiry

A pending suggestion stops being useful after a while, so it turns `expired`
(never deleted) and is no longer shown. Rules (`src/lib/ai/proposals/expiry.ts`,
constants in `PROPOSAL_EXPIRY`; the date is the local day):

| Type | Shown up to and including |
|---|---|
| `intention_draft` | Its message's day |
| `tomorrow_focus_draft`, `commitment` | The next day |
| `gtd_action` | 7 days; earlier if the task is no longer active |
| `memory` | 14 days |
| `weekly_objective` | The end of the week it targets |
| `review_section_draft` | 14 days after its period; earlier if that review closes |
| `goal_evaluation` | 14 days after its month |

A weekly objective, review draft or goal evaluation generated after that limit (a review
done late) stays until the day after it was created.

A newer `ok` message of the same surface and period (never a `fallback` from a failed
call) also expires the older
pending drafts of the same type (memories accumulate instead). The sweep is
`expireStaleAiProposals(today)`, run at startup and on every local-day
reconciliation pass on the `personal` profile. Suggestion lists additionally hide a
dated suggestion whose day has passed, and show at most three per surface with
**Voir plus** for the rest. In sync, a user decision beats `expired` without a
conflict.

### Weekly synthesis (`weekly_synthesis`)

The `/semaine` screen runs the S2 `weekly_synthesis` surface when the review page
opens (event trigger) and on explicit **« Demander au coach »** / **« Régénérer »**.
The service builds a typed weekly snapshot via `buildWeeklySnapshot`, retrieves
memories with weekly-specific kind priority, validates JSON, and persists proposals.

Snapshot `metrics` carry `aggregation`: daily flows (`tachesAjoutes` = tasks newly entered or re-entered
in Next Actions that day, Sunday including the previous week's carryover; `tachesRealises`) are summed into
`weekTotal`, while pile-size levels (`tachesDebut`, `tachesFin`) have `aggregation: "level"` and a null
`weekTotal` so the coach cannot present seven summed start-of-day piles as "tasks started". Task metrics also
carry a plain-language `meaning`. Prompt version: `weekly_synthesis.v2`.

| Type | Accept applies |
|---|---|
| `review_section_draft` | Persists the ritual note on the weekly review (a Dimanche draft accepted while reviewing a past week is written on the following week; opening that stored week shows the note even if it is also past), then marks the proposal accepted |
| `weekly_objective` | Creates a standing `WeeklyObjective` row that starts the Sunday after the reviewed week (idempotent atomic accept). A `time` proposal's `rescuetimeThing` is checked when the proposal is created (see below) |
| `gtd_action` | `scheduleTask`, `moveTask` (`someday_maybe` / `waiting_for`), or `cancelTask` on active tasks only (atomic accept) |

Weekly synthesis messages and proposals persist atomically via `saveCoachPulseEpisode`.
The OpenRouter system prompt includes the full S2 schema (`buildWeeklySynthesisSchemaPrompt`).

**Focus concentration is project-aware.** `computeFocusFindings`
(`src/domain/insights/focus.ts`) merges Pomodoro task summaries that share the same
`projectId` into a single "concentration unit" before measuring how spread out the
week's focus time was. Working ten tasks that all belong to one project reports as
high concentration (not dispersion); only time spread across different projects (or
tasks with no project) is flagged. The `task_concentration` finding carries the
winning unit's `taskIds`, `projectId`, and `taskCount`, and `pomodoro.topTask` /
`focus.topTask` in the daily and weekly snapshots show the project's title (at
`metrics_and_structure` scope and above) once more than one task is merged.

**`gtd_action` proposals always name the task, and the title is never trusted from
the model.** The stale-next-action finding's sample (`gtd.staleNextActionsSample` in
the weekly snapshot) carries the task title alongside its id for display in the
prompt, and `WeeklySynthesisGtdActionDraft` requires a non-empty `taskTitle`
(enforced by both the local fallback and the LLM JSON validator). But since the
model's `taskId`/`taskTitle` pair is untrusted input, `WeeklySynthesisService`
independently recomputes the eligible stale-next-action ids from the unredacted
repository data (`resolveEligibleGtdTaskTitles`, bypassing any payload-scope
redaction) before persisting a proposal: a `gtd_action` whose `taskId` isn't in that
set is dropped, and the title actually persisted/rendered always comes from this
canonical lookup, never from the model's own `taskTitle` — so a model response that
names one task by id but a different task by title can never result in accepting an
action against the wrong task. The `WeeklySynthesisPanel` proposal preview renders
`<task title> — <action> — <reason>` instead of an unlabeled action.

**Temps & Plan reflects RescueTime goal achievement, not only Pomodoros.** The
weekly snapshot's `rescueTimeGoals` field (populated from the full
`RescueTimeGoalsSnapshot.items`, not just the aggregate score) exposes each goal's
title, target, actual hours, and achievement ratio at `metrics_and_structure` scope
and above. The LLM prompt instructs the model to mention under-achieved goals in the
`tempsEtPlan` section draft, and the local fallback appends a sentence for the
worst-achieving goal below 100% when AI is disabled.

When AI is disabled or the API key is empty:

- the deterministic local brief still renders from insight findings;
- the **« Demander au coach »** button is disabled with an explanatory label.

Weekly synthesis auto-load is **load-only once a result exists**: when a stored `ok`
episode exists for the week it is hydrated and shown, and no model call (and no hash
check) runs. Leaving the page and coming back, accepting suggestions, or editing ritual
notes, metrics, GTD or memories never replaces it. Only when the week has no stored `ok`
episode does auto-load build one, with the **same snapshot shape** as
**« Demander au coach »** (including RescueTime pulse and Goals once those fetches
settle). That first build hashes with a **day-stable** `now` (`stableAiNowIso`) whose
local `asOfDate` is `clampAiAsOfDate(today, weekEndDate)`.

**Régénérer** (and **« Demander au coach »**) is the explicit way to get a new
assessment; Régénérer bypasses the `ai_messages` input-hash cache and still includes
RescueTime. Only `ok` results are hydrated on auto-load, so `fallback`/`error`/`skipped`
rows do not block a later first build. `loadLatestWeeklySynthesis` also rejects a
stored `ok` row whose `promptVersion` predates `WEEKLY_SYNTHESIS_PROMPT_VERSION`, the
same stale-prompt guard `goal_pacing` and `pastor_verse` already applied; auto-load
then builds a new one instead of rendering a result shaped for an old S2 schema.

When the provider throws or the response stays unparseable after repair, and the week
already has a stored `ok` synthesis whose body still parses, `buildSynthesis` reuses that
last-good assessment (`source: cache`) and shows the failure as a warning line. A
best-effort `fallback` row (local synthesis body, no proposals) is still appended so a
later input-hash lookup does not treat the failed run as an `ok` cache hit (auto-load on
`/semaine` is unchanged: a current-prompt stored `ok` row is shown without calling the
provider). If no reusable `ok` row exists, the local brief is persisted as `fallback`
with proposals, using the configured model and null usage. When AI is disabled or the
API key is empty, `buildSynthesis` returns the local skipped synthesis and does not
apply this last-good path. Other coach surfaces do not use this last-good fallback.

### Monthly synthesis (`monthly_synthesis`)

The `/mois` screen runs the S3 `monthly_synthesis` surface when the review page
opens (event trigger) and on explicit **« Demander au coach »** / **« Régénérer »**.
The service builds a typed monthly snapshot via `buildMonthlySnapshot`, retrieves
memories with monthly-specific kind priority, validates JSON, and persists proposals.

| Type | Accept applies |
|---|---|
| `review_section_draft` | Persists the ritual note on the monthly review, then marks the proposal accepted |
| `goal_evaluation` | Writes an `AnnualGoalEvaluation` for the month on the linked annual goal |

Monthly synthesis messages and proposals persist atomically via `saveCoachPulseEpisode`.
The OpenRouter system prompt includes the full S3 schema (`buildMonthlySynthesisSchemaPrompt`),
including allowed section keys, snapshot goal ids, and `score` on a 0–100 scale.

When AI is disabled, the deterministic local brief still renders from month aggregates.

Monthly synthesis auto-load matches weekly: it hydrates the latest `ok` episode for
the month and stops there, with no model call or hash check, so returning to `/mois`
or accepting suggestions never produces a new assessment. Only a month with no stored
`ok` episode builds one on open. **Régénérer** / **« Demander au coach »** bypass the
stored result explicitly. `loadLatestMonthlySynthesis` also rejects a stored `ok` row
whose `promptVersion` predates `MONTHLY_SYNTHESIS_PROMPT_VERSION` (same guard as
weekly/goal pacing/pastor verse), so a stale-schema row is rebuilt rather than shown
as-is.
Proposals for unknown `goalId`s are dropped at persist
time. Accepting a `goal_evaluation` for a missing goal dismisses the proposal and shows
**Objectif introuvable, suggestion ignoree.**

Monthly synthesis loading and acceptance are **month-scoped**: changing the selected month
invalidates in-flight loads, hides mismatched results, and rejects accept/dismiss when
the proposal message `scopeKey` does not match the displayed month.

### Goal pacing (`goal_pacing`)

The `/objectifs-annuels` screen runs S4 `goal_pacing` on page open and on explicit
**« Demander au coach »** / **« Régénérer »**. Output is display-only (no proposals).
The snapshot reuses annual goal domain calculations (`progressRatio`,
`computeYearProgressFraction`, `isAnnualGoalOnPace`). `asOfDate` is
`clampAiAsOfDate(today, YYYY-12-31)` so an ended year stays pinned to December 31.

The OpenRouter system prompt includes the full S4 schema (`buildGoalPacingSchemaPrompt`).

Pacing auto-load hydrates the latest `ok` episode for the selected year and stops
there, with no hash check or model call; only a year with no stored `ok` episode builds
one on open. **Régénérer** bypasses the stored result explicitly. Goal and evaluation
edits while the page is open do not retrigger auto-load; changing the selected year or
evaluation month does, because those are a new scope.

Pacing auto-runs only when the year is between 2000 and 2100 and the evaluation month
matches `YYYY-MM`. Changing the year clears the on-screen pacing panel until the new
year's result loads.

### Mid-week steering (`mid_week_steering`)

`/mi-semaine` runs `mid_week_steering` (prompt `mid_week_steering.v1`, display-only, no
proposals, no migration since `ai_messages.surface` has no `CHECK`). The page hydrates the
latest `ok` row for the week (`loadLatestMidWeekSteering`, which rejects a stale
`promptVersion`), then runs cache-first `buildSteering` once the entries, weekly summary and
RescueTime loads have settled and the decisions row has been read. **« Demander au coach »** and
**« Régénérer »** (bypasses the cache) are explicit. `scopeKey` is the week start.

- **Snapshot** (`buildMidWeekSnapshot`, the single place where redaction happens): the B1
  summary (statuses, coverage, ranked lagging keys as `actionableKeys`, recovery lines). Goal and
  objective titles need `metrics_and_structure`; below it the label is the category name. The
  journal text of completed days (each field capped at 1,200 characters) and the week's saved
  decisions text (capped at 2,000) are included **only at `full` scope**. Signal keys such as
  `rescuetime:<goalId>` and `objective:<id>` are always present because the validator matches on
  them.
- **Hash:** `inputHash` covers the prompt version, payload scope, snapshot, selected memory ids
  (`retrieveMemoriesForWeekly`) and `asOfDate`. A new day, a new decisions text at `full` scope
  or changed figures therefore miss the cache and cost one call on the next page open. This is
  intentional.
- **Validation:** every `actions[].signalKey` must be one of `actionableKeys` and appear once. A
  green (`ahead` / `on_pace`), `unknown` or absent key, or a repeated key, is invalid and goes
  through one repair retry, then the local fallback. When nothing is actionable only
  `actions: []` is valid. `asOfDate` is set from the snapshot, never trusted from the model.
- **Fallback:** on a provider error or unparseable output a `fallback` row with the local body
  (built from `rankMidWeekSignals` and the recovery lines) is persisted. With AI off or no key a
  `skipped` local row is persisted and reused.
- **Sunday:** when no day of the week has completed there is no AI at all: no hydrate, no
  auto-run, no provider call and no persisted message, the request buttons are hidden, and the
  panel shows "Le coach de mi-semaine reprend lundi." The deterministic previous-week list is
  the only steering shown. `MidWeekSteeringService` also throws if asked with no completed day.
- A result hydrated from an earlier day of the week is labelled with its own `asOfDate`.
- The Settings payload preview has a « Mi-semaine » option.

### Pasteur IA (`pastor_verse`)

A feature-flagged card (`aiPastorEnabled`, default off) on the Today page suggests one
Bible verse plus a short French reflection per local day. It works fully **without**
AI: when the flag is on but AI is off/unconfigured, a deterministic local pick renders
instead and the regenerate button is disabled with the usual `disabled.aiOff` /
`disabled.missingKey` reason. The card shows the formatted reference once; a
separate `title` heading appears only when it differs from that reference.

**Catalog.** The checked-in root file `verses.json` holds curated entries (`id`,
`reference` with a book code/chapter/verse range, 1–3 `principleKeys`, 1–3 `credoKeys`,
optional `themes`, an optional `translations` map, and an original French `note` — never a
Scripture quotation). `src/lib/pastor/verse-catalog.ts` parses and validates the file
at runtime (`parseVerseCatalog`), dropping any invalid entry with a `logDebug` warning
rather than crashing; a unit test asserts the checked-in file parses with **zero
errors**. `src/lib/pastor/bible-books.ts` defines all 66 protocanonical plus 7
deuterocanonical books with lenient `maxChapters` (the wider of NRSVue/Catholic
numbering — see the verse-text policy below for why this matters). An off-list
reference's `verseStart`/`verseEnd` are additionally checked against a single global
verse-number ceiling in `src/lib/pastor/bible-verse-counts.ts` — 176, Psalm 119's verse
count and the longest chapter in the entire Bible — so a fabricated `{ book: "GEN",
chapter: 1, verseStart: 999 }` is rejected while no real reference in any book can ever
be. An earlier per-book table was replaced with this single constant after roughly 20
of its 73 hand-authored ceilings turned out to be tighter than their book's real
longest chapter and silently rejected real references; see that file's doc comment.

**The two key axes.** `principleKeys` are the fourteen daily checklist principles
(`src/domain/definitions.ts`) — the ones scored each day — and they are what the pick
engine matches against a struggling principle (`local-pick.ts`) and what an off-list AI
pick returns. `credoKeys` are the ten items of the personal credo
(`src/domain/credo.ts`), the standing statement the catalog is actually curated against;
every entry carries at least one, which is what makes "this verse belongs in the catalog"
checkable. `credoKeys` are purely editorial: nothing at runtime reads them. They are not in
`PastorSnapshotCatalogEntry` either, deliberately — the prompt has no definition of the credo
to give them meaning, so sending them would cost tokens on every call for an identifier the
model cannot interpret. Selection reads `principleKeys` only. An entry authored before the
credo axis existed — in practice a custom verse already stored in
`settings.aiPastorCustomVerses` — has its `credoKeys` **derived** from its
`principleKeys` through `principleKeyToCredoKeys` rather than being rejected, so no
stored custom verse is silently dropped; `buildCustomVerseFromOffListPick` populates the
field the same way for new saves. Credo coverage is deliberately uneven (it follows the
written credo, not an even spread), and the `ecriture` principle currently has **no**
catalog verse at all, because journaling is a daily checklist item with no credo item
behind it — a struggling-`ecriture` day falls back to the whole unblocked catalog.

**Journal window.** `resolvePastorSnapshotInputs` loads the last 7 days plus the
target day of daily entries (principle checks and non-empty journal notes, capped at
1,200 characters each) and up to 120 prior `pastor_verse` messages for history.
`buildPastorSnapshot` is the single redaction point: `full` scope includes journal
notes, `metrics`/`metrics_and_structure` strip all free text but keep principle
signals and history (never verse text or catalog notes at any scope).

**History and blocking (`src/lib/pastor/history.ts`).** Verses shown in the last 7
days (including today) are blocked from being picked again; if that would leave fewer
than 3 catalog verses eligible, the window relaxes to 3 days, then to today only —
always blocking today's verses unless doing so would block the entire catalog. An
off-list (model-chosen, outside the catalog) pick is allowed only if none happened in
the previous 6 days. `summarizePastorHistory` treats `ok`, `fallback`, and `local`
`pastor_verse` rows alike for this blocking window (see below for `local`).

**Cache, regenerate, and cooldown.** One verse is generated per local day, cached
under scope key `pastor:YYYY-MM-DD` (**not** the `YYYY-MM-DD` / `YYYY-MM-DD#N` shape
the coach pulse engine reads via `listAiMessagesForDate`, so a pastor row is never
mistaken for a coach pulse slot). On page open: a stored `ok` row for today is shown
immediately with no model call; if none exists, a stored `local` row (see below) is
shown instead, still with no model call. Otherwise, when AI is configured, a local
pick renders instantly and, once, an auto AI attempt runs in the background — skipped
if a `fallback` row for today is under 60 minutes old or an auto attempt already ran
this session for that date. **Nouveau verset** always calls the model explicitly,
excluding every verse already shown today plus the one on screen; on failure the
current verse stays with a warning rather than being replaced, and — unlike a failed
background auto attempt — that failure does **not** persist a `fallback` row, since
the local pick it would have stored was never actually shown and must not count as
"shown today" for future history blocking (`summarizePastorHistory`).

**No-AI persistence (`status: "local"`).** When AI is off/unconfigured, the local pick
shown for the day is durably recorded as an `ai_messages` row with `status: "local"`
(never `"ok"`/`"fallback"`) — one row per local day, reused on the next mount via
`loadLatestPastorVerse` (which checks the latest `ok` row, falling back to the latest
`local` row) instead of regenerating and re-persisting on every mount. `status:
"local"` keeps this row out of the cost dashboard's call count
(`computeAiUsageForMonth` excludes it) and out of any analytics that assume
`ok`/`fallback` mean an AI outcome, while still counting for `summarizePastorHistory`'s
7-day no-repeat blocking — without this, the fully-supported no-AI mode could repeat a
verse every few days instead of honoring the documented rule. The ephemeral instant
local paint shown while an AI attempt is in flight (AI configured) is never persisted
this way — only the no-AI case, where the local pick is the final result for the day.
The one persisting `buildVerse` call per date — the no-AI local pick or the AI auto
attempt — is deduped per date through the same module-level shared-promise map
regardless of which branch it is, so React StrictMode's double effect invocation (or
any other concurrent mount for the same date) can never race to insert two `ai_messages`
rows for the same date (`use-pastor-verse.ts`, `autoAttemptsByDate`).

**Off-list picks.** The model never returns raw Scripture text for an off-list pick —
only a validated reference (see the per-book verse-count check above). The card shows
the formatted reference plus the reflection (`explanation` / optional `practice`)
below it. `title` is shown only when it is a short heading distinct from that
reference — local picks and many model outputs reuse the formatted reference as
`title`, which would otherwise duplicate the heading. The card never shows a
"read in your Bible" hint and never model-authored verse text.
There is no model-authored paraphrase field at all (`PastorVerseBody` has no
`paraphraseFr`), so there is nothing to algorithmically detect as "too close to a
real quotation" — the hard "no agent/model writes Scripture text" guarantee doesn't
depend on the model's cooperation. An origin chip at the top of the card body shows
**Suggestion IA** when `pick === "outside"` and **À partir de la liste des versets**
when `pick === "list"` (checked-in catalog or a custom verse already on the preferred
list). Principle and intent chips remain below the reflection.

**Adding an off-list pick to the preferred list.** When an off-list pick carries a
`principleKey` (the model is asked for one, but it may be absent), the card shows an
**Ajouter à ma liste** button. Clicking it builds a catalog-shaped entry — reference,
`principleKeys: [principleKey]`, and a `note` reused from the AI's own explanation —
and merges it into `settings.aiPastorCustomVerses` via the atomic repository method
`AppRepository.updateSettings` (`addCustomVerse` in
`src/lib/pastor/custom-verse.ts` for the merge itself; a reference already covered by
the checked-in catalog or a prior custom verse is a no-op, not a duplicate row). This
method uses the same current-value updater as other application writers; see
[settings storage](#settings-storage). The UI marks the button as
"Ajoutée" only once this call resolves; a failure surfaces a visible, retryable
warning on the card instead of optimistically reporting success.
`aiPastorCustomVerses` is merged with the checked-in `verses.json` at every read
(`buildCatalogWithCustomVerses`), so a future pick can select a custom verse exactly
like a checked-in one, and `resultFromMessage` resolves stored picks against the same
merged catalog. No SQLite migration is involved — like `aiPastorEnabled`, it's a plain
field on the `AppSettings` JSON blob. The repository also retains
`addPastorCustomVerse` as a convenience wrapper over the shared updater.

**Verse-text policy.** No agent may write Bible verse text from memory in any
translation, including public-domain Louis Segond 1910 — see
[Conventions](conventions.md). `verses.json` entries ship with `translations` empty or
absent by default; when no text is stored, the card shows only the reference and then
the reflection below it (no separate "read in your Bible" line). To add verified text:
paste it from an authoritative edition into the matching entry's `translations` object
(`LSG1910` is public domain and safe to add freely; `NRSVue`, `NABRE`, and `AELF`
require confirming quotation terms first for a public repository — see
`TRANSLATION_NOTICES` in `src/lib/pastor/translations.ts`). Preference order for
display is NRSVue → NABRE → AELF → LSG1910.

### Semantic memory (`ai_memories`)

Migration 24 adds durable, human-readable coach memory:

| `kind` | Example | Lifetime |
|---|---|---|
| `pattern` | Correlation distilled from history | Long, decays |
| `preference` | Coaching style preference | Long, decays |
| `context` | Temporary life/work context | `expiresAt` |
| `commitment` | Evening pledge for tomorrow | Resolved on next close |
| `principle` | User-pinned profile in Settings | Permanent until edited |

Retrieval (`src/lib/ai/memory/`) ranks active memories by **pinned → kind relevance →
confidence (with decay) → recency**, caps non-pinned rows at **8** plus all pinned rows,
and injects a compact French block into the `coach_pulse` system prompt when
`aiMemoryEnabled` is true.

Lifecycle is deterministic (no model):

- confidence decays with age; below-threshold rows archive;
- `context` rows archive after `expiresAt`;
- `pattern` rows re-test against `correlations.ts` and may become `contradicted`;
- when fresh correlation evidence supports the same sign and similar magnitude
  (|Δdiff| ≤ 0.2), `lastConfirmedAt` and `evidenceTo` refresh without changing
  confidence; material drift updates detail and bumps confidence;
- commitments resolve on the evening **close** pulse when `expiresAt` matches today,
  using metric/principle values from SQLite (the model is told the outcome, not asked
  to judge). Cached close results still run this finalizer idempotently on replay.

**Distillation cadence (Phase 3 start):** weekly review close proposes up to three
derived `pattern` memories from correlation findings; the marker message and candidate
proposals persist atomically via `saveCoachPulseEpisode`, with deterministic ids and
rebuild when a partial set is detected. Lookup uses `getAiMessageRecord` (any status);
coach-pulse cache lookup remains `status = ok` only. Evening **close** pulses may
propose `memoryCandidates` from the model. Commitments are daily via the accept-step.

Settings → **Profil coach** manages pinned `principle` memories (mission, coaching style,
season of life). These are always retrieved when memory is enabled.

**Privacy:** SQLite backups now include distilled personal statements in `ai_memories`
in addition to the OpenRouter API key already stored in settings.

### Context and redaction

Before any model call, `CoachPulseService` builds a typed daily snapshot via
`buildDailySnapshot`, `WeeklySynthesisService` builds a weekly snapshot via
`buildWeeklySnapshot`, `MonthlySynthesisService` builds a monthly snapshot via
`buildMonthlySnapshot`, and `GoalPacingService` builds an annual snapshot via
`buildGoalPacingSnapshot`. GTD findings in these snapshots come from
`computeGtdHealthFindings`, not from the health report. All apply `aiPayloadScope` redaction centrally. Settings
can preview the exact payload per scope when debug mode is enabled (see below).

**Finance is not part of the coach (`coach_pulse`) payload.** `AppSettings.financeCoachContextEnabled`
exists (default `false`) but nothing reads it: no snapshot builder joins
finance data into the daily pulse or any other coach/synthesis surface. The
finance spec (see [docs/finance.md](finance.md#forecasting-and-proactive-alerts-phase-7))
allows a compact "category statuses and names only, no amounts" snapshot to
be added later, behind this flag, following the pattern above — deliberately
deferred rather than rushed. Finance's own AI categorization surface is
separate and is covered below.

### Finance statement extraction

Reading a statement PDF is **local by default**: pdf.js extracts the text on this
machine and a deterministic parser reads the balance and date (see
[finance.md](finance.md#statement-import-financesimport-relevé-de-compte-pdf)). The
AI step is optional — it is not an `AiSurface`, is not persisted, and never runs at
startup or after an import. It reads the same bounded excerpt either way:

| Setting | Default | Effect |
|---|---|---|
| `financeAiStatementEnabled` | `false` | **Off:** the AI runs only when the user expands "Essayer l'IA…" (shown when the local confidence is not high), sees the exact excerpt, and clicks. **On:** choosing a statement PDF sends the excerpt automatically, right after the local parser has filled the form. Disabled in Settings while `aiEnabled` is off. |

Either way it is available only when a [provider is ready](#who-answers) and
`aiPayloadScope` is not `metrics` (this surface sends statement text, so
`metrics` disables it, like merchant strings). The Settings note next to the
toggle states what is sent.

**Sent** (one request, capped at 8 000 characters): the first 40 lines of the
statement text plus every line that mentions a balance, statement, period, closing
or opening figure, or a statement/billing date (with one neighbouring line each
side). Lines that look like transactions (they start with a date and carry an
amount, and are not balance/period lines) are filtered out first — a heuristic, so
the user reviews the shown excerpt. Digit runs of 6+ characters, grouped card
numbers (`4532 1234 5678 4242`, `4532-1234-…`, Amex grouping), and hyphen-grouped
account numbers of 9+ digits (never ISO dates) are masked to `…` + last four, as
are email addresses and phone-shaped groups. **Not a general redactor**: a name,
postal address or other plain text in the statement header is sent as-is.

**Never sent**: the app's own account names, institutions, ids or balances;
transactions from the database; the OpenRouter key beyond the request's
authorization header.

The reply is validated and reconciled with the local parser's reading (the parser's
value stays unless the parser found nothing; a disagreement is shown, never applied
silently). It only pre-fills or challenges the review form; nothing is written until the
user clicks "Utiliser comme solde de départ".

### Finance invoice split

The split editor on `/finances/transactions` can propose a category split of one
transaction from an invoice or receipt the user uploads (see
[finance.md](finance.md#financetransactionspage-financestransactions)). Like statement
extraction it is not an `AiSurface`, is not persisted, never runs on its own, and has
no setting beyond the global gate: a [provider is ready](#who-answers) and `aiPayloadScope`
not `metrics` (invoice text is free text). The file is read locally first; the user is
shown what will be sent and must click "Envoyer à l'IA" — choosing a file sends nothing.

**Sent** (one request): for a **PDF**, its extracted text layer — whitespace
normalized, capped at 12 000 characters, with grouped card/account numbers, 6+ digit
runs (invoice numbers included), emails and phone-shaped groups masked as in statement
extraction; for an **image**, the image itself, re-encoded smaller when large and
**not maskable** — the preview says so. Alongside it: the transaction's total (magnitude
only, exact) and currency, and the allowed category ids and names (with their group
name). **Not a general redactor**: names, postal addresses and line items on the
invoice are sent as-is.

**Never sent**: account names, institutions, ids, balances, the transaction's date,
description or merchant string, notes, or other transactions.

The reply is validated (category ids outside the allowed list are dropped, amounts are
parsed with the transaction currency's decimals and rescaled to the exact total) and
only pre-fills the editable split rows; nothing is saved until the user confirms.

### Finance categorization (`finance_categorization`)

Unlike every surface above, `finance_categorization` is not a coach/synthesis
read-and-display surface: it is a batch classification stage for unknown
transaction merchants, run on demand (never on a timer, never at startup) —
see [docs/finance.md](finance.md#ai-categorization-phase-8) for the full
data flow, the gating flags, and the run triggers. This page documents only
the privacy contract, since that is what makes the surface safe to ship.

**Sent**, per merchant, at most 40 merchants / 16 KiB per request (an
over-cap batch is split into more requests, never truncated):

- the **cleaned transaction descriptor** — `finance_transactions.merchant_key`
  (the normalized, uppercased, accent-stripped `descriptionRaw`), with email
  addresses, card/account-looking fragments, digit runs of 4+ characters, and
  phone-number-shaped digit groups stripped, clamped to 60 characters. **This
  is not a general redactor**: it removes structured identifiers only. A
  counterparty name, a partial address, or any other plain word present in
  the original description (e.g. an e-transfer line like "INTERAC E-TRANSFER
  JEAN DUPONT") is sent as-is — see
  `src/lib/ai/context/finance-categorization-snapshot.ts`'s module comment
  for exactly what the sanitizer does and does not catch.
  A descriptor with no letter left after sanitizing (e.g. a bare account
  number) is not sent at all.
- the transaction sign (`-1` | `0` | `1`)
- an occurrence count
- an amount **bucket** (`<10`, `10-50`, `50-200`, `200-1000`, `>1000`, in
  `financeBaseCurrency`) — never an exact amount
- the account **type** (`checking`, `credit_card`, …) — never the account
  name or institution
- the allowed category id/name list (user-created and default categories
  only — the three system categories, Uncategorized/Transfer/Split, are
  excluded)

**Never sent** — structured fields that never exist on the payload shape at
all, as opposed to free text the sanitizer might miss: account names,
institutions, account numbers, balances, net worth, `personId`, exact
amounts, dates, notes, or labels.
`src/lib/ai/context/finance-categorization-snapshot.test.ts` serializes the
built payload and asserts by substring that none of these structured fields
appear; it does not and cannot assert that no free-text name or address ever
leaks, because the descriptor is sent as cleaned free text, not as a fully
redacted one.

**Gating** — all three must be on, checked by both the service and the
`/finances/review` button:

| Setting | Default | Effect when off |
|---|---|---|
| `financeAiCategorizationEnabled` | `false` | The stage does not run at all — no read, no call, no write |
| `aiEnabled` | `false` | The stage runs but every batch is persisted `status: "skipped"` and applies nothing |
| `aiApiKey` (non-empty) | `""` | Same as `aiEnabled` off |

`aiPayloadScope === "metrics"` additionally disables the stage entirely, the
same way it would starve any other surface of structure — a merchant string
is structure, not a metric.

### Persistence (`ai_messages`, `ai_proposals`, `ai_memories`)

Every coach result is persisted in SQLite (migrations 21–24):

- `ai_messages` stores the structured body, usage (`tokens_prompt`,
  `tokens_completion`, `latency_ms`), model, stance, and an input-hash cache key.
  Regenerations append a new row (migration 23). Cache lookup for weekly
  synthesis, monthly synthesis, and goal pacing returns the latest `status = ok` row for
  a given hash when AI is configured; those three surfaces also cache `skipped` when AI
  is off. Coach pulse looks up `status = ok` only (`getAiMessage`) and does not treat
  `skipped` as a sticky cache hit. Auto-load hydration uses
  `getLatestAiMessage(surface, scopeKey, "ok")` so a later
  `fallback` cannot hide an earlier success. Non-ok markers (e.g. weekly distill,
  retryable fallback) use `getAiMessageRecord` for display but not as sticky AI cache hits.
- `ai_proposals` stores accept-step rows linked to a message.
- `ai_memories` stores semantic memory rows (`active | archived | contradicted`).

Browser preview uses `MemoryRepository` with the same methods. This durable store
replaces the in-memory cache used by the now-removed legacy free-text coach.

### Cost dashboard (Settings)

Settings → **Cout IA (mois en cours)** aggregates `ai_messages` for the current local
calendar month (`created_at` boundaries in local time):

| Metric | Source |
|---|---|
| Appels enregistres | Row count in the month, excluding rows with `status = 'local'` or model `local` (the app wrote them itself; no model call happened) |
| Jetons entree / sortie | Sum of `tokens_prompt` / `tokens_completion` (null → 0) |
| Cout estime | `(prompt + completion) / 1_000_000 × aiCostPerMillionTokens`, without the tokens of answers from a subscription (computed in UI via `applyCostEstimate`, not in the repository) |

`aiCostPerMillionTokens` defaults to **1.0** USD per million tokens (prompt +
completion combined). This is a **rough static estimate** — OpenRouter pricing varies
by model. Adjust the rate under **Paramètres IA**; nothing calls external pricing APIs.
Clearing the rate field in the draft hides the estimate instead of showing **0,00 $ US**.

Under the totals, **Par fournisseur** lists calls, tokens and cost for each provider used that month.
The provider is read from the stored model: `claude:…`, `chatgpt:…`, or OpenRouter's plain id. A
subscription is shown as "Inclus dans l'abonnement" and is never priced.

Repository method: `computeAiUsageForMonth(monthKey)` returns token totals only
(`AiUsageTotals`, with `byProvider` and `tokensInSubscription` — no `estimatedCostUsd`).

### Coach analytics (Settings)

Settings → **Analytique coach** (read-only, French labels) aggregates `ai_proposals`
joined with parent `ai_messages`:

| View | Description |
|---|---|
| Par surface | Acceptance rate by `coach_pulse`, `weekly_synthesis`, etc. |
| Par type | Acceptance rate by proposal type |
| Par posture | Acceptance rate by pulse stance (`open`, `steer`, …) |
| Tendance de rejet | Dismissal rate over the last 30 local days (all days with at least one decision) |
| Signaux de revision | Surfaces/types/stances below 35% acceptance (≥ 3 decisions) flagged as **Candidat de revision de prompt** |

Pure functions live in `src/lib/ai/analytics/`. No automatic prompt changes — human-readable signals only.

Repository helpers: `listAiProposalsSince(sinceIso)`, `listAiMessagesSince(sinceIso, limit?)`.
When the message cap binds, the **newest** rows are retained (oldest dropped).

Load failures in the analytics section show a visible French error banner; the card
stays mounted.

### Prompt version registry

Prompt versions are centralized per surface in `src/lib/ai/prompts/registry.ts` and
stored on each `ai_messages.prompt_version` row:

| Surface | Version constant |
|---|---|
| `coach_pulse` | `coach_pulse.v2` |
| `weekly_synthesis` | `weekly_synthesis.v1` |
| `monthly_synthesis` | `monthly_synthesis.v1` |
| `goal_pacing` | `goal_pacing.v1` |
| `mid_week_steering` | `mid_week_steering.v1` |
| `pastor_verse` | `pastor_verse.v1` |
| `finance_categorization` | `finance_categorization.v1` |

The analytics section lists active versions and surfaces low-acceptance areas as
prompt-revision candidates.

## Who answers

Every model call goes through the gateway in `src/lib/ai/gateway/`: the coach and review
surfaces (`structured-provider.ts`), statement extraction, invoice split and the time-allocation
pass. **Settings → Paramètres IA → Qui répond** (`aiProvider`, this computer only) chooses between:

| Choice | Ready when | Data goes to |
|---|---|---|
| OpenRouter (default) | A key is saved | OpenRouter, then the model's host |
| Claude subscription | Desktop app; the [`claude` tool](#subscription-tools) is installed and signed in | Anthropic |
| ChatGPT subscription | Desktop app; the [`codex` tool](#subscription-tools) is installed and signed in | OpenAI |

- Choosing saves that one field at once and calls no model. Other fields, saved or not, are kept, and
  only the chosen provider's fields are shown. The same choice can be made
  [from a card](#switching-from-a-card).
- Each provider keeps its own model. Claude's list lives in the app. ChatGPT offers Codex's own default
  and the models the installed tool lists, read only while ChatGPT is chosen.
- **Tester** sends one short invented request to the chosen provider, only when clicked.
- A request keeps the provider it started with, its repair attempt included. TrackDidia never moves a
  request to another provider on its own.
- `isAiConfigured` is the one readiness rule: AI enabled, plus a key for OpenRouter or the desktop app for
  the subscriptions. Whether the tool is installed and signed in is only known by calling it. Payload scope and
  feature opt-ins apply on top.
- A stored answer names its model: `claude:<id>` or `chatgpt:<id>` for a subscription (`chatgpt:default` for
  Codex's default), the plain id for OpenRouter. The
  coach's cache hash includes the provider and model, so it may write a new pulse after a switch; other
  stored answers stay until regenerated. OpenRouter's hash is what it was before the switch existed.
- Code fences around a JSON answer are removed, whoever answered.

A failed subscription call gives fixed French text for its cause (not installed, signed out, plan limit
with its reset time when the tool gives one, model not offered, unsupported setup, timeout, unreadable
answer). It never contains anything the tool or the model wrote.

After a plan limit, **calls nobody clicked for** to that provider pause until the reset time, or for one
hour: coach pulses, the verse of the day, review and goal pacing loads, and the categorization and PDF
statement reading after an import. The local answer is shown with the reason and nothing is stored, the call that hit the limit included, so
a coach slot, a day or a week is tried again once the pause is over. Buttons still
call, and a call that works ends the pause. The pause is forgotten when the app restarts.

### Switching from a card

On the coach, weekly, monthly, mid-week, goal pacing and verse cards, the source label names who wrote
the answer on screen ("IA · Claude") and opens the three choices. Before there is an answer it reads
"IA : …", the one the next request goes to. A choice that is not ready is disabled, gives its reason
and links to Settings. The tools are asked for their state only while the list is open.

- Switching saves the same setting as Settings, for the whole app; the last click wins, even across
  cards. It keeps the answer on screen and sends nothing.
- **Who answers is fixed when a load or a click begins; whether and what may be sent is read when the
  request leaves.** A switch made while something is loading is for later requests, while AI, memory
  or the verse switched off meanwhile still applies (`app/use-request-settings.ts`).
- A card's automatic load follows only AI on or off, whether OpenRouter and RescueTime have a key,
  the data shared and scheduled pulses.
- When a card shows why a request failed or is waiting, **Réessayer avec …** runs that one request
  with another ready provider and leaves the setting alone. On a card saying a scheduled pulse is
  waiting for a plan limit, the retry answers that slot. A failure read back from storage has no
  saved reason, so the card only says that the last request failed.
- A new attempt for the same moment (week, month, year or pulse slot) removes the pending suggestions
  of its failed attempts, including those made with another provider. Decided ones stay.
- There is no list with AI off or on the work computer.
- Finance import, invoice split and time allocation show their own errors and have no retry button;
  they use whatever is chosen.

## OpenRouter request

The base URL is normalized by removing trailing slashes and accidental
`/chat/completions` or `/responses` suffixes. The provider posts to:

```text
<baseUrl>/chat/completions
```

Structured `coach_pulse` requests include:

- per-surface model: `settings.aiSurfaceModels[surface]`, or `settings.aiModel` when empty;
- `max_tokens` from `settings.aiMaxTokens` (default 4096), editable under Settings → Paramètres IA;
- `temperature` 0.4;
- `response_format: { type: "json_object" }`;
- a French system prompt with stance context and optional memory block;
- the redacted daily snapshot plus deterministic commitment resolution when applicable.

The gateway sends every call with the shared `openrouter-client.ts` request builder and
response parser, over webview `fetch` with the same bearer, referer and title headers. The
shared timeout helper is also used by RescueTime.

Transport hardening:

- abortable timeout via `settings.aiTimeoutMs` (default 20 s), mirroring RescueTime;
- one retry with 500 ms backoff on HTTP 429 and 5xx;
- no retry on other 4xx responses, timeouts after the second attempt, or unreadable completions stopped by the max-token cap;
- usage extracted from the OpenRouter `usage` block and stored on the message row.

When a completion cannot be read because the max-token cap was hit (`finish_reason` /
`native_finish_reason` of `length` or `max_tokens`, or `completion_tokens >= aiMaxTokens`)
and the body is empty or not valid JSON, `GatewayAiProvider` logs a debug-panel warn
(`ai.openrouter`, message `Reponse IA illisible: max_tokens atteint`) without the
response text, then throws `Réponse IA tronquée : max_tokens atteint`. Coach surfaces
catch that error, show the usual fallback warning, and continue with the local brief.
Complete JSON is still accepted even if the finish reason is `length`.

Headers include the bearer API key, `HTTP-Referer: https://trackdidia.app`, and
`X-Title: Trackdidia`. The key and request payloads are never logged.

HTTP/provider errors produce a fallback local message plus a visible warning; they do
not block the daily workflow.

## Subscription tools

The desktop host can send one request through the `claude` or `codex` command-line tool installed and signed in
on the computer, so it counts against that plan (`src-tauri/src/ai_cli.rs`). The app uses it for
[the Claude and ChatGPT choices](#who-answers). A request gets 120 seconds and takes no
temperature or token limit. The design is in
[the provider switching spec](../specs/todo/ai-provider-switching.md).

- The webview chooses the provider, model and prompt, never a program, argument or path. The tool is looked
  up in `~/.local/bin`, `/opt/homebrew/bin` and `/usr/local/bin`.
- It receives only `HOME`, `PATH`, `USER` and `TMPDIR`, so an API key or base URL in the environment cannot
  redirect the call.
- Only a personal subscription is used: Claude Pro or Max, or a personal ChatGPT plan. The tool is asked
  before every call, and nothing is sent when it is signed in any other way, including a work account.
- No request reaches a model on a computer with an administrator's configuration for that tool, which the
  options cannot override. The sign-in and files in the user's own tool folders are trusted.
- It runs in a new private folder, removed afterwards, with its tools turned off. An answer is refused when
  that cannot be confirmed, when the tool reports using one, or when the tool exits with an error.
- TrackDidia does not read or store the tools' tokens. Errors are stable codes; the tools' own messages are
  not forwarded.
- One call runs at a time per provider. A call, its version checks included, ends after 120 seconds by
  default. Quitting the app stops running tools, removes their folders and starts nothing more.
- Unix only. On other systems the tools are reported as not installed.

## RescueTime request

The weekly review loads **RescueTime Goals** when a non-empty `rescuetimeApiKey`
is stored in app settings. The bundled desktop app reads this key **only** from
SQLite settings (`Paramètres → RescueTime`); it never reads a repo-root `.env` file.

RescueTime HTTP uses dual transport via `fetchRescueTimeJson`:

- **Tauri desktop:** the shared native `provider_http_request` command, restricted to HTTPS and an allowlist that includes `www.rescuetime.com`, to avoid webview CORS limits. Authenticated requests do not follow redirects. RescueTime responses have an 8 MB size cap.
- **Browser preview / non-Tauri:** browser `fetch()` with `Authorization: Bearer` (same pattern as OpenRouter).

Both paths call the same RescueTime endpoints:

```text
GET https://www.rescuetime.com/api/resource/goals
Authorization: Bearer {rescuetimeApiKey}

GET https://www.rescuetime.com/anapi/data
  ?format=json
  &perspective=rank
  &restrict_kind={overview|category|activity|productivity}
  &restrict_begin={weekStartDate}
  &restrict_end={weekEndDate}
Authorization: Bearer {rescuetimeApiKey}
```

The weekly review also fetches a **productivity pulse** with
`restrict_kind=productivity`, `restrict_source_type=computers`, and no
`restrict_schedule_id` (full-week computer time only, Sunday–Saturday). Browser and
native RescueTime requests use a 20-second timeout.

The key is stored locally in the singleton `app_settings` row, merged with defaults
on read, and included in SQLite backups. It is never logged by the app. You can
change it at any time while the app is running; the weekly review reloads goals
when the saved key changes.

Successful pulls are cached locally in `rescuetime_snapshot_cache` (see
[RescueTime snapshot cache](reviews-and-goals.md#rescuetime-snapshot-cache)). RescueTime goal
titles and hours are therefore stored at rest, scoped by a truncated SHA-256 fingerprint of
the key; the key itself is never stored in that table (it stays only in the settings row).
The cache is included in backups. The browser preview cache is in-memory only.

Repo-root `.env` with `RESCUETIME_API_KEY` is optional and supported **only** for
local CLI scripts such as `scripts/rescuetime-goals-score.ts`, run with
`npm run rescuetime:score -- [--week YYYY-MM-DD]`. That script reuses
`RescueTimeGoalsService` (the same code the Weekly Review page calls) against a
throwaway in-memory repository, so its output matches the app's scoring; the key
is never logged.

The [time allocation screen](time-allocation.md#data-from-rescuetime) additionally reads
`perspective=interval` data (window titles) with the same key and transport. Its optional
AI pass, off by default, sends redacted titles of unattributed time; see
[time-allocation.md](time-allocation.md#ai-residue-opt-in).

## Privacy implications

Enabling AI can transmit highly personal information:

- intentions and reflections (when scope is `full`);
- principle responses;
- life metrics;
- task-derived and Pomodoro-derived suggested values;
- insight findings assembled from local history;
- when Pasteur IA is on and scope is `full`, up to 8 days of journal notes and
  principle checks are sent for a verse pick — see [Pasteur IA](#pasteur-ia-pastor_verse) above.

The user should treat the chosen provider (the configured OpenRouter endpoint and model, Anthropic for the
Claude subscription, or OpenAI for the ChatGPT subscription) as a data processor. A subscription account has
its own data and training settings.
Changing the base URL may send data and the bearer key to a different service.

Current secret handling:

- the API key is stored in plaintext inside the local SQLite settings JSON;
- the Settings UI masks the field visually but this is not encryption;
- backups contain the key and persisted AI messages/proposals;
- no OS keychain integration exists.

Never add the key or request payloads to debug logs, tests, screenshots, docs, or
committed fixtures.

## LLM bridge (optional)

Separate from the OpenRouter coach: when `llmBridgeEnabled` is on, a local MCP endpoint
lets a client the user configured read what its ticked sections allow and add tasks. The
bridge itself sends nothing over the network, but whatever the client reads is
available to that client's model provider. Each client has its own token, stored only
as a hash. A client with the `tasks` section also reads the GTD health report, Pomodoro history and
task activity; [hidden contexts](llm-bridge.md#hidden-contexts) keep tagged items out of every
client's view. With their sections ticked, a client also reads a day (metrics with their source,
principles, notes), a week's scores and review sections, annual goals and coach memories. With finance
on and its sections ticked, a client also reads the budget and transactions: exact amounts and merchant
names, more than the in-app categorization sends; a merchant nobody renamed is the cleaned bank
description. No tool reads settings, secrets or account numbers. On a work computer, what a client reads goes to the employer's
account. Backups made **before** clients existed still hold the old single token in plain text, and
it stays valid for the `legacy` client until you renew its token or revoke it. See
[LLM bridge](llm-bridge.md) and [Assistant](assistant.md).

## Relationship activity draws

An open draw shows on Today under "Un moment à partager" (`FamilyMomentsCard`) and is left out
of the Next Actions page. It remains a Next Action task underneath.

When enabled, TrackDidia can generate one children activity and one spouse activity
per local day. Each category has an editable list of candidate activities.

Generation behavior:

1. Skip a category already marked processed for this date or a later date.
2. If an active generated task for that category exists, do not create another and
   mark the date processed.
3. Select a non-empty configured activity with a deterministic seeded pick over the
   list (seed `<category>:<date>`), so the same list, category and date always give the
   same activity, on every laptop and on every call.
4. Create a manual Next Action in the Personal context.
5. Use a deterministic category/date source external ID and derive the task id from it
   (`task:relationship-draw:<category>:<date>`). A day that already has a task for that
   category/date, whatever its status, is marked processed without creating another.
6. Advance the processed date in settings without moving it backwards.

The settings read, active-task check, task creation, and processed-date update form
one protected write operation. SQLite commits tasks, lifecycle events, and markers
in one transaction; memory applies them synchronously and restores affected maps
if task creation fails. Overlapping startup/page loads therefore keep one active
draw per category, preserve other settings, and retain the newest processed date.

This design avoids accumulating a new relationship task while yesterday's task is
still active. Completing or cancelling that task allows a future day's generation.

Generation runs at startup and before current-day/GTD loads; it is not scheduled
while the application is closed.

## Backup settings

The Settings screen displays the environment, absolute database path, chosen backup
folder (or "Non configuré"), last backup, and interval. It can:

- pick a destination folder (typically a Google Drive for Desktop folder);
- enable/disable automatic backup;
- set a minimum one-hour interval;
- create a manual snapshot in desktop mode once a folder is set.

Manual export is disabled until a folder is chosen. Automatic backup stays skipped
until then. Desktop mode also shows an app-wide banner linking to Settings when
automatic backup is on and no folder is set. Only the newest 30 matching snapshots
are kept in the environment subdirectory, and a prune failure does not fail the
snapshot.

See [Storage and backups](storage-and-backups.md) for the actual backup mechanism.

## GTD overview

Settings displays current task/project/context counts and the last import timestamp
when one was recorded historically. There is no in-app Google Tasks re-import and no
bundled export file.

## Debug mode

Debug instrumentation:

- records info/warn/error entries in memory;
- retains the last 200 entries;
- mirrors messages to the browser console;
- captures `window.error` and unhandled promise rejections;
- displays a debug panel when enabled or startup fallback is active.

OpenRouter also records a **warn** trace (`scope` `ai.openrouter`) when a structured
completion is unreadable because `aiMaxTokens` was reached. The log details include
surface, cap, finish reason, and completion-token count — never the response body.

Debug is always enabled in Vite development. In other builds it can be persisted in
`localStorage` under `trackdidia.debug.enabled`, enabled from Settings, or enabled by
`?debug=1` / `?debug=true`.

Logs are not persisted to SQLite. Even so, avoid passing sensitive values to
`logDebug`; console output can be copied or captured externally.

Multi-device sync is opt-in independently of debug mode; see [Multi-device sync](multi-device-sync.md#the-gate).

### AI payload preview

Settings has an `aiPayloadScope` control (`metrics`, `metrics_and_structure`, or
`full`; default `full`) that governs how much detail AI context snapshots include —
`metrics` redacts free-text notes and task/project titles, `metrics_and_structure`
adds titles back, and `full` includes everything.

When debug mode is enabled, Settings also shows a payload-preview panel with controls
for **surface** (`daily` coach snapshot, `weekly` synthesis snapshot, `monthly`
synthesis snapshot, `annual` goal-pacing snapshot, or `pastor` pastor-verse snapshot),
a reference date or month (week start normalizes to Sunday for weekly; month uses
`YYYY-MM`), and a button that renders the exact typed snapshot that would be sent to
the model — one collapsible block per scope, built from real repository data. This is
a debug-only affordance; it is hidden when debug mode is off. A single preview action
resolves RescueTime once per surface: weekly previews fetch productivity pulse and
Goals score together via `resolveWeeklyRescueTimeInputs` and reuse the result across
all three scopes; daily previews fetch the week-to-date pulse only. Monthly, annual,
and pastor previews skip RescueTime. If either weekly resolution fails, the panel
shows a non-blocking warning banner and the preview still renders (with missing
RescueTime data) rather than failing outright.

## Calendar sync account (optional)

Calendar sync is a separate, disabled-by-default feature that is not an OpenRouter
request and carries no task content to Google beyond the mirrored event's title.
Its Google refresh token lives in the OS vault under its own fixed
`calendar_credentials` kind (the health sources use their own `oura_client`, `oura_tokens`,
`google_health_client` and `google_health_credentials` kinds, see
[health-sources.md](health-sources.md#oura-client)); the access token stays in
memory only. The native OAuth loopback listener holds one session, so a shared in-memory
guard lets only one connect run at a time and rejects the other with a clear error instead
of silently losing its callback. See [Calendar sync](calendar-sync.md).

## Related documentation

- [Architecture](architecture.md)
- [Storage and backups](storage-and-backups.md)
- [Daily routines](daily-routines.md)
- [GTD](gtd.md)
- [Calendar sync](calendar-sync.md)
- [LLM bridge](llm-bridge.md)
- [Finance](finance.md#ai-categorization-phase-8)

## Finding a setting

Settings has a side menu (`SettingsSections`) and shows one group at a time: Général, Quotidien, IA,
Finances, Connexions, Sauvegarde, Avancé. The group is in the address (`/parametres?section=…`), so
links elsewhere in the app open the right one. A work device lists only Quotidien, Connexions and
Sauvegarde. Hidden groups stay mounted, so typed but unsaved fields are kept.
