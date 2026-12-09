# Health sources log

Back to [Documentation Log](../log.md). Canonical page:
[health-sources.md](../health-sources.md).

| Date | Change | Canonical pages | Evidence |
|---|---|---|---|
| 2026-12-09 | Review fixes: `fetchedAt` and sleep timing require explicit-timezone, real-calendar ISO timestamps (an invalid sleep period becomes no timing and the merge falls back); SQLite batches are snapshotted before queueing and range reads are serialized with writes; the privacy section now states that full backups, including ones in cloud-managed folders, contain these tables. | [health-sources.md](../health-sources.md) | `src/domain/health.ts`, `src/lib/storage/tauri-sqlite-repository.ts`, `src/lib/storage/repository.contract.ts` |
| 2026-12-09 | Storage and merge engine for Oura / Google Health data: migration 50 `create_health_sources` (`health_daily_records`, `health_connections`), repository methods on both repositories, `healthMergePreferences` setting, pure per-metric merge with defaults and disagreement thresholds. Tables and setting are device-local (not synced) and covered by `VACUUM INTO` backups. No provider client or UI yet. | [health-sources.md](../health-sources.md), [storage-and-backups.md](../storage-and-backups.md), [multi-device-sync.md](../multi-device-sync.md) | `src/domain/health.ts`, `src/domain/health.test.ts`, `src/lib/storage/health-*.ts`, `src/lib/storage/repository.contract.ts`, migration `create_health_sources` |
