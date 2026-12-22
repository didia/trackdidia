# Recurring Tasks and Pomodoro

See also: [changelog](logs/recurrences-and-pomodoro.md).

Recurring tasks and Pomodoro both integrate with the GTD task model, but they are
separate engines:

- recurrence templates decide when actionable task instances exist;
- Pomodoro sessions record focused time against GTD tasks or free-form activities.

## Local recurring tasks

### Template model

A `RecurringTaskTemplate` contains:

- title and notes;
- destination: Next Actions or Scheduled;
- context IDs and optional project;
- rule type and rule-specific fields;
- optional scheduled time;
- local start date;
- active, paused, or cancelled status;
- last generated due date;
- pending missed occurrence count;
- lifecycle timestamps.

Only active templates generate tasks or calendar previews.

### Supported rules

#### Daily

Runs every `dailyInterval` days from the start date. The interval is normalized to a
minimum of one.

#### Weekly

Runs on one or more local weekday numbers (`0` Sunday through `6` Saturday), every
`weeklyInterval` weeks relative to the start date.

#### Monthly

Two modes:

- exact day of month;
- nth weekday (first through fifth weekday).

An impossible day or nth-weekday occurrence is skipped for that month. There is no
"last day" or "last weekday" special mode.

### Generated task identity

Each template owns at most one active generated task:

```text
recurring-task:<templateId>
```

The task links back with `recurringTemplateId`, stores the current
`recurrenceDueDate`, and is marked `isRecurringInstance`.

When several due dates have passed before generation:

- the active task advances to the latest due date;
- earlier dates are represented by `pendingPastRecurrences`;
- the UI displays the missed count rather than creating one row per occurrence.

Completing the current recurring task resets the template's pending missed count.
Cancelling it also clears that count. The task card can explicitly clear the task's
displayed past count.

### Occurrence sidecars for multi-device sync

