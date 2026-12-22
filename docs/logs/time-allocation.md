# Time allocation log

Back to [Documentation Log](../log.md). Canonical page:
[time-allocation.md](../time-allocation.md).

| Date | Change | Canonical pages | Evidence |
|---|---|---|---|
| 2026-12-22 | The AI pass uses the provider chosen in Settings and says why a subscription call failed | [time-allocation.md](../time-allocation.md#ai-residue-opt-in) | `ai-residue.test.ts`, `subscription.test.ts` |
| 2026-12-22 | The prepared evening shows the day's time by project and confirms only blocks with nothing guessed in them, as one undoable batch | [time-allocation.md](../time-allocation.md#from-the-evening) | `DayTime.test.tsx` |
| 2026-12-10 | Fourth review fix: an "À vérifier" suggestion for a merged run names a task only when its slots agree. | [time-allocation.md](../time-allocation.md) | `engine.test.ts` |
| 2026-12-10 | Third review fix: commit-subject words naming two tasks leave the project only (two projects suggest nothing), and a task named inside a filled hole counts toward the block's agreement. | [time-allocation.md](../time-allocation.md) | `engine.test.ts` |
| 2026-12-10 | Second review fixes: keywords naming two tasks leave the project only; a task picked by hand is never merged away; a late retry no longer replaces a newer run. | [time-allocation.md](../time-allocation.md) | `engine.test.ts`, `TimeAllocationPage.test.tsx` |
| 2026-12-10 | Review fixes: the AI pass sends nothing read in a private title; two disagreeing tasks leave the block on its project; the page never shows another day's entries under the selected date and freezes corrections while a confirmation is saving. | [time-allocation.md](../time-allocation.md) | `ai-residue.test.ts`, `engine.test.ts`, `TimeAllocationPage.test.tsx` |
| 2026-12-10 | Privacy and confidence fixes: private conversation names are stored only as hashed signal keys with a generic reason detail; title rule patterns and keyword words are no longer copied onto entries; a neighbour suggestion is never more confident than its strongest source. | [time-allocation.md](../time-allocation.md) | `src/domain/time-allocation/privacy.test.ts`, `engine.test.ts`, `signals.test.ts` |
| 2026-12-10 | "Remplir ma journée": RescueTime interval data becomes proposed 5-minute-aligned time entries per project (rules, history, heuristics, git commits, neighbours), with a preview, one-click corrections and rules, confirm/undo, an evaluation bench and an opt-in redacted AI pass. Migration 51 (`time_entries`, `time_allocation_rules`, device-local), five `timeAllocation*` settings, native `git_log_commits`, route `/temps`. | [time-allocation.md](../time-allocation.md), [storage-and-backups.md](../storage-and-backups.md), [architecture.md](../architecture.md), [ai-settings-and-privacy.md](../ai-settings-and-privacy.md) | `src/domain/time-allocation/*.test.ts`, `src/lib/time-allocation/*.test.ts`, `repository.contract.ts`, `src/pages/TimeAllocationPage.test.tsx`, `src-tauri/src/git_log.rs` |
