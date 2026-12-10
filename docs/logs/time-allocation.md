# Time allocation log

Back to [Documentation Log](../log.md). Canonical page:
[time-allocation.md](../time-allocation.md).

| Date | Change | Canonical pages | Evidence |
|---|---|---|---|
| 2026-12-10 | "Remplir ma journée": RescueTime interval data becomes proposed 5-minute-aligned time entries per project (rules, history, heuristics, git commits, neighbours), with a preview, one-click corrections and rules, confirm/undo, an evaluation bench and an opt-in redacted AI pass. Migration 51 (`time_entries`, `time_allocation_rules`, device-local), five `timeAllocation*` settings, native `git_log_commits`, route `/temps`. | [time-allocation.md](../time-allocation.md), [storage-and-backups.md](../storage-and-backups.md), [architecture.md](../architecture.md), [ai-settings-and-privacy.md](../ai-settings-and-privacy.md) | `src/domain/time-allocation/*.test.ts`, `src/lib/time-allocation/*.test.ts`, `repository.contract.ts`, `src/pages/TimeAllocationPage.test.tsx`, `src-tauri/src/git_log.rs` |
