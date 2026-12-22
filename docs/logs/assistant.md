# Assistant log

Back to [Documentation Log](../log.md). Canonical page:
[assistant.md](../assistant.md).

| Date | Change | Canonical pages | Evidence |
|---|---|---|---|
| 2026-12-22 | "Bilan de l'assistant" shows the plan's measures, with their targets; the evening screen notes when it was started and closed. | [assistant.md](../assistant.md) | `measures.test.ts`, `evening-timing.test.ts` |
| 2026-12-22 | Morning run: the app asks the installed job to prepare the day plan at your first look; new `propose_day_plan` tool and `morning_run` prompt. | assistant, llm-bridge, daily-routines | `day-tools.test.ts`, `use-morning-run.test.ts` |
| 2026-12-22 | The assistant can set follow-up fields and prepare a follow-up message under a task's notes | `docs/assistant.md` | `src/lib/llm-bridge/change-tools.test.ts` |
| 2026-12-22 | The in-app coach stays silent for an evening, week or month a routine already prepared. | [assistant.md](../assistant.md#one-voice) | `src/lib/assistant/routine-ran.ts`, `coach-pulse-loader.test.ts` |
| 2026-12-22 | Money in the prepared evening (one card) and in the weekly and monthly review steps; scheduled runs may sort transactions and draft the money notes. | [assistant.md](../assistant.md#money-in-the-evening-and-the-reviews) | `src/domain/finance-review.ts` and its tests, `EveningFinanceCard.test.tsx`, `review-drafts.test.ts`, `prompts.test.ts` |
| 2026-12-22 | The scheduled job also prepares the review of the ended week and month; drafts wait in their review step. | [assistant.md](../assistant.md#sunday-and-the-month-prepared) | `tools/trackdidia-loop.mjs` and its tests, `evening_loop.rs`, `review-drafts.test.tsx` |
| 2026-12-22 | Absences are recognized: a one-line evening, a quieter coach and routine, a restart screen and two reminders | [assistant.md](../assistant.md#coming-back-after-a-break) | `engagement.test.ts`, `ReprisePage.test.tsx`, `Engagement.test.tsx`, `EveningClosurePage.prepared.test.tsx` |
| 2026-12-22 | A routine can earn "apply and report" after enough proposals accepted as they were, confirmed by you; two undos in a week take it back | [assistant.md](../assistant.md#earning-autonomy) | `earned.test.ts`, `EarnedAutonomy.test.tsx`, `assistant-journal.test.ts` |
| 2026-12-22 | A change refused on a task is not proposed again for 14 days; the context gives refusal counts instead of texts; Settings shows what became of suggestions | [assistant.md](../assistant.md#learning-from-refusals) | `refusals.test.ts`, `AssistantReviewSection.test.tsx` |
| 2026-12-22 | One notification after the evening run, counts only; a missed run is said on the Evening page with a retry. | [assistant.md](../assistant.md#notice-and-missed-run) | `src/domain/assistant/evening-run.ts`, `LoopNotice.tsx`, `MissedRun.tsx` and their tests |
| 2026-12-22 | Scheduled evening run: launchd job, Keychain token, Claude Code closed to TrackDidia's tools, one completed run per evening, last result in Settings. | [assistant.md](../assistant.md#the-scheduled-evening-run) | `tools/trackdidia-loop.mjs` and its tests, `src-tauri/src/evening_loop.rs`, `EveningLoopSection.test.tsx` |
| 2026-12-22 | Tightened budget changes: merchant limit over the day, raw daily caps, proposal when less than zero would remain to assign, rule and memory categories protected, cover amount shown and re-checked, undo refused on an archived category. | [assistant.md](../assistant.md#budget-changes) | `src/lib/assistant/finance-actions.ts`, `journal.ts`, `src/lib/storage/assistant-finance.test.ts` |
| 2026-12-22 | Budget changes go through the journal, with undo of the merchant memory and both envelopes | `docs/assistant.md` | `finance-actions.ts`, `assistant-finance.test.ts`, `finance-change-tools.test.ts` |
| 2026-12-22 | Review fixes: tomorrow's priorities kept apart, evaluations write only what they give and can be undone, a late answer never overwrites, a newer draft replaces the waiting one | `docs/assistant.md` | `lib/assistant/day-actions.ts`, `day-tools.test.ts` |
| 2026-12-22 | Priorities, metrics, drafts and review items go through the journal; questions are answered on the assistant screen | `docs/assistant.md` | `lib/assistant/day-actions.ts`, `assistant-journal.test.ts`, `AssistantPage.test.tsx` |
| 2026-12-22 | Bridge writes are journaled; daily limits across runs | `docs/assistant.md` | `lib/assistant/journal.ts`, `lib/llm-bridge/change-tools.ts` |
| 2026-12-22 | Finance sections have read tools; accounts can be hidden | `docs/assistant.md` | `lib/llm-bridge/finance-tools.ts`, `LlmBridgeSection.tsx` |
| 2026-12-22 | The private sections now have tools | `docs/assistant.md` | `lib/llm-bridge/snapshot-tools.ts` |
| 2026-12-22 | The `/assistant` screen, sidebar count, and the same cards on Today and Evening | `docs/assistant.md`, `docs/architecture.md` | `pages/AssistantPage.tsx`, `components/assistant/*`, `app/use-assistant-inbox.ts` |
| 2026-12-22 | Clients of the bridge: presets, read sections, tool groups, pause | `docs/assistant.md`, `docs/llm-bridge.md` | `domain/assistant/rights.ts`, `lib/assistant/clients.ts` |
| 2026-12-22 | Journal, transaction and undo (migration 52); no bridge tool uses it yet | `docs/assistant.md`, `docs/storage-and-backups.md` | `lib/assistant/journal.ts`, `assistant-journal.test.ts` |
| 2026-12-22 | Autonomy rules, limits and assistant settings (device-local); nothing calls them yet | `docs/assistant.md` | `domain/assistant/policy.ts` |
