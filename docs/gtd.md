# GTD Workspace

See also: [changelog](logs/gtd.md).

TrackDidia implements a local GTD workspace around one task model, separate context
and project records, and an event ledger used for daily statistics.

## Buckets and routes

| Bucket | Route | Meaning |
|---|---|---|
| `inbox` | `/inbox` | Unclarified capture |
| `next_action` | `/next-actions` | Executable work |
| `scheduled` | `/scheduled` | Work assigned a local date/time |
| `waiting_for` | `/waiting-for` | Depends on an external response/action |
| `someday_maybe` | `/someday-maybe` | Deferred possibility |
| `reference` | `/references` | Non-actionable material |
| `planned` | `/projects` (per-project group only) | Project-only ordered queue; not a route/global bucket |

Screens render task lists through `GtdTaskList`
(`src/components/gtd/GtdTaskList.tsx`), which wires each `GtdTaskCard` to the
page's own `useGtdWorkspace()` result via a `workspace` prop (so every action
reloads the state the page shows). The Inbox, Waiting For, Someday/Maybe, and
References routes are thin wrappers around `BucketTaskListPage`
(`src/components/gtd/BucketTaskListPage.tsx`), configured by bucket, i18n prefix,
and optional quick-add, context filter, and page size (Inbox loads 40 at a time).
Bucket label i18n keys live only in
`src/lib/gtd/labels.ts`. The shared `GtdTaskCard` can edit title, notes, bucket, project, contexts, scheduled
date/time, and deadline. It can also complete or cancel the task. The collapsed
summary reads the persisted task (not unsaved editor draft): bucket, then the
assigned project title when present, then context names, joined with ` • `. A
task with no stored contexts inherits its project's contexts for that label.
`Sans contexte` appears only when the task has no stored contexts and its
project, if any, also has none. Nested task cards on the Projects screen omit
the project title because the enclosing project card already shows it.
Recurring instances restrict the bucket to Next Actions or Scheduled and can
apply eligible edits to one occurrence or the full local series. Project
assignment selectors on
the task card and recurrence editor suggest active projects only. A currently
assigned project that is on hold, completed, or cancelled stays in that one
dropdown until the assignment changes, labeled with its status (`En pause`,
`Termine`, or `Retire`) so it is not mistaken for an active choice. The Recurrences
project filter still lists every project.

**Projects without a next action:** an active project with no open Next Action (the same rule
as the weekly health check) carries a "Sans prochaine action" pill in the list, and its open
card has a one-line field that creates that Next Action in the project.

**Terminées (`/terminees`):** completed tasks, newest first, grouped by completion day,
searchable by title, 50 at a time. A finished task is never reopened, because its completion
is already in the daily counts; "Refaire" creates a new Next Action with the same title,
notes, contexts and project.

**Next Actions order:** in the default order, tasks whose deadline is today or past are listed
first under "En retard et aujourd'hui", the others under "Le reste" (no headings when there is
only one group). Choosing another sort leaves one flat list. An age pill over 30 days is
highlighted as worth a decision.

The Scheduled screen's deadline lists include every active Scheduled, Next Action and Waiting
For task with that deadline. Next Actions remembers its context, deadline filter and sort for
the session.
**Keyboard:** in any task list, J/K or the arrow keys move between rows (across groups), Enter
opens the focused row, E completes it (with Undo) and F starts a Pomodoro on it where offered.
Keys typed in fields are left alone.

**Clarify one at a time:** the Inbox offers "Clarifier un à un": one item with single-key
decisions (N next action, A waiting, U someday, R reference, F done, X drop; done and drop can
be undone), an optional project, and scheduling on a date. Escape leaves.
**Week calendar:** the Scheduled "Semaine" view is seven columns (Sunday to Saturday) with
scheduled tasks, deadlines and recurrence previews. Dragging a scheduled task to another day
keeps its time; clicking an item or a date opens that day, where editing happens.

**Quick capture and search:** ⌘K (Ctrl+K) on any page, or the sidebar "Capturer / chercher"
button, opens a dialog that adds one line to the Inbox on Enter and stays open for the next;
Escape closes it and returns focus. From two characters, the same text also lists matching
pages, open projects and active tasks (`searchEverything` in `src/domain/search.ts`, accents and
case ignored, five per kind). Picking one opens its page and brings the row into view when
that page shows it (`useFocusTarget`). Completed tasks (opens `/terminees`) and daily journal notes (opens `/journal` with the same
search) are listed too.

