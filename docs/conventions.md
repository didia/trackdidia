# Conventions and Development Workflow

See also: [changelog](logs/conventions.md).

## Verification commands

Run all JavaScript commands from the repository root.

```bash
npm run lint
npm run typecheck
npm run test
npm run build
npm run verify
npm run verify:all
```

- `npm run lint` runs Biome (`biome check .`) for format and lint.
- `npm run typecheck` runs `tsc --noEmit`.
- `npm run test` executes the Vitest suite once.
- `npm run build` runs `tsc --noEmit` before the Vite production build.
- `npm run verify` chains lint, typecheck, test, and build.
- `npm run verify:all` runs `scripts/verify.sh` (frontend verify + Cargo
  check/clippy + `cmp AGENTS.md CLAUDE.md`).

Pull requests and pushes to `master` run the same frontend, Rust, and agents-sync
jobs in `.github/workflows/ci.yml`.

If Rust/Tauri host code changes, also run:

```bash
cargo check --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings
```
## File placement

| Kind of change | Location |
|---|---|
| Route-level UI | `src/pages/` |
| Reusable visual component | `src/components/` |
| React orchestration/shared runtime state | `src/app/` |
| Domain type or deterministic calculation | `src/domain/` |
| GTD rule/import | `src/lib/gtd/` |
| Recurrence rule | `src/lib/recurring/` |
| Pomodoro rule or notification sound | `src/lib/pomodoro/` |
| AI provider/service behavior | `src/lib/ai/` |
| Persistence API or adapter | `src/lib/storage/` |
| Native capability/path/build behavior | `src-tauri/` |
| User-facing copy | matching JSON file under `src/locales/fr/` |

Page chrome uses shared primitives in `src/components/`: `PageHeader` (the
`hero` block with eyebrow, title, optional copy and actions), `ContextFilterChips`
(All + one chip per context), and `SegmentedToggle` (single-select `tag-chip`
row). They reuse the existing `hero` / `tag-row` / `tag-chip` classes, so
`styles.css` is unchanged.

Accessibility basics: each page has one `h1`, the page title rendered by `PageHeader`
(the sidebar quote is a paragraph, not a heading); any button that is selected or not
(`SegmentedToggle`, Oui/Non principle answers, context and weekday chips, Scheduled filters)
carries `aria-pressed`, so the state is not colour only; every field has an accessible name
(a wrapping `<label>` or `aria-label`, including row checkboxes and select-in-a-row);
field borders and placeholders keep at least 3:1 and 4.5:1 contrast on the cream panels.

While data loads, pages render `PageLoading` (placeholders that keep the layout, with the
loading text for screen readers) instead of a line of text.

On Settings, a section whose fields differ from the stored values shows "Non enregistré"
(`UnsavedMark`) beside its save button. That button is the primary one only while there is something to save. Plain on/off switches skip the button and save at once
(`saveSwitch`).

Removals that cannot be reversed afterwards (completing or removing a task, stopping a
recurrence series, deleting a goal or a standing objective) use `useToast().undoable`
(`src/app/toast.tsx`, hosted by `AppShell`): the interface changes at once, a toast offers
Undo for `UNDO_WINDOW_MS` (6 s), and `commit` writes when the window ends, on `pagehide`,
or when the shell unmounts. A failed write restores the item and shows the failure. Screens
outside the shell (and tests) have no host, so the write is immediate. Pending actions are
lost only if the process is killed inside the window.

User-facing French addresses the person with "tu", never "vous".

A page's title (`PageHeader`) is its name, as in the sidebar, with the sidebar group as the
eyebrow. Filters and sort that should survive leaving a page use `useSessionState`.

One-line "add" fields use `QuickAddForm` (`src/components/QuickAddForm.tsx`): Enter or
the button adds, the field keeps focus for the next item, a blank value is ignored and
a failed add shows its message under the field instead of being swallowed. Inbox, the
other quick-add GTD lists, Next Actions and the new-project field use it; the new
recurrence form submits on Enter too.

Prefer pure functions for calculations and state transitions. Pages should compose
those functions and repository calls rather than becoming alternate business-rule
implementations.

