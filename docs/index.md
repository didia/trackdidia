# TrackDidia Documentation Index

Canonical knowledge base for contributors and coding agents. Start with
[`AGENTS.md`](../AGENTS.md), then use this page to find the detailed subsystem.

Chronological documentation activity is recorded in domain logs under
[`logs/`](logs/); [`log.md`](log.md) is the index of those logs.

## Platform

| Page | Scope |
|---|---|
| [architecture.md](architecture.md) | Product shape, stack, route catalog, boot sequence, repository abstraction, data flows |
| [storage-and-backups.md](storage-and-backups.md) | SQLite schema and migrations, app-data paths, settings, backups, recovery constraints |
| [conventions.md](conventions.md) | File placement, implementation contracts, dates, testing, verification workflow |
| [desktop-builds.md](desktop-builds.md) | Local web/Tauri development, native permissions, production builds, release safety |

## Product domains

| Page | Scope |
|---|---|
| [daily-routines.md](daily-routines.md) | Today dashboard, morning/evening rituals, metrics, principles, history |
| [reviews-and-goals.md](reviews-and-goals.md) | Sunday-to-Saturday summaries, monthly ritual, annual goal sources and evaluations |
| [commitments.md](commitments.md) | Year plan (`/plan`), daily commitments grouped from principles, adherence and coverage, weekly responsibilities and hours, AI-assisted work, plan file import |
| [gtd.md](gtd.md) | Buckets, contexts, projects, task lifecycle events, Google Tasks import, daily counts |
| [recurrences-and-pomodoro.md](recurrences-and-pomodoro.md) | Recurrence templates/generation/previews and Pomodoro sessions/segments/notifications |
| [ai-settings-and-privacy.md](ai-settings-and-privacy.md) | Local/AI coaching, OpenRouter request data, relationship draws, debug and settings |
| [time-allocation.md](time-allocation.md) | "Remplir ma journée": RescueTime interval import, the allocation engine, preview and corrections, rules, confirmation and undo, evaluation, git commit reader, opt-in AI pass, privacy |
| [calendar-sync.md](calendar-sync.md) | Disabled-by-default one-way TrackDidia → Google Calendar sync (promotion capture, reconciler, Settings card) |
| [llm-bridge.md](llm-bridge.md) | Disabled-by-default local MCP endpoint (`127.0.0.1`, one token per client) that lets an LLM client list projects/contexts and add tasks to the Inbox or a project; Rust transport, TypeScript tools, Settings card, stdio adapter |
| [assistant.md](assistant.md) | The assistant: what outside clients may do, autonomy rules and limits, settings |
| [finance.md](finance.md) | Household finance domain: schema, import/dedupe/transfer detection, the classification pipeline (rules/memory/seeds/AI), the zero-based envelope budget model, net worth/cash flow/reports/recurring-bill detection/daily balance snapshots, proactive runout/cash-flow forecasting and alerts with a rate-limited desktop notification, optional AI merchant categorization (`finance_categorization`), repository contract, and the accounts/import/transactions/budget/reports/review/rules screens behind `financeEnabled` (all 8 phases shipped) |
| [health-sources.md](health-sources.md) | Oura Ring, Google Health and RENPHO daily records, weight page and its smoothed trend, per-metric source precedence and merge engine (defaults, disagreement thresholds), connection state, sync, the Settings connection/precedence/preview UI, daily-metric suggestions, device-local storage and privacy |
| [multi-device-sync.md](multi-device-sync.md) | Opt-in desktop folder sync: profiles, setup, automatic and manual synchronization, conflict handling, safety and limits; links to the engine, bundle format and folder transport |

## Source map