A captured line may carry `#projet`, `@contexte` and, at the very end, a date: aujourd'hui,
demain, après-demain, a weekday (the next one), "dans N jours" or "le JJ/MM" (next year once
past). A date schedules the task at 09:00; otherwise it goes to the Inbox. A name must match
exactly one open project or context (accents, case and spaces ignored), else it stays in the
title. The dialog previews the reading before Enter (`parseCapture`). When a task is completed or removed, keyboard focus moves to the next row.

A task row is compact (about 57 px): a round check completes the task (accessible name
"Terminée"), the title and its project, contexts, date, deadline and age pills share one line,
and the secondary actions (Ouvrir, Source, Pomodoro, promote and move, Retirer) appear when
the row is hovered, focused or open. The row names its bucket only on mixed lists
(Scheduled, project views); the Inbox, Next Actions, Waiting For and Someday pages omit it
(`showBucket`). The selection checkbox fades in on hover and when checked, and the bulk bar
shows only a quiet "Tout sélectionner" until something is selected. Inbox, Waiting For,
Someday and Next Actions put capture, context chips and the Next Actions deadline filter and
sort in one toolbar above the list instead of one card each.

Completing ("Terminée") or removing ("Retirer") a single task is undoable: the row leaves
the list (after a 180 ms fill-and-fade when you press the check circle, none with "reduce
motion"), a toast offers "Annuler" for 6 seconds, and the write happens when the
window ends (or earlier when the app is hidden or closed). Nothing is written on Undo, so
the event ledger and daily counts never see the change. Bulk controls (below) keep their
confirmation instead. Bulk controls complete, cancel, or move selected tasks. A bulk move to Scheduled is
skipped for tasks without `scheduledFor`. Bulk controls never offer Planned as a
destination unless a single valid target project is known; none of today's bulk
surfaces (Inbox, Next Actions, Scheduled, Waiting For, Someday/Maybe, References)
resolve one, so Planned is effectively project-card-only for now. The skip and
`scheduledFor` rules live in `planBulkBucketMove` (`src/lib/gtd/bulk-move.ts`).

Each project has its own page (`/projects/:projectId`, "Page du projet"): the project card alone,
opened, with its notes, tasks and planned queue.

**Estimated duration.** A task can carry how long you expect it to take (`estimate_minutes`): 15,
30, 60, 120 or any other number of minutes, in the task editor. When it is empty and the task has a
project, the editor suggests the median focus time of that project's finished tasks over the past
year, rounded to 5 minutes, once at least five of them have focus time (`suggestEstimateMinutes`,
`src/domain/task-estimate.ts`). A suggestion is stored only when you tap it. Recurring tasks have
no estimate: the editor of an occurrence does not show the field (the recurrence template has nowhere
to keep it), and they are left out of the suggestion, since all occurrences share one task.

**Waiting For** rows show how long ago each item was noted. The task editor also has "En attente de"
(`waitingOn`) and "Relancer le" (`followUpOn`); the row shows both, and the follow-up date is
highlighted once it arrives. Once it has, the task is also listed on Today under "Relances". Neither
creates a reminder or moves the task. Moving a task to Waiting For records a
`task_moved_to_waiting_for` event, which the daily counts ignore. The
[assistant](assistant.md) may set both fields and prepare a message, which you send yourself.

**Someday / Maybe** offers "Faire le tri": one idea at a time, keep, activate (to Next Actions) or
drop. **References** show the first lines of each note on the row.

Saving a task into another list shows "Déplacée vers …" with "Annuler". The move is already
written, so Undo saves the task back as it was.

### Scheduling rule

Both repositories' `scheduleTask` and the AI GTD "schedule" accept path use
`applyScheduleChange` (`src/lib/gtd/schedule.ts`): an active Planned task keeps its
bucket and only updates its reused `scheduledFor`; otherwise a date moves the task to
Scheduled, and clearing the date moves a Scheduled task to Next Actions (other buckets
are unchanged).

## Planned bucket (project-only queue)

`planned` is a project-only bucket: a task can only be created, moved, or saved into
it while it has a `projectId`. It supplies a project's next action automatically when
the project has none, without asking the user to maintain two lists.

- Each active project's card on `/projects` shows a **Planned** group, ordered by
  `plannedOrder` ascending. Each row shows the reused `scheduledFor` value as a
  human-readable local date, or a no-date state when absent. If that local date is
  before today, the row uses the existing red overdue date-pill styling with
  accessible overdue text; today, future, and no-date states are never treated as
  overdue.
- While a task is Planned, its existing `scheduledFor` field is reused as an optional
  planned date/time. It does not change the bucket, does not affect Today, does not
  create a recurrence, and does not affect ordering or promotion eligibility. It never
  appears on the Scheduled screen.
- The Scheduled screen opens on **À venir**: the next 30 days, showing only days that have
  scheduled work, a deadline or a recurrence preview, in date order (today's work has already
  moved to Next Actions, so today itself would always be empty). The Jour and Semaine views and
  their date picker are one click away.
- `plannedOrder` is meaningful only for an active, Planned, project-attached task.
  Creating a Planned task appends it after the largest active planned order in its
  project. After any mutation, a project's active planned tasks are renumbered to a
  contiguous `0..n-1`; inactive/completed/cancelled rows never consume a position.
- Moving a Planned task to another project appends it at the destination and compacts
  the source. Moving Planned -> Scheduled retains `scheduledFor` and clears
  `plannedOrder`. Moving Planned to any other bucket, including manual or automatic
  promotion to Next Action, clears both `scheduledFor` and `plannedOrder`. A
  completed or cancelled task that remains Planned keeps both as historical data.
- **Auto-promotion**: whenever a task mutation, completion, cancellation, project
  reassignment, or project status change affects a project, the repository
  reconciles that project: if it is active and has zero active Next Actions, the
  earliest active planned task (by `plannedOrder`, then `createdAt`, then `id`) is
  promoted to Next Action and the remaining queue is compacted. Reconciliation never
  promotes more than one task per project per invocation and is idempotent. An
  inactive project, or one that already has an active Next Action, never
  auto-promotes.
- **Manual promotion**: each Planned row also has an explicit Promote action that
  moves it straight to Next Action, plus Move up/Move down actions that swap it with
  an adjacent active Planned sibling in the same project (disabled at the first/last
  position; cross-project moves are rejected). Manual promotion is allowed even when
  the project already has another active Next Action.
  Eligibility (an existing, active, Planned task with a project; for promotion also an
  active project) is checked by `assertPlannedTaskActionable` and
  `assertPlannedProjectActive` in `src/lib/gtd/planned.ts`, shared by both repositories
  with unchanged French error messages.
- The project task-creation control on `/projects` offers Planned only while a
  project is selected, with an optional planned date/time, and appends the new task
  to that project's queue.
- Global Next Actions and every group on the Scheduled screen categorically exclude
  `planned`: Scheduled's groups only ever select `bucket === "scheduled"` tasks, so a
  reused `scheduledFor` or a matching `deadline` on a Planned task never surfaces
  there.

## Task model

Important distinctions:

- `status` is `active`, `completed`, or `cancelled`.
- `scheduledFor` is an ISO instant and moving a task away from Scheduled clears it,
  except Scheduled -> Planned and Planned -> Scheduled, which retain it (see
  [Planned bucket](#planned-bucket-project-only-queue)). An active Scheduled task
  whose local `scheduledFor` date is today or earlier is auto-promoted to Next
  Actions; that move also clears the field.
- `plannedOrder` is `number | null`; meaningful only for an active, Planned,
  project-attached task.
- `deadline` is a date-only constraint and does not by itself move the task.
- `contextIds` is many-to-many by stored ID array. A task with an empty
  `contextIds` array inherits its project's contexts for collapsed-card labels
  and Next Actions / Waiting For / Someday context filters. An explicit task
  context always wins and is not overwritten.
- `projectId` is optional.
- `source` distinguishes manual, Google-imported, and legacy email-triage records (the
  email triage feature was removed; its existing tasks keep `source: "email_triage"`).
- Tasks added through the [LLM bridge](llm-bridge.md) are `source: "manual"` with a
  `sourceExternalId` of `llm:<id>`; they default to the Inbox.
- `sourceUrl` is an optional link back to where a task came from. Tasks created through the
  LLM bridge can set it (`http(s)` only); the task card shows a **Source** button that opens
  it. Legacy email-triage tasks use `sourceExternalId` `email-triage:<accountId>:<conversationKey>`.
- imported recurrence fields and local recurrence-template fields coexist but
  represent different mechanisms.

There is no archive/delete operation for tasks in the UI. "Retirer" sets
`cancelled`.

## Contexts

Contexts are flat tags. IDs are normally deterministic:

```text
context:<slugified lowercase name>
```

The task card (via `TaskContextEditor`) can create or rename contexts. Names must be non-empty and unique
case-insensitively at the repository level. Renaming preserves the ID, so existing
task/project arrays remain linked. Context chips on the expanded task card still
reflect only the task's stored `contextIds`; inherited project contexts are
display and filter behavior, not a write to the task row.

An open task card keeps its unsaved draft (and stays open) when the workspace reloads after
a mutation elsewhere, such as completing another task or a task arriving through the LLM
bridge. It resets and collapses only when that task's own content changed, compared by
value.

## Projects

The list groups by status, then puts the most recently touched project first. Activity is
the latest change to the project or to any of its tasks, completed ones included
(`src/domain/project-activity.ts`). An active project without movement for 30 days is
flagged "Sans mouvement depuis N jours".

Projects represent multi-action outcomes. They have notes, contexts, source, and one
of four statuses:

- active;
- on hold;
- completed;
- cancelled.

`statusChangedAt` tracks the last status transition. Project filters can show open,
individual status, or all projects. Tasks may reference a project, but the database
does not declare a foreign key or cascade. Assignment dropdowns do not offer on
hold, completed, or cancelled projects as new choices.

## Screen behavior

### Inbox

- quick one-line capture;
- clarification through the full task card;
- first 40 entries, with incremental display;
- bulk actions.

### Next Actions

- direct creation;
- context filtering;
- deadline filters (all, with, without, today, overdue);
- sorting by insertion date (FIFO, oldest first by default), nearest/farthest deadline, or last update;
- collapsed cards show how many local calendar days the task has been in Next Actions (`Aujourd'hui` / `Depuis N jour(s)`), using the latest `task_moved_to_next_action` event and falling back to `createdAt`;
- one line above the list when the [health report](#gtd-health)'s top finding needs watching, linking to `/gtd-health`;
- bulk actions.

### GTD health

`/gtd-health` ("Santé GTD", both profiles) shows a deterministic report, built on the computer with
no AI (`src/lib/gtd/health-report.ts`): what to watch first, each item linked to its list, and a
collapsed group for findings without enough data. It never writes. Thresholds are constants in
`src/domain/insights/constants.ts`.

| Finding | Watched when |
|---|---|
| Inbox backlog | more than 10 items |
| Inbox aging | one item older than 7 days (listed from 3 days) |
| Projects without a next action | any active project with no Next Action and no Planned task |
| Stale next actions | older than 7 days in Next Actions |
| Aging Waiting For | untouched for more than 14 days (by last edit: approximate) |
| Overdue deadlines | any |
| Deadline cluster | 4 or more deadlines within 3 days, in the next 14 |
| Overloaded days | 6 or more Scheduled tasks on one of the next 7 days |
| Scheduled against completed | information only |
| Focus fragmentation | 1 or more activity changes per focus, over at least 8 focuses in 14 days |
| Cancelled focus | 30% or more, over at least 8 |
| Focus off the list | information only |

The AI snapshots keep the older `computeGtdHealthFindings` definitions, so their payloads are
unchanged.

### Scheduled

- day or Sunday-to-Saturday week view;
- independent inclusion of planned dates and deadlines;
- deduplication when a task appears in both groups;
- local recurrence previews, requested from the selected date through 30 days later;
- editing/completing/cancelling actual tasks from the calendar;
- **Auto-promotion**: `reconcileDay` (see
  [daily reconciliation](#daily-reconciliation)) runs after due recurrences are
  generated (bootstrap, local-day rollover while the app stays open, and explicit
  refreshes after a user write such as a GTD mutation), and every **active** task with `bucket === "scheduled"` whose local
  `scheduledFor` calendar date is today or earlier is moved to Next Actions.
  Overdue items and recurring Scheduled instances are included. `scheduledFor` is
  cleared. Planned tasks that reuse `scheduledFor` as a display date are ignored.
  Deadlines never trigger a move. Comparison uses the local calendar date, not the
  clock time and not the UTC prefix of the stored ISO string. The Scheduled page
  groups the same way (`isTaskScheduledForDate`). Reconciliation generates
  recurrences through the earlier of the reconciled date and local **today**, then
  promotes as of that day (never later than **today**). Reconciling a future day
  does not materialize later occurrences, promote early, or write weekly carryover
  for a future Sunday. The pass is idempotent. If Next Actions, Scheduled, or
  Pomodoro stay mounted overnight, a local-day boundary (next midnight, window
  focus, becoming visible) reconciles again and reloads those views. Reads such as
  `listTasks` never promote; a task scheduled for today through the GTD workspace
  moves on that mutation's reload. When calendar sync is enabled and connected, this
  promotion step also captures the task's scheduled instant into a calendar-sync link
  before clearing `scheduledFor`, so today's dated work is still mirrored even though
  promotion destroys the row's own record of it; see
  [Promotion capture](calendar-sync.md#promotion-capture).

Previews are not task rows and cannot be completed from this screen.

### Calendar sync (disabled by default)

A Scheduled task, or a Planned task attached to a project, with an active status
and a non-null `scheduledFor` is mirrored one-way into a dedicated "TrackDidia"
Google Calendar when the optional calendar sync feature is enabled and connected.
Deadlines, Next Actions, Inbox, Waiting For, Someday, and References are never
mirrored, and calendar edits never flow back into TrackDidia. See
[Calendar sync](calendar-sync.md).

### Waiting For, Someday / Maybe, References

These screens filter the shared model by bucket. Waiting and Someday support direct
creation/context filtering; References is a library view for non-actionable items.

## Lifecycle event ledger

Task writes can emit:

| Event | When |
|---|---|
| `task_created` | A task is first persisted |
| `task_moved_to_next_action` | Created/moved into Next Actions, including a new recurrence date. A recurring instance pulled back to an EARLIER due date (a laptop whose local day is behind another's) emits it once, with a stable `dedupe_key` `task_moved_to_next_action:pullback:<taskId>:<dueDate>`, so repeated pull-backs do not add events |
| `task_scheduled_for_day` | Created/moved into Scheduled for the event's local date. A pull-back of a scheduled-target recurring instance to an earlier due date keys it the same way (`task_scheduled_for_day:pullback:<taskId>:<dueDate>`) |
| `task_moved_to_waiting_for` | Created/moved into Waiting For. The daily counts ignore it |
| `task_completed` | Status transitions into completed |
| `weekly_carryover` | Active actionable work exists before a Sunday boundary |
| `event_voided` | An undo: `metadata.voids` names the event that no longer counts, with dedupe key `void:<eventId>` |

Events hold a local business date and an ISO event timestamp. The event ledger is
used instead of reconstructing all history from the current task row.

A `scheduledFor` update while a task remains Planned emits no schedule or completion
event and has no effect on daily task statistics. Leaving Planned clears the field
unless the destination is Scheduled, following the existing bucket-change lifecycle
behavior above rather than an independent schedule event.

Sunday carryover events use:

```text
weekly_carryover:<weekStartDate>:<taskId>
```

as a unique dedupe key, making repeated calculations for that week idempotent.

### Voided events

The ledger stays grow-only, so undo never deletes an event: it adds an `event_voided`
marker. `effectiveTaskEvents` (`src/lib/gtd/engine.ts`) removes voided events and the
markers, whatever order they arrive in through sync. `listTaskEvents` returns the
effective ledger (`includeVoided` gives the raw one), and daily counts, Next Action age,
Today and project activity read it. Carryover reads the raw ledger so a voided carryover
keeps its key and is not written again.

A keyed event (carryover, a pulled-back recurrence) may exist on two devices under different ids,
so its marker also carries the key without the task id and voids every copy. A voided event keeps
its key: doing the same thing again writes it under the next one (`#2`), and it counts.

## Daily reconciliation

`repository.reconcileDay(date, now?)` is the only entry point for time-driven GTD and
Pomodoro writes. It delegates to `reconcileGtdDay` (`src/lib/gtd/reconcile.ts`),
shared by both repositories, and runs in order:

1. generates due recurring tasks through `date`, and never past local today;
2. promotes due Scheduled tasks as of `date` (never later than today);
3. applies weekly carryover (`applyWeeklyCarryover`) for the most recent Sunday on
   or before `date` (`getWeekStartSunday`, with `date` clamped to today), so a Sunday
   the app was not opened on is back-filled and a future Sunday is never written;
4. completes expired Pomodoro sessions at `now`.

It returns `{ generatedRecurrences, promotedScheduled, carryoverEvents,
pomodoroState }`. Every step is idempotent; carryover is keyed by
`weekly_carryover:<sunday>:<taskId>`, so repeated runs write nothing new. Callers:
bootstrap, `useLocalDayReconciliation`, `useGtdWorkspace` mutation reloads,
recurrence template save/resume, and accepted AI task proposals. The initial GTD
workspace load, Pomodoro refresh, History, Weekly, and AI snapshot reads do not
reconcile.

Carryover is written when the Sunday is reconciled (first app open on that Sunday,
or the midnight/focus rollover into it), and any later reconcile in the same week
back-fills it if that Sunday was missed, so History and weekly summaries keep a
Sunday's `tasksAdded` even when the app was closed that day. Only the most recent
Sunday is back-filled; reading or opening an older Sunday never writes carryover.
The pass is idempotent via the dedupe key, and previously reconciled Sundays keep
their stored events and numbers.

## Daily task statistics

`computeDailyTaskStats` and `getDailyTaskBreakdown` are pure reads: they load all
tasks and events and derive the day from the ledger without reconciling first.
Run `reconcileDay` beforehand when fresh promotions or carryover must be included.

`tasksAdded` is the unique task count from:

- `task_moved_to_next_action` events on the date;
- `weekly_carryover` events whose metadata bucket is `next_action`;
- `task_completed` events whose metadata bucket is `scheduled` (finished in
  place without entering Next Actions).

A move or carryover does not count when the task was completed or cancelled
before that local day. Closure is decided from the lifecycle ledger when
possible: a completion before the day still excludes the task even after a
later recurrence reuses the same task ID and clears `completedAt`. Work
finished last week stays out of this week's starting pile, including when an
earlier review wrote the Sunday event in advance. A task completed on Sunday
itself stays in the pile and also counts as completed.

Dating a task for Scheduled (`task_scheduled_for_day`) does **not** count as
added. A task dated today or earlier counts as added on the day auto-promotion
moves it into Next Actions (`task_moved_to_next_action`). Leftover Scheduled
carryover events (future-dated only, since due/overdue Scheduled promote first)
also do not count; those tasks wait until promotion or in-place completion.
Historical daily, weekly, and monthly views recalculate from the event ledger —
there are no stored summary snapshots.

`tasksCompleted` is the unique completed-event count, using the task's current
`completedAt` local date when available. A Scheduled task completed in place is
therefore both added and completed on that day.

`tasksAtStart` counts tasks that:

- are actionable for the selected date (Next Action, or Scheduled exactly that
  local date);
- were created before the day's local midnight;
- were not completed before the day;
- were not already counted as added that day;
- were not cancelled before the day.

```text
tasksRemaining = max(0, tasksAtStart + tasksAdded - tasksCompleted)
```

The same event selection powers the Today screen's task breakdown.

## Google Tasks import helpers

`buildGoogleTasksImport` and repository `importGoogleTasksExport` still accept an
in-memory Google Tasks export payload for tests and tooling. The desktop app no
longer ships or statically imports a `Tasks.json` file.

Only items whose Google status is `needsAction` are imported. Completed entries are
counted as skipped.

### List mappings

| Google list title | TrackDidia result |
|---|---|
| `In-Basket` | Inbox |
| `Waiting for` | Waiting For |
| `Scheduled` | Scheduled |
| `Next Calls` | Next Actions + Call context |
| `Reading` | References + Reading context |
| `Next Articles to write` | Next Actions + Writing |
| `Next Tech Articles to Read` | References + Reading + Tech |
| `Next General Articles to Read` | References + Reading + General |
| `LinkedIn Monday (Professional)` | Next Actions + Writing + Professional |
| `LinkedIn Weekend (Personal)` | Next Actions + Writing + Personal |
| `Next Actions - X` | Next Actions + X context |
| `Someday/Maybe - X` | Someday / Maybe + X context |
| `Projects - X` | Each active list item becomes a project in context X |
| Anything else | Ignored |

A trailing count such as ` (12)` is removed from list titles before matching.

Tasks with any scheduled timestamp are imported into Scheduled regardless of the
base list mapping. Google IDs produce deterministic local IDs and unique
`sourceExternalId` values, so rerunning import is insert-idempotent.

Google recurring instances sharing `task_recurrence_id` collapse to the newest
scheduled/updated/created item. The active row records the group and a count of
older pending instances.

The collapse of already-stored rows (`collapseGoogleRecurringTasks`) is planned by the
pure `planGoogleRecurringCollapse` in `src/lib/gtd/google-recurring-collapse.ts`, shared by
both repositories: for each recurring group it upserts the desired task, keeps a non-blank
existing note and the existing `projectId`, and deletes the other `google_import` rows that
match by id, `recurrenceGroupId`, or a listed source id.

## Startup normalizations

Settings timestamps guard three one-time compatibility passes:

- move tasks with the Reading context to References;
- move all tasks with scheduled dates to Scheduled;
- collapse Google recurrence groups using the current bundled export.

The two bucket passes use `selectTasksForBucketNormalization`
(`src/lib/gtd/bucket-normalization.ts`): active tasks matching the predicate and not already
in the target bucket get the new `bucket` and `updatedAt`; `scheduledFor` and `plannedOrder`
are untouched. They deliberately bypass `buildLifecycleEvents`, so they emit no task events
and cannot retroactively change daily metrics.

The bootstrap also reimports when the import timestamp is absent, or when both task
and project counts are zero. The Settings screen can manually rerun import.

## Relationship activity tasks

Daily relationship draws create up to two manual Next Actions in the Personal
context: one children activity and one spouse activity.

The decision is made by the pure `buildDailyRelationshipDrawPlan`
(`src/lib/relationship-draws.ts`), which both repositories call inside their protected
write operation; the repositories only persist the planned tasks and settings.

Generation is idempotent per category/date through settings markers and deterministic
source external IDs. If an active task from that category already exists, no new one
is created and the category is marked processed for the day, and so is a day that
already has a task of any status for that category/date (for example a completed
one), so re-drawing a day never creates a second row nor overwrites the first. A
category with no configured activities is neither drawn nor marked.

A draw is DETERMINISTIC, so that two personal laptops that draw the same day while
offline create the identical row: the activity is picked from the configured list with
a seeded pick (`pickRelationshipDrawActivity`, seed `<category>:<date>`: FNV-1a over
the seed text, then one step of mulberry32, `floor(unit * list length)`), and the task
id is derived from the source external ID (`task:relationship-draw:<category>:<date>`,
`buildRelationshipDrawTaskId`) instead of a random UUID. The same list, category and
date therefore give the same activity and the same row on every laptop. Draws made
before this change keep their random `task:<uuid>` ids. Two laptops whose lists differed at
draw time still share the deterministic id, so multi-device sync merges the rows by field
clocks (the later title wins and the replaced one is logged as an `overwritten_edit`).
Only a pre-change random-id draw meeting a deterministic one collides on
`source_external_id` and goes through canonical identity, which merges them under the
smaller id (see
[Storage and backups](storage-and-backups.md#canonical-identity-natural-keys-and-aliases)).
`createdAt` is never a tiebreaker: every draw is stamped `<date>T00:00:00.000Z`. Generated tasks carry
`createdAt`/`updatedAt` of `<date>T00:00:00.000Z` (UTC midnight of the draw date, not
local midnight). This is intentional current behavior: lifecycle events take the date
from `createdAt.slice(0, 10)`, so the creation and Next Action events land on the draw's
local calendar day in every time zone. Do not switch it to a local-midnight timestamp
without changing that event-date derivation. See
[AI, settings, and privacy](ai-settings-and-privacy.md) for configuration.

## Related documentation

- [Daily routines](daily-routines.md)
- [Recurrences and Pomodoro](recurrences-and-pomodoro.md)
- [Storage and backups](storage-and-backups.md)
- [Calendar sync](calendar-sync.md)