New UI copy goes in the matching namespace file under `src/locales/fr/`, not
inline in components. Non-React user-facing strings (notifications, relative
dates, local coach fallbacks, insight labels) use `t(key, { ns })` from
`src/i18n`. Do not i18n AI system prompts, `logDebug` messages, `quotes.json`,
`verses.json`, or user-authored content.

`verses.json` (the "Pasteur IA" catalog) never ships Bible verse text written or
paraphrased from an agent's memory, in any translation — including public-domain
Louis Segond 1910. Verse text must be pasted from an authoritative edition and
human-verified before being added to an entry's `translations` object; never
generate or scrape it. See
[AI settings and privacy](ai-settings-and-privacy.md#pasteur-ia-pastor_verse).

## TypeScript and React

- TypeScript is strict and emits no JavaScript during type checking.
- Follow the current double-quoted string style.
- Use type-only imports where the import is only a type.
- Preserve immutable update patterns for domain objects; clone nested maps/arrays
  before modifying them.
- Keep global runtime behavior in `AppProvider` or a focused shared hook.
- Keep temporary form state local to the screen/component.
- Guard async loads against stale responses with `useLatestRequest` /
  `useAsyncResource` (`src/app/use-latest-request.ts`) instead of hand-written
  request-sequence refs or `cancelled` flags: call `run(async (signal) => ...)`
  and check `signal.isLatest()` after each await; `invalidate()` marks in-flight
  runs stale.
- Multi-line note fields render through `RichTextarea` (`src/components/RichTextarea.tsx`),
  either directly (controlled `value`/`onChange`) or via `PersistedTextarea`. The field
  grows with its content up to 72vh (an invisible mirror drives the height, so there is no
  inner scrolling for normal notes) and keeps whitespace and blank lines exactly as typed.
  Enter keeps the line's indentation and continues `-`/`*`/`•`/`1.` lists (Enter on an empty
  item ends the list); Tab/Shift+Tab indent inside lists, on indented lines and over
  multi-line selections, and otherwise move focus (Escape first releases Tab on an indented
  line). Edits go through `document.execCommand` so native undo/redo keeps working; the
  pure rules live in `src/lib/text-editing.ts`. Do not trim or re-parse text on every
  keystroke in a controlled note field (keep the raw text in state and parse on save, as
  the relationship activity lists in Settings do).
- Grouped form layouts use `form-section` fieldsets (legend + `form-section__grid`),
  `note-stack`/`note-field` for note areas, and `settings-form` (two columns, switch rows).
- `PersistedTextarea` debounces persistence by 450 ms unless `debounceMs={0}` is
  supplied. It also flushes the pending draft on unmount. Daily entries, weekly
  reviews, and monthly reviews serialize those saves so an earlier in-flight
  snapshot cannot overwrite later notes. Use `useLatestValueSaver` with a stable
  persistence callback for keyed snapshots, dirty tracking, and settlement. Each
  date/week/month keeps its own latest value; loading waits for that key and checks
  its version before replacing the draft. `remember` stages an externally accepted
  snapshot, `markSaved` records its captured version after the atomic repository
  call, and `hydrate` seeds a clean loaded value. `settled` still rejects failed
  writes; daily and review loaders catch that rejection when the key retains a
  dirty snapshot, then display that snapshot instead of replacing it with stored
  data. Their loading cleanup is guarded by `signal.isLatest()` in `finally`.
  The draft remains available while the hook/page stays mounted; a later edit can
  retry the save. Review textareas return the save promise to `PersistedTextarea`
  so rejected writes are handled by its existing dirty-draft/retry behavior.
