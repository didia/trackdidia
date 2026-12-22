# GTD log

Back to [Documentation Log](../log.md). Canonical page: [gtd.md](../gtd.md).

| Date | Change | Canonical pages | Evidence |
|---|---|---|---|
| 2026-12-22 | A follow-up that has come shows on Today; moving to Waiting For records an event | `docs/gtd.md` | `src/domain/today-tasks.test.ts`, `src/lib/gtd/waiting-event.test.ts` |
| 2026-12-22 | A task can carry an estimated duration, with a suggestion from the project's focus time | `docs/gtd.md` | `src/domain/task-estimate.test.ts` |
| 2026-12-22 | Search from capture includes finished tasks and journal notes | `docs/gtd.md` | `src/domain/search.ts` |
| 2026-12-22 | Waiting For records who and when to follow up | `docs/gtd.md` | `src/components/GtdTaskCard.tsx` |
| 2026-12-22 | Each project has its own page | `docs/gtd.md` | `src/pages/ProjectsPage.tsx` |
| 2026-12-22 | Waiting For rows show how long ago they were noted | `docs/gtd.md` | `src/components/gtd/BucketTaskListPage.tsx` |
| 2026-12-22 | Someday has a keep/activate/drop pass; References show note excerpts | `docs/gtd.md` | `src/components/gtd/SomedayPass.tsx` |
| 2026-12-22 | GTD health report, `/gtd-health` page and Next Actions line | `docs/gtd.md` | `lib/gtd/health-report.ts`, `pages/GtdHealthPage.tsx` |
| 2026-12-22 | Moving a task to another list is confirmed and can be undone | `docs/gtd.md` | `src/components/gtd/GtdTaskList.tsx` |
| 2026-12-22 | The check circle fills and the row fades before completing; no motion when reduce-motion is on | `docs/gtd.md` | `src/components/GtdTaskCard.tsx` |
| 2026-12-22 | Lifecycle events can be voided (`event_voided`); counts and views read the effective ledger | `docs/gtd.md` | `engine.ts`, `void-events.test.ts` |
| 2026-12-22 | Quick capture reads `#projet`, `@contexte` and a trailing French date | `docs/gtd.md` | `capture-syntax.ts`, `QuickCapture.tsx` |
| 2026-12-22 | The ⌘K window also searches pages, projects and open tasks | `docs/gtd.md` | `search.ts`, `QuickCapture.tsx` |
| 2026-12-21 | Projects sort by recent activity and flag active ones left 30 days | `docs/gtd.md` | `project-activity.ts`, `ProjectsPage.tsx` |
| 2026-12-21 | Project cards show Terminer; pause, resume and remove move to a ⋯ menu | `docs/gtd.md` | `ProjectsPage.tsx` |
| 2026-12-22 | Inbox items can be clarified one at a time with single keys | `docs/gtd.md` | `ClarifyInbox.tsx` |
| 2026-12-22 | Week view is a seven-column calendar with drag to reschedule | `docs/gtd.md` | `WeekCalendar.tsx` |
| 2026-12-22 | Task lists take J/K or arrows, E to complete, F for a Pomodoro | `docs/gtd.md` | `GtdTaskList.tsx`, `GtdTaskList.test.tsx` |
| 2026-12-22 | Scheduled shows all active deadlines; Next Actions remembers filters and sort | `docs/gtd.md` | `ScheduledPage.tsx`, `NextActionsPage.tsx` |
| 2026-12-21 | Next Actions groups overdue and due-today work first and highlights actions older than 30 days | `docs/gtd.md` | `NextActionsPage.tsx`, `GtdTaskCard.tsx`, tests |
| 2026-12-21 | New Terminées page: search finished tasks and redo one as a fresh Next Action | `docs/gtd.md` | `CompletedPage.tsx`, `CompletedPage.test.tsx` |
| 2026-12-21 | Projects flag "Sans prochaine action" and add one from the card | `docs/gtd.md` | `ProjectsPage.tsx`, `ProjectsPage.test.tsx` |
| 2026-12-21 | ⌘K quick capture from any page; focus moves to the next row after a completion or removal | `docs/gtd.md` | `QuickCapture.tsx`, `GtdTaskList.tsx`, tests |
| 2026-12-21 | Compact task rows (round check, one-line meta, actions on hover), one toolbar instead of three cards on Inbox, Next Actions, Waiting For and Someday, quieter bulk bar; the first Next Actions task moved from 1,093 px to 587 px | `docs/gtd.md` | `GtdTaskCard.tsx`, `GtdTaskList.tsx`, `NextActionsPage.tsx`, `BucketTaskListPage.tsx`, `styles.css` |
| 2026-12-21 | Scheduled opens on "À venir" (next 30 days, empty days skipped) instead of an empty today | `docs/gtd.md` | `ScheduledPage.tsx`, `ScheduledPage.test.tsx` |
| 2026-12-21 | Completing or removing a task shows an Undo toast for 6 s; the write happens after the window | `docs/gtd.md`, `docs/conventions.md` | `src/app/toast.tsx`, `GtdTaskList.tsx`, `GtdTaskList.test.tsx` |
| 2026-12-21 | Inbox, Waiting For, Someday, Next Actions and new-project capture fields add on Enter and keep the cursor in the field | `docs/conventions.md` | `QuickAddForm.tsx`, `BucketTaskListPage.tsx`, `NextActionsPage.tsx`, `ProjectsPage.tsx` |
| 2026-12-21 | An open task card keeps its unsaved draft when the workspace reloads after another task changes; it resets only when its own content changed | `docs/gtd.md` | `GtdTaskCard.tsx`, `GtdTaskCard.test.tsx` |
| 2026-10-23 | Relationship draws are deterministic: the activity is a seeded pick over the list (seed `<category>:<date>`, FNV-1a then mulberry32) and the task id is `task:relationship-draw:<category>:<date>`, so two personal laptops that draw the same day create the identical row; a day that already has a row for that category/date (any status) is marked processed without creating another. Earlier draws keep their random ids and merge through canonical identity. | [gtd.md](../gtd.md), [storage-and-backups.md](../storage-and-backups.md) | `src/lib/relationship-draws.ts`, `relationship-draws.test.ts`, `relationship-draw-generation.test.ts`, `relationship-draws.sync.test.ts` |
| 2026-10-21 | `buildLifecycleEvents` gives the events of a recurring instance whose due date moves backwards (generator pull-back on a laptop whose local day is behind) a stable `dedupe_key`, so repeated pull-backs, which sync restores and re-triggers, no longer append a permanent event each time. Every other write is unchanged. | [gtd.md](../gtd.md), [storage-and-backups.md](../storage-and-backups.md) | `src/lib/gtd/engine.ts`, `engine.test.ts`, `gtd-semantics.scenarios.test.ts` |
| 2026-10-12 | Tasks can carry an `http(s)` `sourceUrl` (set through the LLM bridge); the task card shows a Source button. Email-triage task provenance is now legacy. | `docs/gtd.md` | `src/components/GtdTaskCard.tsx` |
| 2026-10-12 | `buildLifecycleEvents` now dates `task_created`/`task_completed`/related events with the local calendar day (`toLocalDateString`) instead of a UTC `slice(0, 10)`; in the evening (after UTC midnight) new tasks were dated a day ahead and missed the local-day daily stats | `docs/gtd.md` | `src/lib/gtd/engine.ts`, `src/lib/gtd/engine.test.ts` |
| 2026-10-08 | Documented LLM-bridge task provenance (`source: manual`, `sourceExternalId` `llm:<id>`, Inbox default) | `docs/gtd.md`, `docs/llm-bridge.md` | `src/lib/llm-bridge/tools.ts` |
| 2026-10-03 | `listTasks`, daily stats/breakdown, and Pomodoro stats no longer reconcile on read; `reconcileDay` is the explicit entry point (recurrences, Scheduled promotion, carryover back-filled for the most recent Sunday via `getWeekStartSunday` and never for a future Sunday, expired Pomodoros); reads no longer backfill carryover when a Sunday is viewed; GTD mutation reloads, recurrence template save/resume, and accepted AI task proposals reconcile explicitly ([#110](https://github.com/didia/trackdidia/issues/110)) | `docs/gtd.md`, `docs/recurrences-and-pomodoro.md` | `src/lib/gtd/reconcile.ts`, `use-gtd.ts`, `RecurrencesPage.tsx`, `apply-proposal.ts`, `repository.contract.ts` |
| 2026-10-03 | Extracted shared GTD mutation rules: `applyScheduleChange` (repositories + AI schedule accept), `assertPlannedTaskActionable`/`assertPlannedProjectActive`, `selectTasksForBucketNormalization`, and `planGoogleRecurringCollapse`; documented that startup bucket normalizations bypass lifecycle events and that relationship-draw tasks are stamped at UTC midnight of the draw date. Behavior unchanged apart from collapse matching against a working copy in SQLite (parity with Memory) | `docs/gtd.md` | `src/lib/gtd/schedule.ts`, `bucket-normalization.ts`, `google-recurring-collapse.ts`, `planned.ts`, `relationship-draws.ts` |
| 2026-09-29 | Inbox, Waiting For, Someday/Maybe, and References pages now share `BucketTaskListPage`; routes, i18n keys, and behavior unchanged | `docs/gtd.md` | `src/components/gtd/BucketTaskListPage.tsx` |
| 2026-09-29 | Task-list UI refactor: `GtdTaskList` replaces 11 inline `GtdTaskCard` wirings, bucket label keys centralized in `src/lib/gtd/labels.ts`, context create/rename extracted to `TaskContextEditor`, and repositories/card reuse `RecurringTaskChanges`/`RecurringEditScope`; no behavior change | `docs/gtd.md` | `src/components/gtd/`, `src/lib/gtd/labels.ts`, `GtdTaskCard.tsx` |
| 2026-09-29 | `useGtdWorkspace` refactor: single mutate-then-reload helper; bulk bucket-move skip rules moved to pure `planBulkBucketMove`; `load()` no longer repeats recurrence generation and Scheduled promotion already performed by `listTasks` (relationship generation stays, since `listTasks` does not do it) | `docs/gtd.md` | `src/app/use-gtd.ts`, `src/lib/gtd/bulk-move.ts` |
| 2026-09-27 | Sunday added-count uses lifecycle events so a later recurrence reusing a task ID cannot revive a stale carryover after an earlier completion | `docs/gtd.md` | `wasClosedBeforeLocalDay`, `buildDailyTaskStats` |
| 2026-09-27 | Sunday added-count ignores tasks completed or cancelled before that day, so an early carryover event cannot keep last week's finished work in the starting pile | `docs/gtd.md` | `countsAsAddedOnDate`, `buildDailyTaskStats` |
| 2026-09-25 | Daily stats generate recurrences only through local today and skip weekly carryover for a future Sunday | `docs/gtd.md`, `docs/recurrences-and-pomodoro.md` | `computeDailyTaskStats`, `recurrenceGenerationHorizon` |
| 2026-09-21 | Daily `tasksAdded` no longer counts `task_scheduled_for_day` or Scheduled carryover; Scheduled work counts only on Next Action entry or in-place completion | `docs/gtd.md` | `isDailyAddedEvent`, `buildDailyTaskStats`, `buildDailyTaskBreakdown` |
| 2026-09-11 | Next Actions collapsed cards show calendar-day age since the task entered the bucket | `docs/gtd.md` | `nextActionAgeDays`, `GtdTaskCard`, `listTaskEvents` |
| 2026-09-11 | Next Actions defaults to FIFO order by `createdAt` (oldest first), with deadline and last-update sorts still available | `docs/gtd.md` | `sortNextActionTasks`, `NextActionsPage.tsx` |
| 2026-09-08 | Tasks may use `source = email_triage`, nullable `sourceUrl`, and external id `email-triage:<accountId>:<conversationKey>` | `docs/gtd.md`, `docs/email-triage.md` | `src/domain/types.ts`, migration 29 |
| 2026-09-07 | Active Scheduled tasks whose local date is today or earlier auto-promote to Next Actions after due recurrence generation, including when the local day rolls over in an already-mounted view | `docs/gtd.md` | `src/lib/gtd/scheduled.ts`, `promoteDueScheduledTasks`, `use-local-day-reconciliation.ts`, bootstrap / GTD load / Pomodoro / daily stats |
| 2026-09-06 | Added the project-only `planned` bucket with ordered `plannedOrder`, reused `scheduledFor` display, manual Promote/Move up/Move down actions, and automatic single-task promotion when a project has zero active next actions | `docs/gtd.md`, `docs/storage-and-backups.md` | `src/lib/gtd/planned.ts`, migration 26, `ProjectsPage.tsx`, `GtdTaskCard.tsx`, `ScheduledPage.tsx` |
| 2026-09-04 | Removed the one-time bundled `Tasks.json` bootstrap/Settings re-import; import helpers remain for in-memory payloads | `docs/gtd.md`, `docs/architecture.md`, `docs/ai-settings-and-privacy.md` | `app-context.tsx`, `SettingsPage.tsx` |
| 2026-09-04 | Collapsed task summary reads the persisted assignment, nested project-card tasks omit the repeated project title, and `formatAssociationCopy` is shared with project cards | `docs/gtd.md` | `formatAssociationCopy`, `hideProjectTitle`, `GtdTaskCard` |
| 2026-09-03 | Tasks with no stored contexts inherit their project's contexts for collapsed-card labels and context filters | `docs/gtd.md` | `effectiveTaskContextIds`, `GtdTaskCard`, Next Actions / Waiting For / Someday filters |
| 2026-09-03 | Collapsed `GtdTaskCard` shows the assigned project title before contexts; `Sans contexte` only when neither is set | `docs/gtd.md` | `formatAssociationCopy`, `GtdTaskCard` |

## Entry template

```text
YYYY-MM-DD | <concise behavior/documentation change> | <canonical docs> | <code, test, issue, or plan evidence>
```
