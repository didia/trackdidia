# Assistant

The assistant is what outside clients may do in TrackDidia: an LLM client chatting with you, a
scheduled loop, an email triage. It reaches the app through the local
[LLM bridge](llm-bridge.md). Nothing here is on unless you turn the bridge on. The roadmap is
[specs/todo/assistant-driven.md](../specs/todo/assistant-driven.md); this page describes only what
is shipped.

## What a client may read

Sections are ticked per client (`src/domain/assistant/rights.ts`). An unticked one is absent from
answers. Defaults:

| Section | `loop` | `interactive` | `capture` | `legacy` |
|---|---|---|---|---|
| Project and context names | on | on | on | on |
| Tasks, project notes, Pomodoro | on | on | never | on |
| Daily metrics | on | on | never | never |
| Reviews and weekly objectives, annual goals | on | on | never | never |
| Principles, today's and yesterday's notes, coach memories | on | off | never | never |
| Finance summary, finance transactions | on | off | never | never |
| Older journal | off | off | never | never |

Each section has its [bridge tools](llm-bridge.md#tools); the finance ones also need finance turned
on, and accounts can be [hidden one by one](llm-bridge.md#budget-and-transactions). Only the first two
sections exist on the `work` profile. Turning on a private section for an `interactive` client shows a
warning, since that client may also have web or mail tools.

Writing tools come in groups (`capture`, `organize`, `tasks`, `day`, `finance`), set by the preset.
How clients are created and revoked: [LLM bridge](llm-bridge.md#clients).

## Autonomy rules

`decideAutonomy` (`src/domain/assistant/policy.ts`) is a pure function: it reads the client's preset,
the device profile, your settings and the run's counters, never anything the model claims. A change
is applied (and listed, "report" also shows it in the run summary), proposed, turned into a question,
suppressed (paused, refused recently, run limit) or denied.

| Action | `interactive` | `loop` | `capture` | Highest |
|---|---|---|---|---|
| Add to Inbox | apply | apply | apply | apply |
| Add a task straight into a list | report | propose | no | report |
| Create a project | report | propose | no | report |
| Correct an Inbox item | report | report | no | apply |
| Clarify an Inbox item | report | propose | no | report |
| Complete a non-recurring task | report | propose | no | report |
| Move or reschedule a task | report | propose | no | report |
| Pick today's priorities | report | report | no | report |
| Complete a recurring task | propose | propose | no | propose |
| Remove a task or change its deadline | propose | propose | no | propose |
| Record a metric value you gave | report | question | no | report |
| Draft intention, focus, review notes | propose | propose | no | propose |
| Draft a follow-up message for a Waiting For task | propose | propose | no | propose |
| Weekly objective, goal evaluation, memory | propose | propose | no | propose |
| Principle, night reflection, closing a day or review | question | question | no | question |
| Stop a recurrence, edit an annual goal's definition | no | no | no | no |
| Categorize an uncategorized transaction | report | propose | no | report |
| Change a category you chose | propose | propose | no | propose |
| Assign budget, cover an envelope | report | propose | no | report |
| Finance rule, split, transfer link, recurring bill | propose | propose | no | propose |
| Accounts, balances, imports, deletions, closing a month | no | no | no | no |
| Settings, sync, backups, clients | no | no | no | no |

A fourth preset, `legacy`, is the single token that existed before clients: it keeps adding tasks
(to the Inbox or into a list) and creating projects, and changes nothing that exists.

You can lower any level. The only levels that can rise are a `loop`'s clarify, complete, move and
categorize, from propose to report, once earned. No setting turns on something a preset does not do.
On the `work` profile, only adding tasks and creating projects exist.

Limits in code (`limits.ts`): 20 changes per call; 40 applied, 10 proposed and 3 open questions per
run; a request touching more than 5 existing tasks becomes a proposal; so does a finance change over
50 transactions of one merchant or one leaving less than zero to assign. Across runs, a client gets
at most 100 applied and 40 proposed changes a day (Inbox additions aside), and opens at most 10 runs. Once a day's room is used, a write is answered `day_limit`, apart from a full run.

Settings (device-local, never synced): `assistantPaused`, `assistantAutonomy`,
`assistantLoopsEnabled`, `assistantEveningTime` (20:30), `assistantWeeklyTime` (08:00, Sunday).

### Earning autonomy

`src/domain/assistant/earned.ts`, with no model. A **Routine du soir** kind of client can earn
"apply and report" for clarifying an Inbox item, completing a task, moving a task and categorizing a
transaction. The offer appears on the assistant screen and in **Bilan de l'assistant** when, for one of
these, at least 20 proposals were answered, 90% were accepted without edits, and none of that kind was
undone in 14 days. Nothing rises until you press **Autoriser** (`assistantAutonomyGrants`,
device-local). A proposal accepted and then undone does not count as accepted. A grant is listed on
the same screens with **Reprendre**. It ends by itself after two undos within 7 days, which is said
there until **Compris**, or after about eleven months (`GRANT_DAYS`, so that the undos that could end
it are still in the journal). After it is lost or taken back (`assistantAutonomyResets`), only later
answers count towards a new offer. "Moving a task" includes editing its title, notes, project and
context, and the offer says so.

### Learning from refusals

- The same change on the same task, refused in the last 14 days, is `suppressed`
  (`recently_dismissed`), whichever client asks (`src/domain/assistant/refusals.ts`). "Same change"
  means the same effect on the task as it is now: the version it was based on and fields that would not
  change do not count; another value, such as another list, is another change.
  "Not now" and "already done" do not count as a no.
- `get_assistant_context` gives this client's refusals of the last 30 days as counts by action and
  reason (`refusalCounts`), with no free text.
- Settings → **Bilan de l'assistant** (while the bridge is on) counts the changes made without asking and the accepted, refused, expired
  and undone suggestions of the last 30 days. Time saved is not estimated.
- The same card holds the plan's measures over the last 28 days (`assistantMeasures`,
  `src/domain/assistant/measures.ts`): days closed per week (since the first closed day of the
  period), median time to close the evening (from opening the screen, or from the first touch after
  half an hour away, to closing), suggestions of the assistant or the coach waiting past their date,
  share accepted among those decided (accepted then undone is not a yes), share of applied changes
  undone, and share of evenings a routine completed, among those it started: an evening where it never
  started is not seen here ([missed run](#notice-and-missed-run) shows it). The times are noted while
  **Préparer mes soirées** is on, in the browser storage of this device
  (`src/lib/assistant/evening-timing.ts`), never synced or backed up. A measure with nothing to measure
  shows "—".

## Coming back after a break

With **Préparer mes soirées** on (personal profile), `computeEngagement`
(`src/domain/assistant/engagement.ts`) reads closed days, completed tasks and focus sessions:

| State | Rule | What changes |
|---|---|---|
| `active` | A day closed in the last 2 days, or nothing done yet | Nothing |
| `not_logging` | No day closed for 3 days or more, but work in the last 3 days | The evening page asks for one line and **Clôturer la journée**; **Voir toute la page** opens the rest |
| `away` | Nothing done or closed for 3 days | The coach speaks once a day at most; an evening run prepares nothing in detail |
| `returning` | Opening the app while away, or after 10 days without closing one | The app opens on **Reprise** (`/reprise`) once per absence |

**Reprise** is offered once per absence. Pick up to three tasks that still matter (today's priorities),
set others aside to "Un jour peut-être" (with an undo while the screen is open, which also returns a
Planned task that had taken the place of one set aside), then **Reprendre aujourd'hui**
(`repriseDoneOn`, device-local), which ends the absence. Past days stay empty and are never marked as
failed. During an absence, one notification on day 3 and one on day 7, then silence: sent only while
you are not looking at the app, within the day's notification cap, and only if the app is running
(the state is read again every hour). `get_assistant_context` gives the state as `engagement` to a
client that reads tasks.

## The assistant screen

`/assistant` (personal profile, in the "today" group of the sidebar with the number of suggestions
waiting).

- **À décider:** proposals grouped by kind, each with what would change (before → after), the
  client's reason, and Accepter / Modifier / Refuser. With a card focused: `A` accepts, `E` edits,
  `R` refuses, arrows move. "Tout accepter" stays within a group. Refusing offers an optional
  reason. If the task changed since the proposal, the card says so and shows current values; only the
  "Accepter avec les valeurs actuelles" button applies to those (not `A`, not "Tout accepter"). An
  edit form keeps what you typed until the change applies.
- The in-app coach's pending suggestions are listed below, accepted through their usual path for the
  date they were made for, showing the note they would replace; those that need a review's draft link
  to the review.
- **Fait:** per run, undo one change or the whole run. A refused undo names what changed.
- **Historique:** who, what, when, why and the outcome, filterable by client.
- "Suspendre l'assistant" is at the top.

Today and the Evening page show the same proposal cards for the runs of their date, and nothing when
none waits. Model text is shown as plain text.

## Journal and undo

Every assistant write goes through `submitAssistantAction` (`src/lib/assistant/journal.ts`, shared
by both repositories). The bridge's [writing tools](llm-bridge.md#changing-tasks) call it. In one
transaction it:

1. checks the client is known and not revoked, then looks up `(client, idempotency key)`: a repeat
   returns the first result (`duplicate`);
2. checks the run and the request: only listed fields, known contexts and projects, real dates,
   `http(s)` links;
3. asks `decideAutonomy`, so a client with no right learns nothing about the data;
4. compares `expectedUpdatedAt` with the task: a difference is `stale`, never an overwrite;
5. applies with the writers the screens use (lifecycle events, Planned promotion), or stores a
   proposal that expires after 7 days;
6. records before and after values of every changed field, side effects included.

A change and its journal row are saved or lost together. A change can add a task, create a project,
or edit, complete or remove a task. An edit is classified from the task it leads to, and an Inbox
addition with a date counts as adding into a list. A client that may not read tasks gets ids and
dates back, never a row. Accepting a proposal rechecks the task; if it changed, the answer is
`stale` and the proposal stays.

**Undo** is a new write. Every changed field must still hold what the action wrote, otherwise the
whole action is refused with the current values. Status, list, completion, date and project are
checked as one group, and a task is not put back in a Planned queue whose project is gone. A row the
action created is deleted only while nothing else points at it: no tracked time, subtask, allocation
rule, today's priority, and for a project no task or recurrence. Then the old values are written back
and the action's lifecycle events are [voided](gtd.md#voided-events). The position in a Planned
queue is restored but never compared. A run is undone from the last change applied to the first.
Completing or removing a recurring task also moves its series, so it cannot be undone.

Retention, applied at startup and at each local day: old values are cleared after 30 days (which ends
undo), rows are deleted after 365 days, a run with no call for 30 minutes is `abandoned`.

The three tables are device-local: the journal never reaches a sync folder. Changes themselves sync
as usual, and you undo on the laptop where the assistant ran.

## Your day, reviews and questions

- **Priorities** apply at once only when nothing you picked would be replaced; otherwise they are
  proposed. Picks for a day to come are kept apart from today's (`upcomingPriorities`, this device
  only), so planning tomorrow leaves today alone. Undo restores the previous choice.
- **Metrics** are recorded only by a chatting client, from what you said. A value the app calculates
  (tasks, Pomodoros, or a health value of that day) is refused.
- **Drafts** (morning intention, tomorrow's focus, review sections) wait for you, show what they would
  replace and can be edited before accepting. The night reflection is never proposed.
- **Weekly objectives, goal evaluations and memories** always wait for you. An evaluation writes only
  what it gives, shows what it replaces and can be undone. Objectives and memories you change on their
  own screens once accepted: the journal offers no undo for them.
- **Questions** (at most three open per run) wait on the assistant screen. Your answer is saved by the
  app as your own entry: the metric or the principle of that day, or a question and answer line in
  the task's notes. No model is called. A value entered since the question was asked is never
  overwritten. A question you skip is dismissed; one nobody answers expires
  after seven days.

## The scheduled evening run

Settings → **Routine du soir** (personal profile, macOS) installs a launchd job that runs
`tools/trackdidia-loop.mjs` every day at `assistantEveningTime`. It needs the bridge on, **Préparer mes
soirées** and **Rester dans la barre** on, and `node` and `claude` on the user's shell path or in a usual
install folder. Claude Desktop's scheduled tasks are not
used: they would put your other servers and connectors beside your journal.

Installing creates (or renews) a `loop` client named "Routine du soir". Its token is stored in the macOS
Keychain through `security -i`, so it is never a process argument, and is shown to nobody. The app writes
the script and its configuration in `<app data>/loop/` (`loop.dev/` in development) and the job
(`<identifier>.evening-loop`, `.dev` added in development) in `~/Library/LaunchAgents/`. **Retirer**
removes the job, those files and the Keychain entry and revokes the client; so does turning **Préparer mes
soirées** or the bridge off, or switching to the work profile. A failed installation leaves neither a job
nor a client. Settings asks for a reinstall when the time or port changed, the app ships a newer script,
or `node` or `claude` moved.

A run:

1. Picks the evening: today from the planned time, yesterday until 03:00, otherwise nothing (a job
   missed during sleep and fired the next morning does nothing). It checks again after the steps below
   that can wait.
2. Reads the token from the Keychain and checks the bridge; if nothing listens and the app is not
   running, opens it hidden and waits up to 60 seconds.
3. Opens an `evening` run itself. The app refuses it when the routines are off, when a routine already
   completed that evening, or while another routine run for it is still active, so Claude is not started.
4. Starts Claude Code with `--strict-mcp-config --mcp-config <file naming the token variable>
   --setting-sources "" --tools "" --allowedTools <the tools the run needs, among this client's>
   --permission-mode dontAsk --no-session-persistence` and the [`evening_run`](llm-bridge.md#prompts)
   prompt. No shell, file or web tool exists in that session.
5. Stops it after 5 minutes and closes the run as failed if Claude left it open. Stopping the script
   stops Claude too.

The allowed tools are a fixed list per kind of run in the script. For the evening:
`get_assistant_context`, `get_day`, `list_tasks`, `change_tasks`, `set_day_priorities`, `propose_notes`,
`ask_user`, `finish_run` and, for a client given finance, `get_finance`, `list_finance_transactions` and
`change_finance`.

`loop.log` keeps the time, evening, status and duration of the last runs, never their content. Settings
shows the last one. What the run reads is sent to Anthropic through your own Claude Code sign-in; untick
sections on the client to narrow it. The rights and autonomy rules above apply unchanged: changes to
existing tasks wait for you, unless you granted that kind ([Earning autonomy](#earning-autonomy)).

Checked on macOS with a placeholder server and token (Claude Code 2.1.354): with these flags the session
lists only the server's tools, a tool outside `--allowedTools` is denied, the token is taken from the
environment, the Keychain item is readable from a launchd job and the sign-in works unattended.

### The morning plan

The same job can prepare today's [day plan](daily-routines.md#day-plan). The app asks it to when you
first look at it between 04:00 and 14:00 on a worked day that has no plan yet, once the bridge is
listening, with the job installed and up to date and no morning run completed or running today (twice
a day at most). A job installed before the morning plan existed is out of date and must be
reinstalled. The run (`--morning`) may use `get_assistant_context`, `get_day`, `list_tasks`,
`propose_day_plan` and `finish_run`, and follows the same steps and limits as the
evening run.

### Notice and missed run

When a routine's evening run completes, the app sends one desktop notification with counts only
(applied, to decide, questions), never a title. It waits for a running focus session to end, says
nothing once the day's coach notification cap (`aiPulseMaxNotificationsPerDay`) is reached, counts
toward that cap itself, and only announces a run that ended in the last hour. A notification the
system does not deliver is tried again at the next signal within that hour.

An hour after the installed job's time with no completed run, the
[prepared evening](daily-routines.md#prepared-evening) shows "L'assistant n'est pas passé" with the
last attempt's result and **Relancer**, which runs the same script once with `--now`. After midnight
and until 03:00 it still speaks of the evening before, so a time set late in the day is covered. It
says nothing while a run is being written (an open run that did something in the last 30 minutes).
**Relancer** is offered again once the attempt it started is logged. There is no notification for a
missed run.

## Sunday and the month, prepared

The same job prepares the reviews at `assistantWeeklyTime` (Settings → **Routine du soir**):

- **Week:** on Sunday, for the week that ended on Saturday; caught up until Tuesday when the Mac was off.
- **Month:** on the first Saturday, for the month before; caught up until Monday.

Missed runs are caught up when the job fires again, at the latest with that day's evening run. The app
refuses a second completed run by a routine for the same week or month. An installed job from before the
reviews must be reinstalled; Settings says so.

A run drafts notes ([`weekly_run`, `monthly_run`](llm-bridge.md#prompts)) and, for the week, at most
three objectives. Everything waits for you: it appears in its step of the guided review, below your own
notes, with the Sunday step holding what prepares the week to come. A scheduled run is refused a section
you already wrote in or one whose review is closed, keeps at most three objectives waiting over all
its tries, and never scores a goal. Accepting a draft in its step adds it after what you wrote there.
You close the review yourself. When
you chat with the assistant instead (`weekly_loop`, `monthly_loop`), it may still propose a rewrite.

## One voice

Once a routine completed its evening, week or month, the in-app coach writes nothing of its own for that
moment: no evening close brief, no evening pulse (`wind_down`) or its notification, and no automatic
weekly or monthly synthesis. The coach card then says so and offers **ask the coach**; what it wrote
before stays.

## Money in the evening and the reviews

With household finance on (personal profile):

- **Evening:** the prepared evening shows at most one card, only when something needs you, in this order: a
  cash shortfall forecast within 14 days, a recurring bill expected within 3 days, or an empty envelope. A
  bill can become an Inbox task with its date as deadline, on your tap. The task's title names the
  merchant, and tasks sync to the work profile like any other. A bill that already has its task is not
  offered again.
- **Week, "budget" step:** spending against what each envelope of the month the week ends in had
  (carried over plus assigned), what is left to categorize since the week's first day, and the accounts
  to update. Proposals of the weekly run wait here.
- **Month, "finances" step:** income, spending and net against the previous month, and recurring bills
  that are new or were paid another amount than the time before (`recurringChanges`, read from the
  payments: new means it came back a third time that month, or you added it from a first payment, on an
  account followed for 30 days before). Proposals of the monthly run wait here.

A scheduled run touches money only if its client has the finance sections ([rights](#what-a-client-may-read)):
the evening run may categorize transactions, the weekly run drafts the budget note and proposes at most two
moves to cover overspending, and the monthly run drafts the finances note with a budget for next month. The
[autonomy rules](#autonomy-rules) apply. Money text is descriptive: no investment, tax or credit advice.
With finance off, the steps look as before.

## Follow-ups

`change_tasks` can set who a task waits on and its follow-up date. The type `draft_follow_up` only
ever proposes a message ([autonomy rules](#autonomy-rules)). Accepted, it is added under the task's
notes, headed "Relance à envoyer (brouillon du AAAA-MM-JJ)"; the notes are kept as they are at that
moment. Nothing is ever sent: you copy the message yourself. One draft waits per task (a newer one
replaces it), none is asked while the notes already hold a draft for the follow-up that is due, and
refusing one keeps the others away for two weeks.

## Budget changes

Only on the `personal` profile with finance turned on, from a client that reads transactions. A
transaction of a hidden account does not exist for it.

- **A category applied on its own is stored with source `ai`, never `user`.** It locks nothing and
  teaches the merchant memory nothing. A category you chose, or that a rule or a learned merchant
  chose, is only ever proposed over.
- **Accepting a category** saves it as your choice through the screens' path, which teaches the
  merchant memory. Applying or accepting closes a suggestion waiting on the finance review screen.
- A merchant and category pair you refused in the last 90 days, there or here, is not proposed again.
  "Not now" and "already done" are not refusals of the pair, and refusals in a hidden account are
  ignored.
- **Assigning** states the full new amount, so a retry never adds it twice. Income categories and
  closed months are refused. Covering an overspent envelope changes both envelopes at once; a waiting
  cover shows the amount it would move, and accepting asks again if that amount changed.
- Up to 50 transactions of one merchant given the same category count as one change. The 50 hold over
  the client's whole day, not one run; beyond them the change is proposed. A day holds at most 500
  applied and 100 proposed categorizations.
- A category or an assignment is proposed when it would leave less than zero to assign, and less than
  before, in its own month, the next one or the current one.
- **Rules, splits, transfer links and recurring bills** are always proposed. An accepted rule comes
  after yours and applies as rules do; it rewrites no past transaction by itself.
- **Undo** puts back what the change caused: the category, both envelopes, or removes the rule,
  split, link or bill. It is refused when one of them changed since, once the month is closed, or when
  the category to restore is archived. The merchant memory is put back only while it still holds what
  the change taught it.
- No amount or merchant is written to logs or notifications.