| Concern | Primary source |
|---|---|
| Health sources (types, merge engine, suggestions, stores) | `src/domain/health.ts`, `src/domain/health-suggestions.ts`, `src/lib/storage/health-days.ts`, `src/lib/storage/health-sqlite-store.ts`, `src/lib/storage/health-memory-store.ts` |
| Commitments and year plan | `src/domain/commitments.ts`, `src/domain/year-plan-file.ts`, `src/components/commitments/`, `src/pages/YearPlanPage.tsx` |
| Routes | `src/App.tsx` |
| Time allocation (engine, services, screen, git reader) | `src/domain/time-allocation/`, `src/lib/time-allocation/`, `src/pages/TimeAllocationPage.tsx`, `src-tauri/src/git_log.rs` |
| Global startup and settings | `src/app/app-context.tsx` |
| Domain models | `src/domain/types.ts` |
| Daily formulas | `src/domain/daily-entry.ts` |
| Weekly formulas | `src/domain/weekly-review.ts` |
| Monthly formulas | `src/domain/monthly-review.ts` |
| Annual goal sources | `src/domain/annual-goals.ts` |
| Repository API | `src/lib/storage/repository.ts` |
| SQLite schema/migrations | `src/lib/storage/migrations/index.ts` |
| Browser preview storage | `src/lib/storage/memory-repository.ts` |
| Native data paths | `src-tauri/src/main.rs` |
| Desktop configuration | `src-tauri/tauri.conf.json` |
| LLM bridge (MCP endpoint, tools, Settings card) | `src-tauri/src/llm_bridge.rs`, `src/lib/llm-bridge/`, `src/app/use-llm-bridge.ts`, `src/components/settings/LlmBridgeSection.tsx` |
| Assistant (rights, rules) | `src/domain/assistant/` |
| Finance domain types | `src/domain/finance.ts` |
| Finance SQLite/memory stores | `src/lib/storage/finance-sqlite-store.ts`, `src/lib/storage/finance-memory-store.ts` |
| Finance pure engines (money, CSV, dedupe, transfers, import mapping, classification, seed heuristics) | `src/lib/finance/` |
| Finance derived-balance arithmetic | `src/domain/finance/account-balance.ts` |
| Finance budget engine (envelopes, Ready to Assign, rollover, quick actions) | `src/domain/finance/budget.ts` |
| Finance net worth / cash flow / reports engines | `src/domain/finance/net-worth.ts`, `src/domain/finance/cash-flow.ts`, `src/domain/finance/reports.ts` |
| Finance recurring-bill detection | `src/lib/finance/recurring-detection.ts` |
| Finance forecasting and alerts engine | `src/domain/finance/forecast.ts` |
| Finance alert notification policy | `src/lib/finance/alert-notification-policy.ts` |
| Finance Today alerts card | `src/components/FinanceAlertsCard.tsx` |
| Finance screens | `src/pages/FinanceOverviewPage.tsx`, `FinanceAccountsPage.tsx`, `FinanceImportPage.tsx`, `FinanceTransactionsPage.tsx`, `FinanceBudgetPage.tsx`, `FinanceReportsPage.tsx`, `FinanceReviewPage.tsx`, `FinanceRulesPage.tsx`, `src/components/finance/FinanceTabs.tsx` |
| Multi-device sync: bundle format, folder transport, enable flow, gate, Settings card, `/sync` page | `src/lib/sync/bundle.ts`, `src/lib/sync/transport-folder.ts`, `src/lib/sync/sync-service.ts`, `src/lib/sync/gate.ts`, `src/app/use-multi-device-sync.ts`, `src/components/settings/MultiDeviceSyncSection.tsx`, `src/pages/SyncPage.tsx` |
| Finance AI categorization (`finance_categorization` surface) | `src/lib/ai/finance-categorization-service.ts`, `src/lib/ai/finance-categorization-loader.ts`, `src/lib/ai/context/finance-categorization-snapshot.ts`, `src/lib/ai/proposals/finance-categorization-schema-prompt.ts`, `src/lib/ai/proposals/finance-categorization-validator.ts` |

## Reading paths

For a feature change:

```text
AGENTS.md
  -> relevant product page
  -> architecture/conventions
  -> implementation and tests
```

For a data or release change:

```text
AGENTS.md
  -> storage-and-backups
  -> desktop-builds
  -> SQLite migrations / Tauri configuration
```

## Documentation boundaries

- `docs/` describes the current application.
- [`PRD.md`](../PRD.md) is a historical roadmap and may contain unshipped ideas.
- [`README.md`](../README.md) is the short entry point, not the complete technical
  reference.