- Weekly and monthly review screens share their scaffolding under `src/app/reviews/`
  and `RitualSectionList`: `useWeeklyReviewNotes` (displayed week plus the next
  week's Dimanche row on one keyed saver, including section-draft acceptance),
  `useRescueTimeWeek`, `useWeeklyMemoryProposals`, `useReviewSynthesis` (result,
  loading flag, and latest-wins request around a per-surface runner),
  `buildRitualSections` / `RitualSectionList`, and the `?date=` / `?month=` parsers
  in `review-query-params.ts`. Pages keep layout and period selection; new review
  surfaces should reuse these instead of copying the skeleton.
- Use `createSerialQueue` (`src/lib/serial-queue.ts`) for ordered asynchronous work.
  Each call keeps its own error and later work continues after a failure; `idle`
  waits for queued work, including submissions while waiting. `DbSerialQueue` is
  the SQLite wrapper with its existing 15-second reentrancy watchdog.

## Repository changes

Row ids come from `createEntityId(prefix)` in `src/lib/gtd/shared.ts`, which returns
`prefix:<uuid>` from `crypto.randomUUID()` and throws when it is unavailable. There is no
`Math.random()` fallback: a weak id is a collision path, so do not add one.

When extending `AppRepository`:

1. Add the contract method and required shared types.
2. Implement SQLite behavior.
3. Implement memory behavior.
4. Reuse or add a pure domain/engine function when the logic is deterministic.
5. Add tests for that function and/or repository behavior.
6. Update the relevant canonical documentation.

Do not let memory preview and SQLite silently diverge. Native-only operations such
as backups may explicitly throw in memory mode.

## SQLite changes

The `migrations` array in
[`src/lib/storage/migrations/index.ts`](../src/lib/storage/migrations/index.ts)
is the schema source of truth.

- Add one new migration with the next integer ID.
- Do not edit a migration that may already exist in a user's
  `schema_migrations`.
- Update row interfaces, SQL projections, serializers, and both repository
  implementations.
- Preserve existing user data.
- Prefer idempotent backfills and explicit defaults.
- Test startup against both a fresh database and an existing database when practical.

After ensuring the migration ledger exists, `runMigrations` applies each unapplied
migration sequentially, wrapping its SQL and `schema_migrations` insert in one
`BEGIN IMMEDIATE` transaction. A failure rolls back both the schema changes and
ledger insert, then stops the runner; previously committed migrations remain
applied. See [Migration system](storage-and-backups.md#migration-system) for the
startup sequence, shipped-SQL preservation tests, and declarative column guards.

Repository transaction callbacks use `writeTransaction`; internal writers accept
its active `TxContext` and never re-enter the writer. Queue-only work uses
`writeExclusive`.

## Money and minor units

Finance code (`src/lib/finance/`, `src/domain/finance.ts`) represents every
amount as `INTEGER` minor units (e.g. cents) plus an ISO-4217 `currency` code,
never as a decimal/float. No helper in `src/lib/finance/money.ts` accepts or
returns a decimal number; `addMoney`/`sumMoney` throw on mixed currencies
rather than silently truncating. Dedupe hashing (`src/lib/finance/hash.ts`)
uses a 128-bit hash, not the 32-bit `hashString` in `src/lib/hash.ts`, because
a collision at finance-import volumes would silently drop a real transaction.
The `finance_categorization` AI surface's amount **bucket** (see
[docs/ai-settings-and-privacy.md](ai-settings-and-privacy.md#finance-categorization-finance_categorization))
follows the same rule at the boundary: `amountBucketFor` compares the raw
minor-unit integer against `threshold * 10 ** currencyExponent(baseCurrency)`
— a multiplication, never a division — so no binary-float rounding can creep
into which bucket a borderline amount lands in.
The hash preimage is a JSON-framed array so field boundaries stay unambiguous.
Amount parsing is strict: excess fractional digits and malformed thousands
grouping are errors, and the default exponent comes from the currency.

## Dates and time zones

TrackDidia uses two related representations:

- calendar keys: local `YYYY-MM-DD` strings;
- instants: ISO timestamps, usually UTC after `Date#toISOString()`.

Rules:

- Use `getTodayDate()` and `toLocalDateString()` from `src/lib/date.ts` for local calendar identity.
- Use `atLocalNoon()`, `addDays()`, and `addMonths()` from that module for date-only arithmetic across DST and month boundaries.
- Weeks begin Sunday through `getWeekStartSunday()` in that module.
- Use `buildIsoFromLocalDateAndTime()` for Scheduled inputs.
- Do not compare the first ten characters of an arbitrary ISO timestamp when local
  date semantics matter; use the shared local-date helpers.
- Review month keys are `YYYY-MM`.

## Derived data

- Do not persist suggested daily metrics as if the user entered them.
- Use `resolveMetricValue()` when a calculation should honor explicit overrides.
- Task statistics depend on `TaskEvent` generation. When adding a task transition,
  decide whether `buildLifecycleEvents()` must emit a new or existing event.
- Recurrence generation should remain idempotent for a template/date.
- Annual goal source calculations belong in the source-definition registry in
  `src/domain/annual-goals.ts`.

## Testing

Tests live beside the code:

- `src/domain/*.test.ts` — pure routine/review/goal calculations;
- `src/lib/**/*.test.ts` — engines, storage, import, AI, and backup rules;
- `src/pages/*.test.tsx` — route behavior with Testing Library.

Useful test infrastructure:

- `src/test/setup.ts` installs DOM matchers;
- `src/test/test-utils.tsx` provides app/router-aware rendering;
- `MemoryRepository` is the preferred deterministic adapter for UI tests;
- `src/lib/storage/repository.contract.ts` exports `describeRepositoryContract(name, factory)`,
  an implementation-agnostic `AppRepository` behavior spec (task lifecycle/events, planned
  ordering, recurrences, Pomodoro, reviews, settings, AI proposals). `memory-repository.test.ts`
  and `tauri-sqlite-repository.test.ts` both call it, so the two `AppRepository` implementations
  are held to one shared spec instead of drifting; `tauri-sqlite-repository.test.ts` runs it
  against `TauriSqliteRepository` wired to `src/test/mocks/node-sqlite-database.ts`, a
  `node:sqlite`-backed `:memory:` adapter injected through `TauriSqliteRepository`'s `openDb`
  constructor argument (production always uses the default, Tauri-backed `Database.load`). Add
  a new implementation-agnostic case to the contract rather than only to one implementation's
  test file; keep implementation-specific tests (e.g. migration SQL assertions) in their own
  files. Storage tests must only ever open `:memory:` or a temp-file database, never an app-data
  path.

High-value edge cases include:

- Sunday/week and month boundaries;
- explicit metric overrides versus suggestions;
- zero or missing daily data;
- duplicate task event/import IDs;
- recurring daily/weekly/monthly dates and missed occurrences;
- Pomodoro expiry, pause/resume, task switching, and cycle reset;
- OpenRouter disabled, empty-input, error, and fallback paths;
- migration compatibility and settings default merging.

## Documentation workflow

For every shipped behavior change:

1. Update the one canonical product/technical page.
2. Update [`index.md`](index.md) and `AGENTS.md` only if navigation or a major
   contract changed.
3. Prepend a line to the matching domain log under [`logs/`](logs/) for a
   material documentation change (`docs/<page>.md` → `docs/logs/<page>.md`).
   Do not edit [`log.md`](log.md) unless you are adding a new domain log to the
   index.
4. Check relative links.
5. Run tests and build.

Future work belongs in `PRD.md` or an explicitly marked plan, not in current-state
documentation.

## Known technical debt

1. **The test clock is not consistently pinned.** As of 2026-07-29, the full suite
   has four date-sensitive failures: three memory-repository tests call
   `listTasks()`, which advances active recurrences through the real current date,
   while asserting April/May fixtures; the annual-goals page test edits the current
   month but asserts the evaluation under `2026-04`. Use fake timers or derive the
   expected month/date before treating these tests as stable.
2. **OpenRouter credentials are not in a keychain.** The key lives in the settings
   JSON and therefore in every database backup.
3. **Backup restore is manual.** The app can create snapshots but cannot validate or
   restore one through the UI.

## Dark theme

The app follows the system appearance. `src/styles-dark.css` is generated from the light
stylesheets by `node scripts/build-dark-theme.mjs`; never edit it. Run the script after any
colour change: `src/dark-theme.test.ts` fails when the file is stale. The handful of rules a
colour transform cannot get right live in `FIXES` inside the script.

## Sizes and shapes

Text between 0.7 and 1.65rem uses one of 0.75, 0.85, 0.92, 1, 1.15, 1.35 or 1.6rem; larger
display sizes are chosen per screen. Card corners use 10, 12, 16 or 24px. Only the section
panel casts a shadow; cards inside it sit flat.

## Interface vocabulary

The interface is French, with two borrowed names kept: "Inbox" and "Pomodoro". Use
Prochaines actions, Planifié, En attente, Un jour peut-être, Références, Projets, échéance,
sauvegarde, aperçu, liste and passer. Code identifiers, routes and stored values stay in English.
