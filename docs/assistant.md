# Assistant

The assistant is what outside clients may do in TrackDidia: an LLM client chatting with you, a
scheduled loop, an email triage. It reaches the app through the local
[LLM bridge](llm-bridge.md). Nothing here is on unless you turn the bridge on. The roadmap is
[specs/todo/assistant-driven.md](../specs/todo/assistant-driven.md); this page describes only what
is shipped.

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
50 transactions of one merchant or one leaving less than zero to assign.

Settings (device-local, never synced): `assistantPaused`, `assistantAutonomy`,
`assistantLoopsEnabled`, `assistantEveningTime` (20:30), `assistantWeeklyTime` (08:00, Sunday).

## Journal and undo

Every assistant write goes through `submitAssistantAction` (`src/lib/assistant/journal.ts`, shared
by both repositories). No bridge tool calls it yet. In one transaction it:

1. looks up `(client, idempotency key)`: a repeat returns the first result (`duplicate`);
2. checks the client, the run and the request;
3. compares `expectedUpdatedAt` with the task: a difference is `stale`, never an overwrite;
4. asks `decideAutonomy`;
5. applies with the writers the screens use (lifecycle events, Planned promotion), or stores a
   proposal that expires after 7 days;
6. records before and after values of every changed field, side effects included.

A change and its journal row are saved or lost together. A change can add a task, create a project,
or edit, complete or remove a task. Accepting a proposal rechecks the task; if it changed, the answer
is `stale` and the proposal stays.

**Undo** is a new write. Every changed field must still hold what the action wrote, otherwise the
whole action is refused with the current values. Then the old values are written back, the action's
lifecycle events are [voided](gtd.md#voided-events), and a row it created is deleted (a project only
while it has no task). A run is undone from last to first. Completing or removing a recurring task
also moves its series, so it cannot be undone.

Retention, applied at startup and at each local day: old values are cleared after 30 days (which ends
undo), rows are deleted after 365 days, a run with no call for 30 minutes is `abandoned`.

The three tables are device-local: the journal never reaches a sync folder. Changes themselves sync
as usual, and you undo on the laptop where the assistant ran.