Because the generated task is one row advanced in place, its id is not an occurrence. On a
database with sync change capture enabled, each write of that row also records what happened to
its occurrences in the `gtd`-domain sidecars `sync_recurrence_occurrences` (outcome `active`,
`missed`, `completed` or `cancelled` per due date) and `sync_recurrence_clears` (the latest due date
whose missed backlog the user cleared). The records are derived from the row's change, not from the
generators, and generation behavior is unchanged: the missed dates between two generated due dates
are the template's due dates strictly between them. How they merge, and how the row and the template's
`lastGeneratedForDate` are recomputed from them, is described in
[Storage and backups](storage-and-backups.md#gtd-task-and-recurring-template-rules).

The generation algorithm is not implemented in the repositories. `src/lib/recurring/engine.ts`
owns pure planners that return data, and `TauriSqliteRepository` and `MemoryRepository` only
persist their results:

- `planRecurrencePreparation` rewinds a future watermark or premature instance;
- `planDueRecurrenceGeneration` returns `{ nextTask, previousTask, templatePatch }` (or `null`
  when nothing is due);
- `planTemplateUpdateOnTaskClose` computes the template change when a generated task is
  completed or cancelled;
- `mergeOccurrenceEdit` and `syncActiveTaskWithTemplate` build the task for occurrence and
  series edits;
- `findProcessingStartDate` uses the local-calendar `addDays` helper.

Repositories persist `nextTask`, the lifecycle events from `buildLifecycleEvents(previousTask,
nextTask)`, and the template patch (inside their existing writer queue). Pause, resume, and
cancel share one private `setTemplateStatus` per repository.

On the Récurrences screen, "Annuler" stops the whole series. It hides the card at once and
offers "Annuler" for 6 seconds before the series is cancelled in the database.

Drifted-field sync has one canonical behavior in both implementations:

| Path | `title` / `notes` | `contextIds` / `projectId` | Destination / `scheduledFor` |
|---|---|---|---|
| Generation advances an active task | kept from the task | reapplied from the template | reapplied from the template |
| Template save or series edit (`syncActiveTaskWithTemplate`) | reapplied from the template | reapplied from the template | reapplied from the template |

Each generation pass reapplies the template's current `contextIds` and `projectId` to the
active task, even when a previous occurrence's own `saveTask`/`moveTask` call, or an
`applyRecurringEditScope(..., "occurrence", ...)` edit, had changed them on that task row: a
newly generated occurrence is driven by the template's current structural fields. `title` and
`notes`, in contrast, are carried over from the active task rather than reset from the
template, so an occurrence-level rename survives regeneration. Both `AppRepository`
implementations must match this; it is covered by
`repository.contract.ts`'s `generateDueRecurringTasks reapplies the template's current
contextIds/projectId on the next occurrence` test.

### Generation triggers

Due recurrence generation runs:

- during application bootstrap;
- when the local calendar day changes while the app is already open (next midnight,
  window focus, or becoming visible);
- after each GTD workspace mutation, recurrence template save/resume, and accepted
  AI task proposal (explicit `reconcileDay` refresh).

Reads (`listTasks`, daily statistics/breakdowns, the initial GTD workspace load, and
Pomodoro loads) do not generate recurrences. Each pass (`reconcileDay`) then promotes
due Scheduled tasks to Next Actions (see [gtd.md](gtd.md#scheduled)). A generated instance whose destination is Scheduled is
immediately eligible: when its local `scheduledFor` date is today or earlier, it
moves to Next Actions and `scheduledFor` is cleared.

It does not run as an operating-system background job while TrackDidia is closed.

Generation starts after the latest of:

- template start date;
- the day after `lastGeneratedForDate`;
- the day after the active task's recurrence due date.

The horizon is local today, even when a caller passes a later date. Weekly and
monthly summaries read every day of the open period, including days that have not
arrived. Those reads never write; reconciling a future date does not advance `lastGeneratedForDate` or the single active
instance, and they do not write weekly carryover for a future Sunday. If a template
is already stamped with a future `lastGeneratedForDate`, the next generation rewinds
that watermark to the local day the current instance was completed, or pulls an
active instance back to the latest due date on or before today (subtracting
occurrences beyond that horizon from `pendingPastRecurrences` /
`pendingMissedOccurrences`), then materializes the occurrences that are actually
due. An active instance whose due date is still before the template `startDate`
is cancelled and the watermark cleared so it does not appear early.

Task lifecycle events are emitted when an instance first appears or advances to a
new date, so daily GTD counts include recurrence work.

### Editing scope

For a generated task, the task card offers:

- occurrence: change the current task only;
- series: update title, notes, destination, contexts, project, and scheduled time on
  the template, then synchronize the active task.

Deadline is occurrence-only in practice because the template model has no deadline
field.

Pausing a template stops future generation but leaves the current active task.
Cancelling the template also cancels its active generated task. Resuming restores
future generation.

### Previews

The Scheduled screen asks for active template occurrences in a date range. A
preview:

- is calculated, not persisted;
- is hidden if it matches the current active generated task date;
- may be marked `overdue_preview` when an older due date exists behind an active
  instance;
- cannot be completed or edited as a real task.

## Imported Google recurrence groups

Google Tasks recurrence collapsing predates the local template engine. Imported
tasks may use:

- `recurrenceGroupId`;
- `pendingPastRecurrences`;
- no `recurringTemplateId`.

Do not assume every task displaying missed recurrences has a local template. See
[GTD](gtd.md) for import behavior.

## Pomodoro

### Timing

| Kind | Duration |
|---|---:|
| Focus | 25 minutes |
| Short break | 5 minutes |
| Long break | 25 minutes |

These are the defaults. The Pomodoro page ("Durées") sets each length from 1 to 120 minutes
(`pomodoroMinutes`, kept on this device) and is locked while a session is active. The 25-minute
idle reset below does not change with them.

The cycle is:

```text
focus 1 -> short break
focus 2 -> short break
focus 3 -> short break
focus 4 -> long break -> reset to focus 1
```

After more than 25 minutes of inactivity following the last ended session, the
cycle resets to focus 1. The same gap between one session's end and the next
session's start also closes the earlier cycle. A paused session prevents idle reset.
A still-running break is auto-completed when reset logic applies.

A cancelled session never counts as a completed focus. Cancelling the session that
started a new cycle after that gap leaves the timer at focus 1; it does not restore
the cycle from before the gap. Cancelling a session inside the open cycle leaves the
last completed step in place. The floating timer stays up only while that open cycle
is live or still inside the idle window.

### Sessions and segments

A session stores timer/cycle state. Focus sessions additionally contain one or more
segments:

- each segment points to a GTD task, or carries a free-form title;
- switching activity closes the current segment and opens another;
- pausing closes open segments;
- resuming opens a new segment with the latest task/title, or reopens a zero-duration
  paused-retarget placeholder instead of creating a second segment;
- completing/cancelling closes every open segment.

While a focus is paused, switching the linked task writes a zero-duration placeholder
segment (`startedAt === endedAt`) so Resume continues on the new task without rewriting
time already recorded on the closed segment. Switching again while still paused updates
that placeholder in place, or deletes it when retargeting back to the previous real
segment. Task summaries ignore zero-duration segments.

The pure Pomodoro engine decides start, pause, resume, stop, and activity-switch
transitions. Both repositories persist the returned session and segment changes
(including optional segment deletes for paused retargets); the SQLite repository keeps
these writes inside its writer queue.

Eligible GTD tasks are active Next Actions. Scheduled tasks stay off the picker
until they are promoted to Next Actions.

### Multi-device sync (terminal sessions only)

When multi-device sync is enabled, terminal history is shared through the GTD domain. See
[Multi-device sync](multi-device-sync.md) for setup and limits.

- Only **terminal** sessions (`completed` or `cancelled`) and the segments of a terminal session are
  published. A running or paused timer belongs to the laptop it runs on: neither it, nor its
  segments, nor their sync metadata ever leave it. A session becomes publishable when it is stopped
  (or auto-completed), with all of its segments, including ones closed earlier by a pause.
- A pull never touches the local timer: another laptop's finished sessions arrive as ordinary history,
  count toward the day (`computeDailyPomodoroStats`, the suggested `pomodoris` metric) and the task
  summaries, and `getPomodoroState().activeSession` stays the local one, given consistent clocks:
  remote sessions also feed the local cycle and idle-reset logic, so with wall-clock skew between the
  laptops a remote session can trigger an idle reset and a live local break can be auto-completed (a
  running focus is never reset; the timer rows are never modified). A bundle that would change a
  local running or paused timer is refused whole.
- A running timer is therefore invisible on the other laptop (it shows no timer until the first
  stops it). Two laptops can each run a timer at once.
- A segment's `endedAt` is joined when two versions meet (non-null beats null; the later of two ends
  wins). Deleting a Pomodoro row does not propagate between laptops yet.

The rules, limits and tests are in
[Storage and backups](storage-and-backups.md#pomodoro-ai-proposals-objectives-and-results).

### Next Actions quick start

Each Next Action task card has a Pomodoro button that calls
`usePomodoroController.focusOnTask`:

- with no active session, it starts a focus on that task (including when the cycle's
  next step is an unstarted break, matching the floating timer's "Démarrer un focus");
- during a running or paused focus on another task, it switches or retargets onto this
  task;
- when the focus is already on this task, the button shows **En cours** and does nothing;
- during a short or long break (running or paused), it completes the break without a
  chime or notification, then starts a focus on this task.

The page stays on Next Actions; the floating timer reflects the session.

### Timer orchestration

`usePomodoroController` is mounted once in `AppProvider`, so the floating timer and
Pomodoro page share state.

- The shared controller does not run a global display clock. The floating timer and
  Pomodoro page each use a local one-second display clock only while rendering a
  valid running session; each tick calculates from the persisted deadline rather
  than decrementing a counter. Paused sessions use their persisted remaining time.
- A deadline scheduler, focus/visibility reconciliation, and a 30-second safety
  reconciliation complete valid running sessions at `endsAt`. It is cleaned up on
  session/repository changes and does not loop for malformed deadlines.
- Timer actions, expiry, and explicit reloads are serialized. Full refreshes also
  normalize expired sessions (recurrence generation belongs to `reconcileDay`, not
  the Pomodoro refresh); ordinary timer actions
  refresh only Pomodoro collections. Each ordinary action first reconciles a valid
  expired running session, so it cannot pause or alter an already elapsed timer.
  Snapshot commits ignore stale repository or unmounted-controller work.
- After a persisted timer change, the controller publishes the new active session
  immediately so the deadline scheduler stays aligned with SQLite. Session history
  and task-summary snapshots load afterward. A transient list-read failure is
  retried immediately and, if it still fails, once more after a short delay so
  the Pomodoro page cannot keep showing pre-action history indefinitely.
- Corrupt active timing data displays `--:--`; recovery controls remain available,
  while early completion is disabled.
- An automatic completion is verified from the persisted local-date session list
  before the controller publishes its completed state, then chimes/notifies at
  most once per repository lifetime in the mounted controller. A transient
  ordinary-refresh failure therefore cannot suppress a verified notice.
- Completing a focus or break through the controller plays a chime and requests a
  native/browser notification.
- Starting/resuming tries to unlock audio from the user interaction first.

The sound is synthesized as WAV/PCM in the frontend; no external audio asset is
required.

### Floating overlay

`AppShell` mounts a compact floating timer on every route except `/pomodoro`. It
appears while a session is running or paused, and remains visible after a
completed focus or break until the 25-minute idle reset clears the cycle. On cold
start with no recent cycle, the overlay stays hidden.

While idle inside that window, the overlay shows the next expected step, a task
selector backed by the same eligible GTD tasks as the Pomodoro page, and compact
actions to start the pending break or start the next focus on the selected task.
Starting focus while a break is pending passes an explicit focus kind so the break
is skipped without creating a dummy session or playing a second chime. The full
Pomodoro page keeps history, manual titles, skip-break-without-focus, and the
remaining recovery controls.

The overlay ticks its own idle clock every 30 seconds (`AppShell` and
`FloatingPomodoroTimer` each hold this independently) so it hides itself once the
25-minute window elapses even with no other app activity. Session lookups behind
`shouldShowFloatingPomodoro` are scoped to the local calendar day, so a completion in
the last few minutes before local midnight can lose overlay visibility earlier than
25 minutes once the day rolls over, since the prior day's session drops out of the
"today" list the reconciliation pass fetches. This is a narrow, accepted edge case,
not a bug to route around.

### User actions

- Start the next expected focus/break.
- Associate a task or manual activity with a focus.
- Switch task/activity during a running focus.
- Pause and resume.
- Complete the current linked GTD task without ending the focus.
- Complete a focus early after at least half of its 25 minutes has elapsed.
- Skip a current or pending break.
- Cancel any active session.
- Refresh eligible task lists from the Pomodoro screen (also runs on opening the page,
  unless the shared controller is still on its initial load). The refresh regenerates
  due recurrences and reloads today's sessions, summaries, and GTD tasks. The button
  disables while that pass is in flight. A failed refresh shows
  "Impossible de rafraichir les taches." and can be retried.

Completing a GTD task during focus detaches it from the continuing session.

### Daily reporting

`completedFocusSessions` counts sessions for the local date where:

- kind is focus;
- status is completed.

Cancelled focus sessions do not count. `computeDailyPomodoroStats` is a pure read and
does not complete expired sessions; the controller (or `reconcileDay`) settles them.
The value decorates the daily `pomodoris`
metric as a suggestion.

Time-by-task summaries sum segment wall-clock duration, capped at the supplied
current time for open segments. They group:

- task segments by task ID;
- manual segments case-insensitively by title;
- empty manual labels under "Sans titre".

The session count for a summary is the number of distinct sessions containing that
task/activity.

Range reads (`listPomodoroSessionsBetween`, `summarizePomodoroRange`) serve the
[health report](gtd.md#gtd-health) and the bridge. Minutes count completed and cancelled focus
sessions. An activity **switch** is a change of task (or of manual title, compared without case)
between consecutive segments of positive duration: pausing and resuming the same task counts none.

### Notifications

The notification plugin is registered in the Tauri host and the default capability
grants notification access. Browser environments may use browser notification APIs
where available, but native behavior must be tested in Tauri.

Notifications and sound happen while the app is running; there is no background
daemon for a fully closed app.

Automatic completion does not depend only on webview JS timers, which macOS throttles
while the window is hidden or the app is in the background. While a session is running,
the controller arms a native deadline alarm (`pomodoro_alarm_set` in
`src-tauri/src/pomodoro_alarm.rs`, wrapped by `src/lib/pomodoro/native-alarm.ts`). At the
wall-clock deadline the Rust host sends the notification itself (system sound `Ping`) and
emits `pomodoro-alarm-fired`, which makes the controller reconcile and persist the
completion immediately. The alarm is replaced or cancelled (`pomodoro_alarm_clear`) when
the session pauses, stops, completes early, or changes deadline; an alarm whose deadline
has already passed is never cancelled. When the alarm is armed, the JS expiry path only
plays the chime so the notification is not duplicated; when arming fails (browser preview,
host error), the JS path notifies as before. A session whose deadline passed while the
process was not running is completed silently at startup (before the controller mounts), so
it gets neither chime nor notification.
While an alarm is pending, the host holds a macOS activity assertion (`src-tauri/src/app_nap.rs`,
`NSActivityUserInitiatedAllowingIdleSystemSleep`) so App Nap cannot defer the native timer once the
app has been in the background for a while; it is released when the alarm fires or is cancelled and
does not prevent idle system sleep. The frontend sends `pomodoro_alarm_set` and
`pomodoro_alarm_clear` strictly in call order so a stale clear cannot cancel a newer alarm.
The chime never blocks the notification: it is not awaited, and a suspended `AudioContext`
that does not resume within 1.5 seconds falls back to HTML audio.

"Mode concentration" (page and floating timer, during a focus session) covers the window with the
task, its notes, the time and Pause; Escape leaves it.

The focus picker lists tasks scheduled or due by today first, then the others, and a search box
narrows both (`groupFocusTasks`, accents ignored).

## Related documentation

- [GTD](gtd.md)
- [Daily routines](daily-routines.md)
- [Storage and backups](storage-and-backups.md)

## Floating timer placement

On windows wider than 1024 px the floating timer sits in the sidebar column under the links, so
it covers no page content; on narrower ones it stays at the bottom right.
