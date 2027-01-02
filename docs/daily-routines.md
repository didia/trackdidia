# Daily Routines

See also: [changelog](logs/daily-routines.md).

The daily entry is the bridge between personal reflection and automatically derived
work evidence. One row is identified by a local calendar date.

## Daily lifecycle

`DailyStatus` has three states:

```text
not_started -> morning_done -> closed
```

- Completing the morning sets `morning_done`.
- Closing the evening sets `closed`.
- Reopening a day sets `morning_done` when an intention exists, otherwise
  `not_started`.

The status is a workflow marker, not a validation gate: the code does not require
every metric, principle, or note before a transition.

## Today dashboard (`/`)

When the year has a plan, its [commitments of the day](commitments.md#daily-commitments) come first.

The card also takes up to three **priorities** for the day ("Choisir mes priorités"), chosen
from Next Actions; they are listed first and not repeated in the other groups. The choice is
kept on this device (`todayPriorities`) and ignored on any other day. Priorities prepared ahead by
the [assistant](assistant.md) are kept in `upcomingPriorities` and show on their day until you pick
your own.

The first card, "À faire aujourd'hui", lists the work of the day with the normal task rows
(complete with undo, open, Pomodoro): **En retard** (active Next Actions or Scheduled tasks
whose deadline has passed), then **Prévu aujourd'hui** (deadline today, or moved from Scheduled
to Next Actions today, read from the promotion event; `selectTodayTasks`). The main button
follows the day: "Ouvrir le matin" until the morning is done, "Fermer le soir" from 17:00 once
it is, neither after closing. Until a day is closed the summary strip counts answered
principles ("2 / 14 répondus") instead of showing a discipline percentage; this strip is shared
with the morning, evening and history screens.

The Today screen is the daily control center. It:

- opens the morning and evening screens;
- shows completion, discipline, and task-completion summaries;
- displays local or AI morning/evening coaching; the morning `open` pulse runs even
  when today has no journal or movement yet, using yesterday's saved entry
  (especially `tomorrowFocus`) as context — see
  [AI settings and privacy](ai-settings-and-privacy.md#delta-gate-before-any-model-call);
- lists the [weight rewards](health-sources.md#milestones-and-rewards) won and not enjoyed yet, if any;
- optionally shows a "Pasteur IA" verse-of-the-day card (`aiPastorEnabled`, off by
  default) above the coach panel — see
  [AI settings and privacy](ai-settings-and-privacy.md#pasteur-ia-pastor_verse);
- reminds the user about the weekly ritual on Sunday and opens last week's review;
- reminds the user about a mid-week check on Wednesday and links to the `/mi-semaine`
  page (pace, what to catch up, and this week's decisions);
- reminds the user about the previous month's review on the first Saturday and
  opens that month;
- edits `morningIntention` and `nightReflection` in matching persisted textareas
  (450 ms debounce, flush on blur/unmount, same as the other daily screens);
  `useDailyEntry.save` applies updates against the latest in-memory entry and
  serializes persists so overlapping field writes cannot clobber each other;
  those in-page journal saves do not retrigger the coach panel;
- summarizes completed focus sessions and focused time;
- lists tasks added/completed today from the event ledger;
- shows the GTD-derived start/added/completed/remaining counts;
- warns when the app is using temporary browser storage.

The daily entry shown here is decorated once by the repository read with GTD, Pomodoro and
health suggestions (see [architecture](architecture.md#daily-entry-decoration)).

## Morning routine (`/routine-matin`)

The day's intention comes first; "Finaliser hier" (shown only when yesterday is incomplete)
follows it.
The top of Today follows the time: from 11:00, the current task and the next priority; from 18:00,
what was done and a link to close the day (`DayMoment`).

Until a backup folder is chosen, Today lists three setup steps ("Bien démarrer": principles,
backup folder, optional features); "Ne plus afficher" closes it for good.

Today can show one observation from the last 90 days (`findDailyTruths`): the share of the other
principles kept on days with a given principle against days without it. It needs 10 answered days
on each side and a 10-point gap, changes daily, and states no cause.

The quote under the date has a star. A starred quote (`favoriteQuotes`, synced) comes back
three times as often.

Above the intention, "Hier soir, tu as écrit" quotes yesterday's tomorrow-focus when there is
one.

The morning screen captures:

- `morningIntention`;
- today's `qualiteSommeil` (known on waking) and `pushups` (morning count,
  still confirmable at close);
- the morning and anytime principles;
- GTD workload values for tasks at start and tasks added.

Those two metrics remain on the evening screen as well, pre-filled if entered in
the morning, so they can still be corrected before closure.

The intention field saves after a 450 ms debounce and flushes immediately before the
"complete morning" navigation.

When today's `morningIntention` is still empty, loading **today** copies yesterday's
trimmed `tomorrowFocus` into the field. That copy stays in memory until a real save
or morning completion; an existing intention is never overwritten. Historical dates
(including Finaliser hier) do not receive this carry-forward.

Morning/anytime principles shown on the morning screen (`morningPrincipleKeys`):

| Key | UI label |
|---|---|
| `respectReveil` | Respect réveil |
| `priereDuMatin` | Prière du matin |
| `oxytocineDuMatin` | Ocytocine du matin |
| `avoirLuMesPrincipes` | Avoir lu mes principes |
| `ecriture` | Écriture |
| `apprentissage` | Apprentissage |

`managedSolitude` and `respectDeVieCommeJesus` remain available on the evening and
history screens but are not part of the morning anchors list.

Principle values are tri-state: `true`, `false`, or `null` (not answered).

### Finalizing yesterday from the morning screen

The morning screen also renders a `PreviousDayReviewCard` above the intention
section. It targets strictly `addDays(getTodayDate(), -1)` (yesterday), not the
last day with data, and never changes yesterday's `DailyStatus`.

The card shows only what is still missing for yesterday:

- manual metrics where `resolveMetricValue` is `null` (`findMissingMetricKeys`);
  auto-suggested metrics (`tachesDebut/Fin/Ajoutes/Realises`, `pomodoris`) are
  never "missing" since they always resolve from `suggestedMetrics`, and neither is
  a metric that has a [health suggestion](health-sources.md#daily-entry-integration);
- principles still `null` (`findUnansweredPrincipleKeys`); an explicit `false` is
  a real answer and is not re-asked;
- the night reflection, if empty.

The card stays hidden until a daily entry exists for yesterday or earlier, so a first launch
asks nothing about a day before the app was used.

The set of missing fields is frozen on first load of yesterday's entry, so a
field does not disappear mid-edit as soon as the user answers it. The card
reuses `useDailyEntry`, `MetricGrid`, `PrincipleChecklist`, and
`PersistedTextarea` (`debounceMs={0}`) exactly as the other daily screens do,
edited as a local draft like `HistoryPage`.

A single "Enregistrer hier" button saves everything at once:

- yesterday's entry is only saved (`useDailyEntry.save`) if at least one missing
  field actually changed, to avoid creating an empty `daily_entries` row for a
  day that was never opened;
- `AppSettings.previousDayReviewDoneDate` is always set to yesterday's date,
  even when nothing changed, so the card does not resurface for that day.

The card hides itself (renders nothing) when `previousDayReviewDoneDate` already
equals yesterday, while loading, or when nothing is missing (auto-hide). No
SQLite migration was needed for the new settings field: `app_settings` is a
JSON blob merged with `defaultAppSettings()` on read.

## Evening closure (`/fermeture-soir`)

Closing the day shows a recap (tasks done, focus sessions, principles kept, whether each chosen priority was done, the first line of
the reflection and tomorrow's focus) with a way back to Today or to the form.

Principles already answered when the page opens are folded under "Déjà répondu"; the rest are
shown in a compact grid with a progress count. An answer given on the page stays in place.

The evening screen exposes:

- every daily metric;
- all fourteen principles;
- `nightReflection`;
- `tomorrowFocus`;
- up to three priorities for tomorrow, when the year has a [plan](commitments.md#on-screen);
- the transition to `closed`.

The journal fields are debounced and flushed before closure.

The close coach panel auto-loads on page open. A successful (`ok`) close pulse can
render immediately; auto-load then re-runs cache-first with RescueTime skipped so the
input hash stays stable. If journal fields, metrics, or memories already changed
since that pulse, the hash misses and a new model call runs. Edits made while the
page is open do not retrigger auto-load; **Régénérer** is the explicit bypass.
Failed or skipped generations are not reused. Due commitments resolve on open even
when AI is off. The morning routine screen does not host a coach panel; the
morning/open thread lives on Today.

### Prepared evening

With **Préparer mes soirées** on (Settings → Présence, `assistantLoopsEnabled`, off by default), the
page is arranged by `buildEveningPrep` (`src/domain/assistant/evening-prep.ts`), with no model call:

1. **Ce qu'on sait déjà**, folded: metrics and principles that already had a value when the page
   opened, tasks completed today and the focus session count. Everything stays editable.
2. **Ce qui manque**: the metrics and principles still without a value.
3. The questions and proposals an assistant left for the day, then **Ce qui reste ouvert**: tasks
   picked, due today or worked on and not finished, late tasks, and the Inbox count.
4. **Temps de la journée**, with the sure blocks ready to confirm
   ([time allocation](time-allocation.md#from-the-evening)).
5. The reflection and tomorrow's focus, then **Clôturer la journée**.

A button under the empty focus offers what tomorrow could start with: tomorrow's first pick, else a
task due or scheduled tomorrow, else an unfinished or late one. Nothing is written without the tap.
After days of work without a closed one, the page shrinks to one line and one question
([coming back after a break](assistant.md#coming-back-after-a-break)).

Off, the page is the one described above.

**Suggested answers.** Where the app can know, an unanswered principle says what it would answer and
why, and highlights that button (`principleEvidence`, `src/domain/assistant/principle-evidence.ts`):

| Principle | Suggested from |
|---|---|
| Rétro journalier, Écriture | The evening reflection is written |
| Objectifs atteints | The day's priorities: yes only when every one that was not cancelled is completed |
| Respect réveil | The end of the night's sleep from a [health source](health-sources.md), against **Heure de réveil visée** (Settings → Présence, `wakeTimeTarget`, empty by default, device-local) |

Nothing is stored until you tap, so the discipline score ignores suggestions. Principles about faith,
family or your relationship never get one, and neither does a principle you renamed: it may now
mean something else.

Evening-specific principles include daily retro, quality time with children, evening
prayer, attention to spouse, TRC, and goals achieved. Anytime and morning principles
remain editable so the full day can be corrected before closure.

## Day plan

Today shows **Plan de la journée** (`DayPlanCard`): the day's work placed into the time that is free.
The engine is pure (`buildDayPlan`, `src/domain/day-plan.ts`; `loadDayPlan` in `src/lib/day-plan.ts`
reads what it needs).

- **What is planned:** today's priorities, then what is late, then what is due or scheduled today.
  Next Actions are not picked for you. The task of the running Pomodoro comes first.
- **How long:** the task's [estimated duration](gtd.md), else the suggestion from the project's focus
  time, else 30 minutes. A guess is shown as "environ". Focus time already spent is taken off (today's
  only for a recurring task), down to 10 minutes while the task stays open.
- **Where:** your work hours (Settings → Plan de la journée; Monday to Friday, 09:00–17:00 by
  default), from now on for today, minus the [busy times](calendar-sync.md#busy-times-reading) when
  connected. A task is never cut in two, and 10 minutes separate two tasks.
- **A quarter of the free time stays free.** What does not fit is listed with why. Once the work
  hours are over, or if the end is not after the start, the card is hidden.
- **Démarrer** starts a Pomodoro on the task. No calendar event is created and nothing is stored.

The assistant may propose an order with `propose_day_plan` through the [bridge](assistant.md). The app
reads busy times again, checks the order with your priorities added, and refuses a plan that does not
fit (or, with busy times connected, one for a day past the 14 that are read). The client learns which
tasks do not fit, never a clock time. An accepted plan is journalled (undo as for priorities) and shown
with its reason; priorities, late and due tasks it left out follow it on the card. Today's plan and one
made for a day to come are kept apart. A scheduled run proposes instead of writing over a plan you
already have for that day.

With scheduled routines on, the job installed and the bridge listening, the app asks for this
`morning_run` the first time it is looked at on a worked day with no plan yet, between 04:00 and 14:00
(`useMorningRun`), not at a fixed hour. A run that could not start is asked once more, 15 minutes later
at the earliest.

## Metrics

| Key | Label | Unit / bounds |
|---|---|---|
| `course` | Course | minutes, min 0 |
| `marche` | Marche | steps, min 0 |
| `depenseCalorique` | Dépense calorique | kcal, min 0 |
| `pushups` | Pushups | repetitions, min 0 |
| `qualiteSommeil` | Qualité du sommeil | 0-100 |
| `tempsEcranTelephone` | Temps d'écran téléphone | minutes, min 0 |
| `pomodoris` | Pomodoris | sessions, min 0 |
| `tachesDebut` | Tâches début | count, min 0 |
| `tachesFin` | Tâches fin | count, min 0 |
| `tachesAjoutes` | Tâches ajoutées | count, min 0 |
| `tachesRealises` | Tâches réalisées | count, min 0 |

The last four metrics and `pomodoris` can be suggested automatically. With a connected
health source, `marche`, `depenseCalorique` and `qualiteSommeil` can be suggested too, with
their source shown under the field (see
[health sources](health-sources.md#daily-entry-integration)). Explicit values are stored in
`metrics`; automatic values are attached as `suggestedMetrics` during reads and are not
stored in `daily_entries`.

Resolution rule:

```text
explicit metric ?? suggested metric ?? null
```

This lets the user override an engine-derived number without losing the source
suggestion behavior for other days.

## All principles

There are fourteen equally weighted principles:

1. Prière du matin
2. Ocytocine du matin
3. Avoir lu mes principes
4. Écriture
5. Apprentissage
6. Managed solitude
7. Aucune violation de mes principes
8. Rétro journalier
9. Temps de qualité avec enfants
10. Prière du soir
11. Attention à mon épouse
12. Respect TRC
13. Respect réveil
14. Objectifs atteints

## Daily calculations

### Discipline

```text
true principles / 14
```

`false` and unanswered principles both contribute zero to the numerator. A principle marked "Sans objet"
(offered only for those a [year plan](commitments.md#daily-commitments) reads) leaves the denominator and counts as answered.

### Entry completion

Completion is the fraction of answered/filled fields across:

- 11 explicit metrics;
- 14 answered principles (`true` or `false`);
- 3 non-empty notes.

There are 28 fields in total. A suggested metric does not count as an explicitly
completed metric because the calculation reads `entry.metrics`.

### Task completion indicator

The daily dashboard's task-completion calculation is a pacing indicator:

```text
totalAtRisk = tasksAtStart + tasksAdded
expectedPerDay = totalAtRisk / remainingDaysInSundayToSaturdayWeek
taskCompletion = tasksCompleted / expectedPerDay
```

It may exceed 100%. When no tasks are at risk, it is zero.

See [GTD](gtd.md) for how the four source counts are computed.

## History (`/historique`)

Both Today and History offer **Remplir ma journée** for the day shown, which opens
[time allocation](time-allocation.md) for that date.

History shows up to 90 saved entries as a calendar (a column per weekday), each day coloured by
the share of answered principles that were kept. The user can:

- select an existing day;
- create/load an unsaved date;
- edit all three notes, metrics, and principles;
- save changes;
- reopen a day;
- mark a day closed.

Notes save when their field loses focus. Metric, principle and status edits save
600 ms after the last change, and always before another day is opened or the page is
left, so switching days cannot drop them. The explicit save action flushes at once. A
`?date=YYYY-MM-DD` query opens that day on load.

## Retrospective tick

Writing a night reflection sets "Rétro journalier" to Oui when it has no answer yet
(`updateNote`). An answer already given, Non included, is kept.

## Editing the principles and metrics

`/principes` ("Modifier les principes", "Modifier les mesures") adds, renames, reorders and stops
tracking principles and metrics, one list per year (`yearLists`, synced; at least one item of each
stays). The year picker offers this year and the next. A year without its own list follows the
closest earlier one; years before the first list use the built-in items (with the older
`principles` setting applied). Scores and checklists for a date use that date's year, so changing
one year leaves earlier years as they were and recalculates the edited year's days.

Keys and past answers never change. An added item has a `custom_` key, no helper text and no
calculated suggestion; a day saved before it existed reads as unanswered. Added principles are
scored like the built-in ones, but the morning screen and the coach's verse catalog only know the
built-in keys. Names shown are this year's. Removing a built-in metric only hides it: formulas
that read its stored values still do.

Unchecking a principle does not stop a [commitment](commitments.md#daily-commitments) from asking
it: the commitments card reads the plan's `keys` and `implies` whether or not the principle is
tracked. Under each principle that a commitment of the edited year's plan reads, the editor names
those commitments and says so. Adding a replacement principle therefore asks the same thing twice:
the question stops only when the commitment stops reading the old one, which `/plan` cannot edit,
only [another import of the plan](commitments.md#plan-file). The note changes no answer or score.

## Trends beside each item

Every metric and principle field shows its last 14 days, ending on the day being edited
(`RecentTrend`): a line for a metric, one mark per day for a principle. It appears once two days have
a value, and the answer on screen counts at once.

## Journal

The journal is one area with one sidebar entry. Tabs at the top switch between the reading view
(`/journal`, "Lecture") and the day view (`/historique`, "Jour par jour"); the entry stays
highlighted on both. Both show the calendar: in the reading view, choosing a day opens it in the
day view.

The Journal screen (`/journal`) is a read-only timeline of authored notes across
daily, weekly, and monthly records. Each card is one period (a calendar day, a
Sunday-Saturday week, or a calendar month) and shows only non-empty note fields.
Metrics, principles, and ritual checklists stay on their own screens. Daily rows
come from `listDailyEntriesInRange`, which decorates like every other daily read
(pure; no recurrence, promotion, carryover, or Pomodoro writes), though the
timeline only displays the note fields.

When the same date a year earlier has a night reflection or morning intention, an
"Il y a un an, tu écrivais" card shows it above the filters.

Filters:

- search: a word or name searches all journal text whatever the period, ignoring accents
  and case, and keeps only the matching fields;
- period: Récentes (default, the last 60 days through this week), Cette semaine, Semaine dernière, Ce mois-ci, Le mois dernier,
  or an inclusive custom start/end;
- kind: Tous (default), Quotidien, Hebdomadaire, or Mensuel;
- sort: Plus récent d'abord (default) or Plus ancien d'abord.

Weeks run Sunday through Saturday. A weekly or monthly review is included when its
calendar span overlaps the selected date range. Empty or whitespace-only notes are
omitted. An incomplete custom range (missing start or end) shows a prompt to choose
both dates instead of falling back to another period. Sort uses the period calendar
date (`date`, `weekStartDate`, or `monthStartDate`), not `updatedAt`. Same-date ties
are daily, then weekly, then monthly for Plus ancien d'abord, and the reverse for
Plus récent d'abord. After the first load, filter changes keep the hero and filter
controls mounted and show loading inside the entries card.

The page follows `calendarDay` from `AppProvider`, so a local-day boundary reloads
the default Cette semaine / Ce mois-ci windows.

Opening a card follows a query-string deep link:

- daily → `/historique?date=YYYY-MM-DD`
- weekly → `/semaine?date=YYYY-MM-DD` (any day in the week, normalized to Sunday)
- monthly → `/mois?month=YYYY-MM`

`/historique`, `/semaine`, and `/mois` remain the editors. See
[Reviews and goals](reviews-and-goals.md) for weekly and monthly ritual notes.

## Creation and persistence

Loading an absent date creates an in-memory empty entry for display. The row becomes
durable only after a save/transition. Every saved entry gets an updated ISO
timestamp. When loading **today** with an empty `morningIntention`, the hook copies
the previous day's trimmed `tomorrowFocus` into it in memory only, without advancing
`updatedAt`; a later save is what persists the carried text. An existing intention
is left unchanged. Non-today dates never receive this carry-forward.

When loading today's entry, the hook also:

- asks the repository to generate relationship tasks;
- reads the already-decorated entry from the repository (an empty entry for a day
  with no row is decorated with the same suggestions in the hook);
- reads task statistics and completed focus sessions for display (pure reads).

Today's coach snapshot builders receive the hook's effective in-memory entry (including
a carried intention), so auto-load and Régénérer reason from the same text shown on
screen.

Saves accept either a full entry or an updater `(current) => next`. The updater is
applied immediately to the hook's current entry, then persists run one at a time
and always write that latest snapshot. Evening closure (`nightReflection` +
`tomorrowFocus`) uses the same hook, so overlapping journal writes on that screen
are covered by the same queue.

Saves are field-level. A screen keeps the version it last read or wrote and sends only the status,
notes, metrics and principle checks that changed since (`src/domain/field-patch.ts`,
`patchDailyEntry`, which reads, merges and writes in one transaction). A value written by someone
else while the page is open therefore survives a save of another field; in the same field, what you
typed wins. The open page shows the other value at its next load. Accepting a coach draft writes only
that note, after any save that had failed.

## Consumers

Daily entries feed:

- Today summaries and coach prompts;
- weekly day cards and aggregates;
- monthly aggregates;
- annual goal source calculations.

Changes to metric/principle keys must therefore update definitions, empty values,
row serialization compatibility, tests, and every downstream formula that uses the
key.

## Related documentation

- [Reviews and goals](reviews-and-goals.md)
- [GTD](gtd.md)
- [Recurrences and Pomodoro](recurrences-and-pomodoro.md)
- [AI, settings, and privacy](ai-settings-and-privacy.md)

## Principles (`/principes`)

Each principle over the last 28 days as one square per day (kept, missed, unanswered) with
"n sur m jours répondus". Read-only; personal profile.
