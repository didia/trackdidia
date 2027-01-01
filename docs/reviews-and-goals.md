# Reviews and Annual Goals

See also: [changelog](logs/reviews-and-goals.md).

TrackDidia turns daily evidence into three higher-level loops:

- Sunday-to-Saturday weekly reviews;
- calendar-month reviews;
- annual goal snapshots with monthly evaluations.

Review records store ritual notes/checklists and open/closed state. Numeric summaries
are computed on demand and are not persisted.

## Ritual notes: required and optional

`RitualSectionList` takes `requiredKeys` (weekly and monthly pass `["bilan"]`). The required
section shows a "Requis" badge, a highlighted card, and an always-open 10-row note. Every other
section's note stays folded behind "Ajouter une note (optionnel)" until it has content or the
user opens it; the note field stays mounted so coach drafts can still be applied. Nothing
blocks closing a review on an empty Bilan: the requirement is visual guidance only.

Weekly and monthly review saves are field-level, like the day's
([daily-routines.md](daily-routines.md#creation-and-persistence)): `patchWeeklyReview` and
`patchMonthlyReview` write only the changed sections, checklist steps and status.

## Weekly review (`/semaine`)

With the assistant's routine on, drafts can already wait in the steps of this review and of the monthly
one: see [Sunday and the month, prepared](assistant.md#sunday-and-the-month-prepared).

When the year has a plan, the week opens with its commitments, responsibilities and AI-assisted work, and the
month with its commitments: see [commitments.md](commitments.md). They do not enter the weekly score.

### Calendar model

The business week always begins Sunday and ends Saturday. Any selected date is
normalized to its Sunday with `getWeekStartSunday()`. A `?date=YYYY-MM-DD` query
opens that week on load. Without a query, Sunday initially selects the previous
week — the Sunday-to-Saturday that just ended — so the ritual closes completed
days rather than the empty week that starts today. Other days select the current
week. The Today Sunday prompt links to that previous week via `?date=`. The
Wednesday prompt links to the dedicated [`/mi-semaine`](#mid-week-check-mi-semaine)
page; `/semaine` keeps its role of closing the finished week.

Today's three review prompts are reminders (`candidateReviewReminders` in
`src/domain/review-reminders.ts`): the weekly one appears on Sunday and stays until
Saturday, the mid-week one from Wednesday until Saturday, the monthly one from the first
Saturday until the next month's. Each goes away when its review is closed (mid-week: when
decisions are written) or on "Passer cette fois" (`AppSettings.skippedReviews`). After the
ritual's own day, a reminder only shows when the period has at least one daily entry.

Reading daily, weekly, and monthly notes together lives on
[`/journal`](daily-routines.md#journal). That page is read-only;
`/semaine` remains the editor.

When a weekly summary is requested, the repository constructs all seven days.
Missing days become empty daily entries for that calculation. This means weekly
averages and rates intentionally include zero-valued empty days in several axes.
The overview on `/semaine` is one scorecard (`WeeklyScorecard`): each measure with its value,
the share of target reached, and the change in points since the week before
(`buildWeeklyScorecard`). A change shows only when both weeks measured that axis; the two
RescueTime rows have no comparison.
"Focus par projet" totals the week's Pomodoro time by project (`buildFocusByProject`); it is
hidden for a week without focus time.
The "Vue 7 jours" cards show "À venir" for days after today instead of those zeros.
Screen time reads as a duration ("36 h 34", `formatDuration`) on the weekly and monthly pages.
On `/mi-semaine`, signals without enough data are one folded line naming them, not a card each.

### Stored review

`WeeklyReview` contains:

- `weekStartDate`;
- `weekEndDate`;
- `status`: `draft` or `closed`;
- eight note fields, except Dimanche notes, which are stored on the week they
  apply to (see below);
- eight completion booleans;
- `updatedAt`.

The eight ritual sections are:

1. Bilan
2. Budget — when `financeEnabled` is on, the section also embeds the finance
   [account update tracking](finance.md#account-update-tracking-weekly-review-and-finances)
   list (which accounts need fresh transactions or a statement)
3. Temps et plan
4. Collecte
5. Calendrier
6. GTD
7. Alignement
8. Dimanche

Notes and checklist changes persist immediately, including when leaving the
page. Saves for the same week are one chain, and a load does not replace a
week that still has a write in flight, so the latest draft for that week wins.
The Dimanche **checklist** stays on the displayed review (it marks that the
step was done). The Dimanche card always shows the **opened week's stored
kickoff**, including when that week and the following week are both already
past — opening a stored week does not hide its text behind a further shift.

While living the current (or a future) week, the Dimanche card's field is
"Intentions pour cette semaine" and is editable. When the opened week is
already past (the Sunday retrospective), that field becomes read-only
("Ce que tu avais posé pour cette semaine"): it recalls what was set
beforehand and cannot be changed, and the next-week field below it,
"Intentions pour la semaine du {date}", is the one to write in. That text is
saved on the next Sunday and appears in that week's
Dimanche card. The current or a future week edits only its own Dimanche notes,
so last Sunday's kickoff stays visible while living that week. A local-day
change reloads the next-week field instead of pointing it at an unloaded
review; a write still creates that review if it is not loaded yet.

A one-time startup move copies pre-existing Dimanche text from week W onto W+7
when W+7's Dimanche note is empty and W is not part of a consecutive run of
weeks that already have notes, then clears W. If W and W+7 both already have
text, both stay — the later note is not shifted to W+14. The settings marker
means the pass does not run again. Closing does not require all sections to be
checked.

### Daily inputs

Each day contributes:

- sleep quality;
- whether TRC is exactly `true`;
- phone screen minutes;
- Pomodoro count;
- calorie expenditure;
- discipline fraction;
- tasks added;
- tasks completed.

Explicit daily metrics override suggested GTD/Pomodoro and
[health](health-sources.md#daily-entry-integration) values; a health suggestion (calorie
expenditure, sleep quality) enters the weekly, monthly and annual figures the same way. The
weekly summary also covers days with no daily entry; figures computed from saved entries only
(monthly and annual daily values) do not, as for Pomodoro suggestions. Task added and
completed totals follow the daily GTD event rules in [GTD](gtd.md#daily-task-statistics):
Scheduled work counts only when it enters Next Actions or is completed while
still Scheduled; Sunday Next Action carryover still counts as added.

### Weekly aggregate formulas

| Output | Formula |
|---|---|
| Sleep average | Average of non-null sleep values |
| TRC | `true` days / 7 |
| Screen time | Sum of daily minutes (raw); the axis judges the days that have a value at their own pace as a full week (`total / recorded days × 7`) |
| Pomodoris | Sum of daily sessions |
| Discipline | Average of seven daily discipline fractions |
| Tasks added/completed | Sum of daily values |
| Task completion rate | Completed / added; zero when added is zero |
| Calorie average | Mean of seven daily values (null → 0) |
| Physical activity axis | `(calorieAverage * 100) / 3800`, lower-clamped |

The automatic score has **seven local axes** (used by monthly and annual summaries):

1. Sleep quality against 100.
2. TRC percentage against 100.
3. Phone screen axis, where 840 weekly minutes is 100, zero minutes is 200, and
   1,680 minutes is zero (lower-clamped, not upper-clamped).
4. Focus time (Pomodoro) axis, where 56 weekly sessions is 100.
5. Discipline percentage against 100.
6. Task completion percentage against 100.
7. Physical activity axis against 3,800 kcal/day average.

Each axis is passed through `scoreAgainstTarget(value, 100)`. Values through the
target scale linearly from zero to one; above-target performance continues at half
the rate. Repository `weeklyScore` is the mean of those seven normalized axis values
and can therefore exceed `1` (100%).

A week with **no screen-time value on any day** has nothing to score on that axis, so the
screen-time axis is left out of the mean (six axes) and shown as "—" rather than counted as
a perfect week; the AI snapshot omits it too (`hasScreenTimeData`). One real `0` counts as
data. Summaries saved before this field existed (`screenTimeDaysRecorded` absent) are treated
as having data.

On `/semaine`, two optional **RescueTime axes** overlay the score when data is
available (non-null):

8. RescueTime Goals score (`0–1` from enabled goals).
9. Computer productivity pulse (`0–100`, time-weighted from Analytic Data).

`applyWeeklyScoreExternalAxes()` recomputes the displayed weekly score as the mean
of the seven local axes plus each non-null RescueTime axis. Stale RescueTime
snapshots from a different week are ignored until the matching week loads. Monthly
`weeklyScoreAverage` and annual `weekly_weekly_score` use the seven-axis local score
only (calories included; RescueTime excluded).

### Weekly objectives

The `/semaine` screen tracks **two distinct objective systems**:

1. **RescueTime Goals** (read-only): enabled goals from the RescueTime API feed optional RescueTime score axes on the weekly overview. Manage goals in RescueTime; configure the API key under **Paramètres → RescueTime**.
2. **Standing objectives** (`weekly_objectives`): durable TrackDidia objectives the coach can propose via `weekly_objective` accept-step. Accepting one during week N sets `startsOnWeekStartDate` to the following Sunday, so it does not score against the week being closed. Objectives with a null start date (created before that field) still apply to every week. The page lists the objectives active for the displayed week with a per-week score, lets you toggle manual achievement (`saveWeeklyObjectiveResult`), and delete objectives. Marking a manual objective achieved sets `endsOnWeekStartDate` to the previous Sunday, so it leaves the current review and does not appear in any later week. The end date is monotonic (earlier terminal end wins), so an out-of-order achievement from a later week cannot reopen excluded weeks. Earlier weeks still list it. Time objectives keep rolling until deleted. Time-based objectives score against RescueTime Analytic Data when configured, and only those active for the displayed week are fetched. Each time objective card has **Modifier le suivi RescueTime**: it lists the activities or categories RescueTime reported over the four weeks ending with the displayed week (with a filter), and saving re-points the objective (`rescuetimeKind`/`rescuetimeThing`) at the chosen name. Cached objective seconds record the `kind:thing` they were pulled for and are never reused for another mapping (nor when no mapping was recorded), so a remap shows live hours immediately.

RescueTime Goals remain the optional weekly-score axis described below. Standing objectives use `WeeklyObjectivesService.computeWeeklyObjectivesSnapshot()` and are separate from RescueTime Goals.

### Mid-week check (`/mi-semaine`)

`/mi-semaine` answers "am I on pace, and what should I change for the rest of the week?". It
always shows the current week (`getWeekStartSunday(calendarDay)`, no picker and no `?date=`) and
reloads when `calendarDay` changes. The pure math lives in `src/domain/mid-week-review.ts`; the
page (`MidWeekReviewPage`) only loads data and renders.

**Pace window.** Weekly aggregates are whole-week, so every "more is better" axis would read as
failing on a Wednesday. Verdicts therefore compare week-to-date actuals with an **expected**
value pro-rated over the *completed* days: the days strictly before `asOfDate`. Today is
excluded on purpose: otherwise every "more" signal reads `lagging` at 9 a.m., and today's
RescueTime data is partial. On Sunday no day has completed, so the page shows no verdicts; it
shows the previous week's ranked lagging list instead, labelled "semaine précédente".

**Signals and denominators.** Signals cover the pomodoro, calorie, phone-time and sleep-quality
metrics, the 14 principles, discipline, task completion, the evening reflection, each RescueTime
goal and each standing objective. A day without data is not a miss: principles use the days on
which they were answered as the denominator (`null` is not a miss, `false` is), metrics use the
days with a value (explicit or suggested), and the journal signal uses days that were closed or
have a reflection. A RescueTime "less" goal *includes* today in its budget, since its minutes
are already spent; a "more" goal does not, since today's hours can only help. Once the week is
over the "less" budget is exactly `weeklyTargetHours`. `scheduleDaysInWeek` guesses a 5-day
schedule from the goal's name, and remaining-per-day figures divide by remaining schedule days.

**Status.** `shortfall = 1 - paceRatio`, rounded to 9 decimals (`MID_WEEK_SHORTFALL_PRECISION`)
before comparison. `<= -0.1` is `ahead`, `<= 0.1` is `on_pace`, `< 0.25` is `at_risk`, otherwise
`lagging`; no ratio is `unknown`. Boundaries are inclusive. `MID_WEEK_PACE_TOLERANCE = 0.1` and
`MID_WEEK_LAGGING_THRESHOLD = 0.25` are the tuning knobs at the top of `mid-week-review.ts`.
**Severity** is `shortfall` weighted by coverage (`daysWithData / daysApplicable`), so a signal
judged on one day ranks below an equally lagging three-day signal. `paceScore` is the mean of
the clamped ratios of the known signals; the page also shows the weekly score as a projection,
never as the verdict. `isScheduleDay` / `completedScheduleDaysInWeek` (`rescuetime-goals.ts`)
count schedule days and `computeAnsweredDisciplineScore` lives in `daily-entry.ts`.

**RescueTime freshness.** `/mi-semaine` passes `maxAgeMs = MID_WEEK_RESCUETIME_MAX_AGE_MS`
(15 minutes) to the RescueTime services, so reopening the page does not repull. `/semaine` stays
live every time. A `cachedAt` notice ("Données RescueTime de …") and the "Actualiser" button
(which reloads with `maxAgeMs: 0`) keep this visible. A RescueTime failure only affects its own
signals; a missing key shows a banner with a `/parametres` link.

**Journal.** The page lists the non-empty morning intention, night reflection and tomorrow focus
for the week so far, newest first (`buildJournalFeed`).

**Decisions.** "Ce que je change" is stored per week in `mid_week_decisions`
([storage](storage-and-backups.md#review-and-goal-tables)), never in `tempsEtPlan` or a weekly
ritual section. Saving also stores the lagging list at that moment (the Wednesday snapshot) so
Sunday can compare before and after. The snapshot is replaced only by a save whose loads all
completed (entries, summary, goals, pulse and objectives, with no remaining `fetchError`; a
cached fallback or a missing key counts as complete), on a day with at least one completed day,
for the week being displayed. A timeout (`MID_WEEK_SNAPSHOT_WAIT_MS`, 2 s), a partial or failed
load, Sunday, or a refresh in flight *preserve* the stored snapshot: it is never erased and never
replaced by a partial one. The editor is disabled until the stored row is read; a failed read
shows an alert with a retry and no editor. Saves are acknowledged (`PersistedTextarea` confirms
the value only when the save resolves), run through one in-order queue per week, and a failure
keeps the draft dirty with a "Décisions non enregistrées" alert and a "Réessayer" button. A save
that fails on unmount is remembered in memory and restored on the next visit of that week; that
memory is lost if the app quits first.

**On `/semaine`.** A read-only "Décisions de mi-semaine" card shows the decisions text, the date
decided, and, when a snapshot exists, one before/after line per snapshot signal. The before side
is labelled with the snapshot's own `asOfDate`; the after side is the week's final figures
(labelled "à ce jour" for the current week). Only fully covered signals claim "rattrapé"; a
signal without full coverage carries a "sur N / M jours renseignés" caveat and a neutral marker.
Decisions are not part of the weekly synthesis snapshot, so they do not change its `inputHash`.
A decisions save that failed while its `/mi-semaine` editor was gone stays in memory (lost on quit); the card for that week shows the unsaved text with an alert and a retry. The card keys its read on the normalized Sunday, so a mid-week date in the picker still finds that week's row.

**AI steering.** Below the lagging list the page shows a display-only coach panel
(`mid_week_steering`, see [AI settings and privacy](ai-settings-and-privacy.md#mid-week-steering-mid_week_steering)).
It never runs on Sunday, and every action must reference a lagging or at-risk signal.

**Difference from `/semaine`.** The mid-week page and the card load the seven decorated daily
entries (`loadDecoratedWeekEntries`); a day with no entry row stays undecorated and counts as
"no data", which differs slightly from `computeWeeklyReviewSummary`.

### RescueTime snapshot cache

Successful RescueTime pulls are cached in `rescuetime_snapshot_cache` (migration 35), keyed
by `(week_start_date, kind, credential_fingerprint)` with kinds `goals`, `pulse` and
`objective_seconds`. The fingerprint is the first 16 hex characters of a SHA-256 of the
trimmed API key (`rescueTimeCredentialFingerprint`); the key itself is never stored.

- **Writes** happen only after a successful pull, each in its own `try/catch`, so a
  cache-write failure never fails the pull. `goals` is written even for an empty list.
  `goals` stores the items without `achievement`; it is recomputed on read with
  `scoreMoreGoal` / `scoreLessGoal`. `pulse` stores `{ pulse }`, where `null` and `0` are
  distinct from "no row". `objective_seconds` is a map `objectiveId -> { seconds, fetchedAt }`
  updated through the atomic `mergeRescueTimeObjectiveSecondsCache` (one `runExclusive` in
  SQLite, one synchronous step in memory). Retained ids keep their own `fetchedAt`.
- **Reads** happen only when a key is configured and the live pull failed, using the
  fingerprint of the *current* key: the failure fallback re-reads settings and skips the cache
  when the key was removed or changed during the pull. Writes use the fingerprint captured at
  the start of the call, so a late pull for an old key lands under the old fingerprint and is
  never served for a new key. Removing the key shows the missing-key state, never cached
  numbers. An unparseable payload counts as no
  cache and the previous `fetchError` behavior applies.
- A snapshot served from the cache carries `cachedAt` (the entry's `fetchedAt`; for standing
  objectives, the oldest `fetchedAt` among the reused values) and no `fetchError`, unless an
  objective has no cached value. `/semaine` then shows the cached notice and the
  `Cache RescueTime` source label. The goals list and the standing objectives list render even
  when `fetchError` is set. Cached values still feed the score axes and the AI snapshot
  inputs, which keeps the AI `inputHash` stable during an outage.
- **Freshness window (opt-in).** `computeGoalsSnapshot`, `computeProductivityPulse` and
  `computeWeeklyObjectivesSnapshot` accept `{ maxAgeMs }`. When `maxAgeMs > 0`, a key is
  configured and the entry for the current fingerprint is younger than `maxAgeMs`, the cached
  snapshot is returned with `cachedAt` and no network call is made. For objectives every
  active time objective must have a fresh value. Without the option, behavior is unchanged:
  `/semaine` pulls live every time.
- Changing the key in Settings prunes entries with a different fingerprint
  (`pruneRescueTimeSnapshotCache`, swallowed on failure). This is housekeeping only.
- The browser preview cache is in-memory only.

### RescueTime Goals (weekly score axis)

The `/semaine` screen loads **enabled RescueTime Goals** and a **productivity pulse**
from the Analytic Data API for the selected Sunday–Saturday week. These scores feed
the optional RescueTime axes above. They are not part of the repository weekly summary,
but each successful pull is cached (see [Snapshot cache](#rescuetime-snapshot-cache)).

On `/semaine`, each enabled goal appears on **one compact line**: the goal name,
actual / weekly target hours with **≥** (more time) or **≤** (less time), and the
achievement as a percent. The schedule label is not shown on that line.

Each goal is worth at most **1 point**:

| Direction | Achievement |
|---|---|
| More time | `min(actualHours / weeklyTargetHours, 1)` |
| Less time | `1` when under the weekly cap; otherwise `weeklyTargetHours / actualHours` |

Weekly target hours come from the goal's daily `amount_seconds` multiplied by the
number of days implied by the goal schedule (`7` for 24x7, `5` for working/weekday
schedules).

```text
score = sum(achievement) / count(goals)
```

When there are no enabled goals, the score displays `—` (null), not `0%`.

### Computer productivity pulse

The weekly pulse uses Analytic Data with `restrict_kind=productivity` (no
`restrict_schedule_id`):

```text
GET anapi/data?format=json&perspective=rank&restrict_kind=productivity
  &restrict_begin={Sunday}&restrict_end={Saturday}
```

RescueTime productivity levels (`-2`..`+2`) are time-weighted:

```text
mean = sum(productivityLevel * seconds) / sum(seconds)
pulse = ((mean + 2) / 4) * 100
```

When there is no tracked computer time (`sum(seconds) === 0`), the pulse is `null`
and excluded from the displayed weekly score. A real `0` pulse is included.

Goals are read-only in TrackDidia — manage them in RescueTime. Configure the API key
under **Paramètres → RescueTime** (stored in SQLite, same as OpenRouter). Time data
comes from the Analytic Data API (`restrict_kind` from the goal's `taxonomy_name`:
overview, category, activity, or productivity) and labeled project times (projects
and clients). Project and client goals count **reviewed** timesheet blocks only:
RescueTime marks unconfirmed autocompletions with `extra.draft: true`, and those
suggestions are excluded so TrackDidia matches Goals and default Timesheets reports.
RescueTime's overview taxonomy advertises `search_name: "category"`;
TrackDidia prefers `taxonomy_name` so overview goals such as Personal match overview
rank data, not subcategory rows.

Schedule windows such as “Evening family time” are not filtered yet; v1 uses full-week
totals with a documented approximation.

### Weekly coach synthesis

On `/semaine` and `/mois` the coach card sits below the ritual, so its drafts come after you
have written; its "Accepter" buttons are secondary.

Opening `/semaine` triggers the `weekly_synthesis` AI surface for the selected week
(Sunday start). The coach panel shows a headline, score explanation, strongest/weakest
axes, and accept-step proposals:

- section note drafts for the eight ritual blocks;
- up to five suggested standing objectives for next week;
- GTD actions (`schedule`, `defer`, `delegate`, `drop`) on **active** tasks only.

Synthesis loading and acceptance are **week-scoped**: changing the selected week
invalidates in-flight loads, hides mismatched results, and rejects accept/dismiss when
the proposal message `scopeKey` does not match the displayed week.

Accepting a section draft **persists the note** on the weekly review immediately (the
textarea is also prefilled). A Dimanche draft accepted while reviewing a past
week is written on the following week, and reopening that stored week shows the
note even if it is also past. Accepting an objective creates a row in `weekly_objectives` that
starts the Sunday after the reviewed week, via an idempotent atomic accept.
Because the model only sees titles, a synthesis run with RescueTime configured also sends
`rescueTimeVocabulary` (the 30 most-used categories and 60 most-used activities over the four
weeks ending with the reviewed week; `metrics_and_structure` scope and above) and the prompt
requires `rescuetimeThing` to be copied from it. When proposals are created, a `category` /
`activity` time objective whose name matches (case/whitespace-insensitive) is snapped to the
canonical spelling; one that does not match is stored as a `manual` objective, since an invented
name would read 0 h forever. If the vocabulary could not be loaded, proposals are kept unchecked.
RescueTime **goals** are already scored and listed in the review, so a `time` objective proposal
about the same subject (its RescueTime name appears in a goal title, or a goal's subject appears
in its title) is dropped as a duplicate; the prompt tells the coach the same.
Stored syntheses are not rewritten, and existing objectives are never edited. GTD
accepts are atomic and skip terminal tasks.

Once a week has a stored `ok` result, opening `/semaine` only shows it; a new assessment
needs an explicit **Régénérer** / **« Demander au coach »**. Successful AI results
(`status = ok`) cache on `(surface, weekStartDate, input_hash)`.
`skipped` rows cache while AI is off. `fallback` and `error` rows are retryable and
are not treated as sticky cache hits when AI is configured. When a new generation fails
but an earlier `ok` synthesis for the week still parses, the review reuses that
last-good coach output (see [AI settings](ai-settings-and-privacy.md#weekly-synthesis-weekly_synthesis)).
Regenerating always appends a new message episode.

When AI is off, the local deterministic brief still renders from weekly insight findings.

### Monthly coach synthesis

Opening `/mois` triggers the `monthly_synthesis` AI surface for the selected month.
The coach panel shows a headline, a week-pattern read, and accept-step proposals:

- section note drafts for the ten ritual blocks;
- `goal_evaluation` rows that write an `AnnualGoalEvaluation` for the month when accepted.

Synthesis loading and acceptance are **month-scoped**: changing the selected month
invalidates in-flight loads, hides mismatched results, and rejects accept/dismiss when
the proposal message `scopeKey` does not match the displayed month.

Accepting a section draft **persists the note** on the monthly review immediately (the
textarea is also prefilled). Accepting a `goal_evaluation`
for a goal that no longer exists dismisses the proposal with a short notice. Results are
cached in `ai_messages` keyed by `(surface, monthKey, input_hash)`. Once a month has a
stored `ok` result, reopening `/mois` only shows it; a new assessment needs an explicit
**Régénérer** / **« Demander au coach »**.

### Annual goal pacing

Each goal card shows its own pace in one line ("Dans les clous" or "Hors rythme" plus the
gap, two lines at most); the coach's full reading sits below the goal list.

Opening `/objectifs-annuels` triggers the S4 `goal_pacing` surface for the selected year
when the year is between 2000 and 2100 and the evaluation month is a valid `YYYY-MM`
value. Changing the year clears the pacing panel until the new year's result loads.
The panel is **informational only** — no accept-step. Only `active` goals are sent to
the AI payload; `paused` and `abandoned` goals do not generate coaching.

The pacing expectation is per measurement type (`computeAnnualGoalExpectedRatio`):

- **numeric / cumulative** — the year-to-date fraction elapsed (from
  `computeYearProgressFraction`), or, when the goal has a `deadline`, the fraction
  elapsed from January 1 to the deadline instead.
- **recurring** — always `1`. Adherence is expected to be 100% from week one; it is
  never graded against how much of the calendar year has passed.
- **binary** — the deadline/year fraction compared against the *milestone* completion
  ratio, when the goal has milestones. Without milestones there is nothing to
  interpolate between "not done" and "done", so no percentage is manufactured: the
  expectation is `null` and the goal is only reported off-pace once its deadline (if
  any) has passed and it is still not achieved.

Goals marked on pace use the same tolerance as `ANNUAL_GOAL_PACE_TOLERANCE` (0.1);
local fallback risk levels align with that band so on-pace goals are never labeled
medium risk. A brand-new recurring goal with `periodsElapsed === 0` is a special case
of this: `onPace` is `true` (nothing has been due yet), and the local fallback's
`riskLevelFor` reports `"low"` to match, so the card never shows a contradictory
"on pace" / "medium risk" pairing.

Results are cached in `ai_messages` keyed by `(surface, year, input_hash)`; the prompt
version (`goal_pacing.v2`) changed when per-type measurement fields were added, so any
cached v1 result is never reused against the new payload shape. This applies to the
page-load fast path too: `loadLatestGoalPacing` (`src/lib/ai/goal-pacing-loader.ts`)
hydrates the newest `ok` row by `(surface, scopeKey, status)` only, so it separately
rejects a stored row whose `promptVersion` does not match the current prompt version,
falling through to a fresh `runPacing` instead of rendering a stale-shaped result.

## Monthly review (`/mois`)

### Calendar model

Monthly reviews use a `YYYY-MM` key and the calendar month's first/last day.
The Today screen prompts on the first Saturday of a month and links to the
previous month via `?month=`. The Monthly screen initially selects that previous
month on the first Saturday; otherwise it selects the current month. A
`?month=YYYY-MM` query opens that month on load.

The month field (here and in the annual-goals evaluation month) is `MonthInput`
(`src/components/MonthInput.tsx`): the macOS web view that hosts the desktop app does not
support `<input type="month">` and shows a plain text box, so a half-typed value is never
reported (only a complete `YYYY-MM` with month 01-12 is), it falls back to the last good month
on blur, and previous/next buttons step one month.

Reading those notes together with daily and weekly journals lives on
[`/journal`](daily-routines.md#journal). `/mois` remains the editor.

Weeks are included when their Sunday start is on or before the month end, beginning
with the Sunday containing the first day. Therefore a month covers four to six
Sunday-start weeks, including boundary weeks.

### Stored review

`MonthlyReview` stores:

- month key/start/end;
- `draft` or `closed` status;
- ten note fields;
- ten completion booleans;
- update timestamp.

The sections are:

1. Bilan
2. Journaux
3. Finances
4. Temps
5. Progression des objectifs
6. Mission et objectifs
7. Nettoyage des listes
8. Calendrier
9. Gros projets
10. Développement personnel

### Monthly summary

Daily aggregates use only saved entries whose date is inside the selected month.
Unlike weekly summaries, missing dates are not synthesized for the monthly daily
average.

The summary reports:

- days tracked;
- overlapping weeks covered;
- closed weekly reviews;
- sleep average over non-null values;
- TRC true days / tracked days;
- total screen minutes;
- total Pomodoris;
- average daily discipline;
- completed / added tasks;
- average weekly score across every overlapping week summary;
- per-week review status and number of non-empty note sections.

Because overlapping weekly summaries synthesize missing days, `weeklyScoreAverage`
may include boundary days and empty days outside the month. This is current behavior.

The screen also loads annual goal snapshots for the selected year and displays a
per-measurement-type readout for each goal (achieved/milestones for binary,
current/target/month for numeric, running total for cumulative, this-period/adherence/
streak for recurring) alongside the month's evaluation. This is a read-only summary
with its own JSX and `reviews` locale keys — it does not reuse the editable
`AnnualGoalFields` form from `/objectifs-annuels` (that component only makes sense for
an editable card), but its cumulative/recurring readouts are interpolated through the
same `t(...)` value-and-fallback shape as the `/objectifs-annuels` card so the two
pages report identical numbers for identical goal data. Coverage for all four
measurement types lives in `src/pages/MonthlyReviewPage.test.tsx`.

## Trends

`/semaine` and `/mois` show four single-line charts over the eight weeks ending with the
period: average sleep quality, screen time per recorded day, pomodoros per week and share of
principles kept (`buildTrends` in `src/domain/trends.ts`). A week with nothing recorded is a
gap, not a zero. Values are on hover and in a table for screen readers.

## Leaving a ritual step

A step's link to another page (Inbox, Projects, History…) keeps the review address. Until a
review page is opened again, or the bar is closed, a "Retour à la revue" bar sits above the
content (`ReturnToReviewBar`).

## Yearly review (`/annee`)

In January the page reviews the year just ended, the rest of the time the current one. It
shows days tracked and closed, tasks completed, pomodoros, running time and the share of
answered principles that were kept (`buildYearSummary` in `src/domain/year-review.ts`).
Below the figures, "L'année en une image" draws one square per day, darker when more
principles were kept; a recorded day opens in the history (`YearGrid`).
Each annual goal gets a status (keep, achieved, paused, let go), saved immediately. One
intention for the following year is stored in `AppSettings.yearIntentions`, keyed by that
year, and follows the personal profile across devices.

## Annual goals (`/objectifs-annuels`)

Once a goal exists, the new-goal form opens from a "Nouvel objectif" button instead of always
sitting above the list.

### Goal model

An annual goal contains:

- title and description;
- dimension: physical, spiritual, social, intellectual, or global;
- `measurementType`: `binary`, `numeric`, `cumulative`, or `recurring` (defaults to
  `numeric`);
- `status`: `active`, `paused`, `achieved`, or `abandoned` (defaults to `active`);
  for a **binary** goal, `status === "achieved"` *is* the achievement flag — there is
  no separate boolean, so there is exactly one source of truth;
- optional `deadline` (local `YYYY-MM-DD`) that narrows the pacing expectation when
  set, for any measurement type;
- optional numeric target and unit;
- optional automatic source ID;
- optional manual current value;
- `startingValue` and `direction` (numeric only) — see below;
- `cadenceTarget`, `cadencePeriod` (`week` or `month`, defaults to `week`), and an
  optional `principleKey` binding (recurring only);
- `progressLog`: a `{ periodKey: amount }` map shared by cumulative and recurring
  goals — `YYYY-MM` keys for cumulative and month-cadence recurring goals, Sunday
  week-start `YYYY-MM-DD` keys for week-cadence recurring goals;
- `milestones`: an ordered checklist (`id`, `title`, `completedAt`, `sortOrder`)
  available to **any** measurement type — a binary "get a new job" goal keeps binary
  measurement and carries `CV ready → applications → interviews → offer` as
  milestones rather than becoming a fifth type;
- monthly evaluations keyed by `YYYY-MM`;
- created/updated timestamps.

**`sourceId`/`manualCurrentValue` scoping** — `sourceId` only drives **numeric** and
**cumulative** goals; the source selector is hidden in the UI for binary and recurring
goals, and any legacy value is ignored for those types. `manualCurrentValue` is only
read by **numeric** goals; for cumulative goals the progress log supersedes it.

Every goal created before these fields existed backfills to `measurementType:
"numeric"` with `startingValue: null`, which reproduces the pre-existing
`currentValue / targetValue` math exactly (see Progress below).

**Switching measurement type clears the other types' fields.** Changing the
measurement-type select on `/objectifs-annuels` runs
`resetAnnualGoalMeasurementFields` (`src/domain/annual-goals.ts`), which nulls out the
fields that belong only to the type being left (e.g. switching a numeric goal to
binary clears `sourceId`, `startingValue`, `direction`, `manualCurrentValue`,
`targetValue`, and `unit`) so stale cross-type data cannot linger invisibly, resurface
if the user switches back, or leak into the AI goal-pacing payload. `title`,
`dimension`, `description`, `status`, `deadline`, and `milestones` are cross-cutting
and are never touched by this reset. `progressLog` is cleared when switching to
`binary` or `numeric` (neither type reads it); cumulative and recurring intentionally
keep it as-is when switching between each other, since stale entries are simply
ignored by the other type's key format.

Each goal card buffers field edits in local `draft` state until "Enregistrer" is
clicked (see `AnnualGoalFields`/`AnnualGoalCard` in `AnnualGoalsPage.tsx`). Milestone
and cumulative/recurring log actions on the same card build their patch off that same
`draft` — not the (possibly stale) saved goal — so checking off a milestone or logging
a period never silently discards an unsaved field edit in progress on the card. The same
holds across cards: saving or deleting one goal reloads the list, but a card resets its
draft only when its own goal actually changed (compared by content), so an unsaved edit on
another card survives.

Deleting a goal, like deleting a standing weekly objective, hides it at once and offers
"Annuler" for 6 seconds; the hard delete in the local database happens when that window
ends (or the app is hidden or closed), so an undone goal keeps its history.
Deleting a goal is a hard delete in the current local database once written. The goals list on
`/objectifs-annuels` defaults to showing only `active` goals, with a toggle to show
every status.

### Progress

Progress math is per measurement type (`computeAnnualGoalMeasurement`,
`src/domain/annual-goal-measurement.ts`):

**Binary** — `currentValue`/`progressRatio` are `1` when `status === "achieved"`,
else `0`. Milestone completion is reported separately as `milestoneProgressRatio` and
is never folded into `progressRatio`: a binary goal is not "60% done" because 3 of 5
milestones are ticked.

**Numeric** —

```text
startingValue set and startingValue !== targetValue:
  progressRatio = (currentValue - startingValue) / (targetValue - startingValue)
  floored at 0, uncapped above 1

startingValue null (or startingValue === targetValue), direction "increase" (default):
  progressRatio = currentValue / targetValue      # byte-identical to the legacy formula
startingValue null (or startingValue === targetValue), direction "decrease":
  progressRatio = targetValue / currentValue      # e.g. a screen-time goal reads correctly
```

`direction` is explicit when set; otherwise it is inferred as `decrease` when
`targetValue < startingValue`, else `increase`. The ratio is `null` when the target or
current value is absent, or non-positive where required by the formula above.

The no-baseline `decrease` fallback (`targetValue / currentValue`) is undefined at
`targetValue === 0` (a "reduce X to 0" goal, e.g. "0 cigarettes/day", with no
`startingValue` set). That case is handled explicitly instead: `progressRatio` is `1`
once `currentValue <= 0` (goal achieved), else `null` (no honest percentage can be
stated without a baseline to interpolate from) — never `0`, which would misreport an
in-progress goal as having made no progress at all.

**Cumulative** — `currentValue` is the source's value when `sourceId` is set, else the
sum of `progressLog` entries whose month key falls in the selected year.
`progressRatio = currentValue / targetValue`. The 12-month `monthlyProgress` row is a
**running total** (month *N* = sum of increments through month *N*), including for
source-backed goals whose registry source normally reports each month independently
(e.g. `daily_pomodoris_sum`). This is the first time manual (no-`sourceId`) goals
populate the 12-month row at all.

**Recurring** — never "finished"; the goal is measured by adherence to a cadence
(e.g. "≥3×/week") rather than a target total:

- Period keys are enumerated for the whole year: all Sunday week-starts overlapping
  the year for `cadencePeriod: "week"`, or the 12 month keys for `"month"`.
- Per-period count is `progressLog[periodKey]` when present; else, when
  `principleKey` is set, the number of `true` days for that principle inside the
  period; else the period is "not logged".
- A period is *met* when its count is `>= cadenceTarget` (a `null` or non-positive
  `cadenceTarget` means no period can ever be met).
- `periodsElapsed` counts periods whose end date is on or before the reference date,
  **excluding** the in-progress current period. `adherenceRatio = periodsMet /
  periodsElapsed` (`null` when nothing has elapsed yet); `progressRatio =
  adherenceRatio`. This denominator is "elapsed periods", the recurring analogue of
  `computePrincipleRate`'s "all saved entries" denominator below — a missed week counts
  against you, unlike the answered-only denominator used by `rate28d` in
  [`src/domain/insights/streaks.ts`](../src/domain/insights/streaks.ts).
- `currentStreak` counts consecutive met periods back from the most recent elapsed
  period, **skipping a trailing unlogged period** rather than breaking on it — this
  mirrors `StreakFinding.currentStreak`'s "not logged yet" ≠ "failed" semantics. A
  period that was explicitly logged as a miss still breaks the streak, even if it is
  trailing.
- The in-progress period is exposed separately as `currentPeriodKey`/
  `currentPeriodCount` (e.g. for a "This week: 3/3" readout) and is not counted in
  `periodsElapsed`.

### Automatic source registry

| Source ID | Current/month calculation |
|---|---|
| `weekly_sleep_average` | Mean weekly sleep average |
| `weekly_respect_trc` | Mean weekly TRC percentage |
| `weekly_weekly_score` | Mean weekly score converted to percent |
| `weekly_discipline` | Mean weekly discipline percent |
| `weekly_tasks_completion_rate` | Mean weekly task completion percent |
| `daily_depense_calorique_avg` | Mean daily calorie expenditure |
| `daily_qualite_sommeil_avg` | Mean daily sleep quality |
| `daily_temps_ecran_avg` | Mean daily phone screen minutes |
| `daily_pomodoris_sum` | Sum of daily Pomodoris |
| `daily_pomodoris_avg` | Mean daily Pomodoris |
| `daily_respect_trc_rate` | TRC true entries / saved entries |
| `daily_respect_reveil_rate` | Wake-time true entries / saved entries |
| `daily_priere_du_matin_rate` | Morning-prayer true entries / saved entries |
| `daily_priere_du_soir_rate` | Evening-prayer true entries / saved entries |
| `health_weight_trend` | [Smoothed weight](health-sources.md#trend) in kg at the last weigh-in of the year (up to the date asked) or of the month; shown with one decimal. Read from device-local health data |
| `daily_objectifs_atteints_rate` | Goals-achieved true entries / saved entries |

Daily principle rates use all saved entries in the selected period as the
denominator; `false` and `null` are both not respected.

Weekly sources include a week in a month when its start or end is in that month, or
when it spans the first day. Annual snapshots include weeks whose start or end is in
the selected year.

The annual goals page reads its snapshots when it opens, when the year changes, after its own saves
and when health data changes (`healthRevision`), so a weight that a sync brings after the page opened
shows without leaving it. Only the most recent load is applied.

### Monthly evaluations

Evaluations are qualitative/manual and separate from the automatic progress series:

- numeric score (unbounded by the domain model);
- trend: up, steady, or down;
- notes;
- blockers.

Changing an evaluation rewrites the goal's `evaluations_json` and update timestamp.

## Cross-domain dependencies

```text
Daily metrics/principles
  -> weekly summaries
       -> monthly weekly overview
       -> weekly-sourced annual goals
  -> monthly daily overview
  -> daily-sourced annual goals

Weekly/monthly review notes
  -> ritual history only
  -> do not change numeric goal progress
```

When modifying a formula, update pure domain tests and document whether historical
views will recalculate differently. There are no stored summary snapshots to
preserve the old formula.

## Related documentation

- [Daily routines](daily-routines.md)
- [GTD](gtd.md)
- [Storage and backups](storage-and-backups.md)

## Goal list and goal page

The list shows one line per goal: title, progress, pace and the latest trend noted up to the month
being looked at. The title opens the goal's page (`/objectifs-annuels/:goalId`), which has three
separate folds: "Suivre" (progress, logs, milestones; open), "Évaluer" (the month's score, trend and
notes) and "Définir" (the goal's settings). A new goal opens on its page once created. The chosen
year, month and status toggle are kept when moving between the two.

A goal can be linked to one project ("Définir" → "Projet lié", stored in `goalProjectLinks`).
`/semaine` then lists active linked goals whose project had no completed task and no focus time
that week (`findIdleGoals`).

## Coach drafts

A draft written for one ritual section ("Brouillon du coach") sits folded inside that section,
under its note. Other suggestions stay in the coach card below the ritual.

## Guided ritual mode

The weekly and monthly ritual lists offer "Guide-moi, une étape à la fois": one section at a
time from the first unchecked one, "Fait, continuer" checks it and advances, and "Tout afficher"
returns to the list. Hidden sections stay mounted, so drafts are unaffected. It does not remember
the step across visits (the checkmarks do).
