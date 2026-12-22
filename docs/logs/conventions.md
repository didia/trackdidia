# Conventions log

Back to [Documentation Log](../log.md). Canonical page:
[conventions.md](../conventions.md).

| Date | Change | Canonical pages | Evidence |
|---|---|---|---|
| 2026-12-22 | A shared set of text sizes and corner radii; cards inside panels are flat | `docs/conventions.md` | `src/styles.css` |
| 2026-12-22 | Settings sections show when they have unsaved changes | `docs/conventions.md` | `src/components/settings/UnsavedMark.tsx` |
| 2026-12-22 | Loading placeholders keep the layout; list empty states say what to do next | `docs/conventions.md` | `src/components/PageLoading.tsx` |
| 2026-12-22 | Remaining raw `YYYY-MM-DD` dates on screen use the shared date formats | `docs/conventions.md` | `src/lib/date.ts` |
| 2026-12-22 | One French vocabulary across the interface (Inbox and Pomodoro kept) | `docs/conventions.md` | `src/locales/fr/` |
| 2026-12-22 | Dark theme that follows the system, generated from the light styles | `docs/conventions.md` | `build-dark-theme.mjs`, `styles-dark.css` |
| 2026-12-22 | Page titles are page names; view filters can use `useSessionState` | `docs/conventions.md` | `use-session-state.ts`, locales |
| 2026-12-21 | All user-facing French uses "tu" (finance and settings used "vous") | `docs/conventions.md` | `finance.json`, `settings.json` |
| 2026-12-21 | Accessibility basics: the page title is the one `h1`, toggle buttons expose `aria-pressed`, unnamed fields (finance rows, goal milestone, project search, file input) get names, field borders and placeholders are darker | `docs/conventions.md` | `PageHeader.tsx`, `AppShell.tsx`, `SegmentedToggle.tsx`, `PrincipleChecklist.tsx`, `styles.css` |
| 2026-12-21 | Undoable removals use `useToast().undoable` with a 6 s window | `docs/conventions.md` | `src/app/toast.tsx`, `use-hidden-ids.ts` |
| 2026-12-21 | Quick-add fields submit on Enter, keep focus and show failures (`QuickAddForm`); the recurrence form submits on Enter | `docs/conventions.md` | `QuickAddForm.tsx`, `QuickAddForm.test.tsx`, `NextActionsPage.test.tsx` |
| 2026-10-06 | Added `RichTextarea` (auto-growing note field preserving whitespace, list continuation, Tab indentation) behind `PersistedTextarea` and every plain textarea; fixed Settings relationship lists swallowing Enter by keeping raw text in state; added grouped form layouts (`form-section`, `note-stack`, `settings-form` switch rows) | `docs/conventions.md` | `RichTextarea.tsx`, `text-editing.ts`, `RichTextarea.test.tsx` |
| 2026-10-03 | Extended the finance minor-units convention: the `finance_categorization` AI surface's amount bucket is computed via `threshold * 10 ** currencyExponent(baseCurrency)` (integer multiplication), never a division, so no float rounding can shift a borderline amount across a bucket boundary | `docs/conventions.md` | `src/lib/ai/context/finance-categorization-snapshot.ts` |
| 2026-10-03 | Decomposed `WeeklyReviewPage` and shared ritual/synthesis scaffolding with `MonthlyReviewPage` via `src/app/reviews/` hooks, `RitualSectionList`, and tested query-param helpers (no behavior change; proposal acceptance stays on `useProposalAcceptance`) | `docs/conventions.md` | `src/app/reviews/*`, `RitualSectionList.tsx`, `WeeklyReviewPage.tsx`, `MonthlyReviewPage.tsx` |
| 2026-10-03 | Fixed daily/weekly/monthly reloads after rejected saves: keep the keyed dirty draft editable, clear loading for the latest request, and acknowledge review textarea save promises | `docs/conventions.md` | `use-daily-entry.ts`, review pages, failed-save navigation/retry regression tests; PR #193 |
| 2026-10-03 | Consolidated ordered async work in `createSerialQueue` and date/week/month snapshot persistence in `useLatestValueSaver`; daily and monthly loads now wait for their own pending saves and retain edits made during loading | `docs/conventions.md` | `serial-queue.ts`, `use-latest-value-saver.ts`, daily/review hooks and pages, queue and save-race tests |
| 2026-10-03 | Documented strict finance amount parsing, currency-derived default exponent, and JSON-framed dedupe hash preimage (PR review fixes) | `docs/conventions.md` | `src/lib/finance/money.ts`, `import-profile.ts` |
| 2026-10-02 | Added the finance money/minor-units convention (Phase 1 of the finance domain: pure `money.ts`, `hash.ts`, `csv.ts`, `import-profile.ts`, `transfers.ts`, and a near-duplicate detector; no migration or UI yet) | `docs/conventions.md` | `src/lib/finance/*.ts`, `src/domain/finance.ts` |
| 2026-10-03 | Combined the current migration catalog/rollback guidance with the transaction helper writer rules while resolving the base-branch conflicts | `docs/conventions.md` | `migrations/index.ts`, `transaction.ts`, PR #195 |
| 2026-10-03 | Documented named transactional versus queue-only writer modes and corrected the obsolete migration transaction guidance | `docs/conventions.md` | `transaction.ts`, `tauri-sqlite-repository.ts`, migration runner |
| 2026-10-03 | Corrected SQLite change instructions to reference the extracted migration catalog and per-migration transaction/rollback behavior | `docs/conventions.md` | `migrations/index.ts`, `docs/storage-and-backups.md`; PR #194 |
| 2026-10-03 | Removed obsolete migration transaction debt: the extracted runner preserves one transaction per migration plus its ledger insert, with rollback tests | `docs/conventions.md` | `migrations/index.ts`, `migrations/index.test.ts` |
| 2026-10-02 | Consolidated local date, week, and month helpers in `src/lib/date.ts`; migrated non-GTD callers and replaced recurrence watermark UTC slicing with local date arithmetic | `docs/conventions.md` | `date.ts`, `gtd/shared.ts`, both repositories, `date.test.ts` |
| 2026-09-22 | Added `describeRepositoryContract`, a shared implementation-agnostic `AppRepository` behavior spec run against both `MemoryRepository` and `TauriSqliteRepository` (the latter via a `node:sqlite` in-memory test adapter) | `docs/conventions.md`, `docs/storage-and-backups.md` | `src/lib/storage/repository.contract.ts`, `src/lib/storage/tauri-sqlite-repository.test.ts`, `src/test/mocks/node-sqlite-database.ts` |
| 2026-09-21 | Added `PageHeader`, `ContextFilterChips`, and `SegmentedToggle` UI primitives and replaced duplicated hero/chip markup in pages; no class or visual change | `docs/conventions.md` | `src/components/PageHeader.tsx`, `src/components/ContextFilterChips.tsx`, `src/components/SegmentedToggle.tsx` |
| 2026-09-21 | Added `useLatestRequest`/`useAsyncResource` as the convention for stale-response guards; Weekly/Monthly review, Today, and Annual Goals pages migrated (Monthly now guards month loads) | `docs/conventions.md` | `src/app/use-latest-request.ts`, `src/app/use-latest-request.test.tsx` |
| 2026-09-12 | `verses.json` is not i18n-translated (like `quotes.json`); verse text must be pasted from an authoritative edition and human-verified, never generated from memory | `docs/conventions.md`, `docs/ai-settings-and-privacy.md` | `verses.json`, `src/lib/pastor/verse-catalog.ts` |
| 2026-09-04 | Added Biome lint/format (`npm run lint` / `format` / `verify` / `verify:all`) and GitHub Actions CI (`frontend`, `rust`, `agents-sync`); `CLAUDE.md` must match `AGENTS.md` | `docs/conventions.md`, `AGENTS.md` | `biome.json`, `.github/workflows/ci.yml`, `scripts/verify.sh` |
| 2026-09-04 | Split the documentation changelog into domain logs under `docs/logs/`; `docs/log.md` is now a stable index | `docs/conventions.md`, `docs/log.md`, `AGENTS.md` | `docs/logs/*.md`, write rules in `docs/log.md` |
| 2026-07-29 | Bootstrapped the full agent-maintained documentation system: architecture, persistence, daily routines, reviews/goals, GTD, recurrences/Pomodoro, AI/privacy, conventions, and desktop builds | `AGENTS.md`, `docs/*.md` | Current source tree, tests, Tauri configuration, comparison with the Bâtisseurs documentation structure |

## Entry template

```text
YYYY-MM-DD | <concise behavior/documentation change> | <canonical docs> | <code, test, issue, or plan evidence>
```
