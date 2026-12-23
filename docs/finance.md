# Finance (household money tracking and budgeting)

See also: [changelog](logs/finance.md).

TrackDidia is building a household finance domain: CSV transaction import, a
learning categorization loop, multi-person/multi-account tracking, and
YNAB-style envelope budgeting, and proactive runout forecasting. This page
documents **Phase 2 — Schema and repository parity** (the SQLite schema, the
`FinanceSqliteStore`/`FinanceMemoryStore` persistence layer, and the
`AppRepository` contract), **Phase 3 — Accounts, import, and transaction
screens** (the first finance UI), **Phase 4 — Classification: rules, memory,
seeds, review queue** (the automatic categorization pipeline, the
`/finances/review` suggestion queue, and the `/finances/rules` rule manager),
**Phase 5 — Budget** (the zero-based envelope model in
`src/domain/finance/budget.ts`, `setFinanceBudgetAssignment`/
`computeFinanceBudgetState`, and the `/finances/budget` screen), and
**Phase 6 — Tracking, reports, recurring, net worth** (net worth, cash flow,
category/merchant/person reports with drill-down, recurring-bill detection,
daily balance snapshots, and the `/finances` dashboard and `/finances/reports`
screens — see "Tracking, reports, recurring, net worth" below), and
**Phase 7 — Forecasting and proactive alerts** (per-envelope runout
forecasting, the household cash-flow runout date, ranked alerts, the
`FinanceAlertsCard` on Today, the full alerts list on `/finances`, and a
rate-limited desktop notification — see "Forecasting and proactive alerts
(Phase 7)" below), and **Phase 8 — AI categorization** (the `finance_categorization`
AI surface, `FinanceCategorizationService`, the sanitized merchant snapshot,
auto-apply above a confidence threshold, and the "Classer les en attente"
button on `/finances/review` — see "AI categorization (Phase 8)" below). All
phases from [specs/done/finance.md](../specs/done/finance.md) have shipped;
that spec has moved to `specs/done/finance.md`.
Finance coach-context in the daily pulse payload (`financeCoachContextEnabled`)
remains unimplemented; the setting exists and defaults off, but nothing reads
it yet (see "Forecasting and proactive alerts (Phase 7)" for why it was
deferred rather than shipped here).

The feature is **unshipped to end users by default**: `AppSettings.financeEnabled`
defaults to `false`. With it off, the sidebar has no "Finances" entry and
`/finances*` redirects to `/`. A household that turns it on in Settings gets
the eight screens documented in "Screens" below plus the Phase 7 alerts; AI
categorization is a further, separately-gated opt-in (see "AI categorization
(Phase 8)" below) — with it off, every classification stage except AI still
works exactly as before. This page describes what the storage layer and the
UI can do today so reviewers have a canonical reference.

## Data model

All finance tables are prefixed `finance_`, created in one migration
(`37_add_finance_foundation`, purely additive — see
[storage-and-backups.md](storage-and-backups.md#finance-tables)). Ids are
client-generated TEXT primary keys via `createEntityId("finance-account")` etc.,
matching existing entity conventions. Dates are local `YYYY-MM-DD`; timestamps are
ISO strings from `nowIso()`.

- **`finance_people`** — household members. Accounts carry an optional
  `owner_person_id` and `ownership` (`individual` | `joint`); transactions carry an
  optional `person_id`.
- **`finance_accounts`** — `type` (`checking`, `savings`, `cash`, `credit_card`,
  `line_of_credit`, `loan`, `mortgage`, `investment`, `asset`, `other`), `currency`,
  `on_budget`, `closed`, `opening_balance_minor`, and a nullable unique
  `external_key` binding an imported file's account label to this account, plus a nullable
  `update_cadence_days` (how often its data should be refreshed; see "Account update tracking"),
  plus nullable `payment_due_day` and `minimum_payment_minor` for credit cards and lines of
  credit (see "Credit payment due date and minimum").
  Balances are always **derived** (`opening_balance_minor` + Σ transactions);
  `current_balance_minor` is a reconciliation check only.
- **`finance_categories`** — `kind` (`expense` | `income` | `transfer` | `internal`),
  `parent_id` (null = a category group), `is_system`. The three system categories —
  `fincat:non-categorise` (expense), `fincat:transfert` (transfer), `fincat:split`
  (internal) — are inserted by the migration itself because engine code
  hard-references their ids.
- **`finance_transactions`** — amount in minor units (never floats), `currency`,
  `category_source` (`user` | `rule` | `memory` | `seed` | `ai` | `default`),
  `is_transfer`/`transfer_group_id`, `excluded_from_budget`/`excluded_from_reports`,
  `has_splits`, `import_batch_id`, and `dedupe_hash`. `UNIQUE(account_id,
  dedupe_hash)` is what makes re-importing a file a no-op. `dedupe_hash` hashes the account
  id with the statement line; when multi-device sync merges two accounts into one, the hash of
  the moved transactions is re-derived for the surviving account (see
  [Storage and backups](storage-and-backups.md#canonical-identity-natural-keys-and-aliases)).
  **`category_source =
  'user'` is never touched by any automatic stage** — this is the invariant that
  makes the learning loop trustworthy.
- **`finance_transaction_splits`** — a transaction's amount split across
  categories; the parent's `category_id` becomes `fincat:split` and is never
  counted by reports. The engine (not a DB constraint) is responsible for keeping
  `Σ split.amount_minor == parent.amount_minor`.
- **`finance_rules`**, **`finance_merchant_memory`**, **`finance_category_suggestions`**
  — the classification pipeline's inputs and pending-review queue (see
  "Classification pipeline (Phase 4)" below). A partial unique index keeps at
  most one pending suggestion per transaction.
- **`finance_import_profiles`**, **`finance_import_batches`** — saved column-mapping
  profiles (unique by header signature) and one row per import run.
- **`finance_budget_entries`**, **`finance_budget_months`**,
  **`finance_recurring_series`**, **`finance_account_balance_snapshots`** — read
  by the budget (Phase 5), recurring-detection and net-worth (Phase 6), and
  forecasting (Phase 7) engines described below.
- **`finance_alert_notifications`** (migration `39_create_finance_alert_notifications`,
  additive, touches no other table) — `(alert_key, notified_on_date)` primary
  key plus `notified_at`. The once-per-day-per-alert-key rate-limit ledger for
  the Phase 7 desktop notification; see "Forecasting and proactive alerts
  (Phase 7)" below.

## Default category taxonomy

`src/lib/finance/default-categories.ts` holds a deterministic French taxonomy with
fixed ids (`fincat:alimentation`, `fincat:alimentation.epicerie`, …), distinct from
the three system categories above. `AppRepository.seedFinanceDefaultCategories()`
seeds it idempotently (`INSERT OR IGNORE`, so re-running is always a no-op) on both
repositories. Settings calls it when finance is first enabled, and startup calls it on
every launch while finance is enabled, so taxonomy entries added by later releases reach
installations that were seeded earlier (`AppSettings.financeCategoriesSeededAt` is only
set once, as a record of the first seed). Phase 4 added `fincat:logement.telecommunications` (additively — existing ids are never
renumbered) so the bundled telecom seed heuristic has a category to point at.

## Settings

`AppSettings` carries the finance flags (all defaulted in `defaultAppSettings()`,
merged by `mergeAppSettingsWithDefaults` so existing settings rows pick them up
automatically — no migration needed):

| Field | Default | Purpose |
|---|---|---|
| `financeEnabled` | `false` | Master feature flag; later phases gate the nav entry and bootstrap work on this |
| `financeBaseCurrency` | `"CAD"` | Single base currency for cross-account rollups |
| `financeAiCategorizationEnabled` | `false` | Gates the AI classification stage (Phase 8, implemented) |
| `financeAiStatementEnabled` | `false` | Opt-in: read every statement PDF with the AI right after the local parser, then reconcile the two (see "Statement import"); needs `aiEnabled` |
| `financeAiAutoApplyEnabled` | `false` | Whether an AI suggestion can auto-apply |
| `financeAiAutoApplyMinConfidence` | `0.9` | Confidence floor for AI auto-apply |
| `financeAlertsOnToday` | `true` | Shows `FinanceAlertsCard` on Today (Phase 7, implemented) |
| `financeCoachContextEnabled` | `false` | Reserved for a compact finance snapshot in the coach payload; **not implemented** — see "Forecasting and proactive alerts (Phase 7)" |
| `financeNotifyRunout` | `true` | Gates the rate-limited desktop notification for `will_run_out`/`exhausted` envelopes and a cash runout inside 14 days (Phase 7, implemented) |
| `financeSafetyBufferMinor` | `0` | Minor-unit floor for the household cash-runout forecast (Phase 7, implemented) |
| `financeCategoriesSeededAt` | `""` | Records the first default taxonomy seed (startup re-seeds additively regardless) |

## Repository contract

`FinanceSqliteStore` (`src/lib/storage/finance-sqlite-store.ts`) and
`FinanceMemoryStore` (`src/lib/storage/finance-memory-store.ts`) back
`TauriSqliteRepository` and `MemoryRepository` respectively, reached through thin
delegating methods (`getFinanceStore()`), mirroring the calendar sync store
(`getCalendarSyncStore()`). Both stores implement the same methods and the same
business rules; `repository.contract.ts`'s `finance` block runs identical
assertions against both.

Covered in this phase: people, accounts, categories (including the default-taxonomy
seed and archive-with-reassign), rules, merchant memory, transactions (including
splits and transfers), import profiles/batches (including their decimal/thousands
separators), transaction import with undo, and
the category-suggestion queue. Phase 4 added the classification pipeline itself
(below), `reclassifyFinancePending()`, and `revertFinanceCategoryBackfill()`.
Phase 5 added the budget methods — `getFinanceBudgetMonth`,
`setFinanceBudgetAssignment`, `setFinanceCategoryOverspendPolicy`,
`computeFinanceBudgetState`, `setFinanceBudgetMonthClosed`, and
`setFinanceBudgetReadyToAssignNote` — covered below under "Budget (Phase 5)".
Every finance mutation goes through the repository
writer queue (`writeExclusive`), so a save can never be rolled back by a concurrent
import. `saveFinanceTransactionSplits` validates that a non-empty allocation sums
exactly to the parent amount before touching anything and replaces splits in one
transaction (saving exactly the splits already stored, same ids, amounts, categories, notes and
order, writes nothing: the children keep their `createdAt` and the parent its `updatedAt`);
clearing the last split restores `fincat:non-categorise`. An
`all_matching` category correction marks every changed row `category_source = 'user'`,
and archiving a category also reassigns split and merchant-memory references.
Phase 6 added `computeFinanceNetWorth`, `listFinanceNetWorthHistory`,
`computeFinanceCashFlow`, `computeFinanceCategorySpend`,
`listFinanceCategorySpendDrilldown`, `computeFinanceMerchantSpend`,
`computeFinancePersonSpend`, `computeFinanceTrend`,
`computeFinanceMonthOverMonth`, `listFinanceRecurringSeries`,
`saveFinanceRecurringSeries`, `detectFinanceRecurringSeries`,
`snapshotFinanceAccountBalances`, and `listFinanceAccountBalanceSnapshots` —
covered below under "Tracking, reports, recurring, net worth (Phase 6)".
Phase 7 added `buildFinanceSnapshot`, `computeFinanceForecast`,
`listNotifiedFinanceAlertKeys`, and `recordFinanceAlertNotifications` —
covered below under "Forecasting and proactive alerts (Phase 7)". Phase 8
added `listFinanceUnknownMerchants` and
`applyFinanceCategorizationResults` — covered below under "AI categorization
(Phase 8)". Statement import added `applyFinanceStatementBalance` — covered
below under "Statement import". `deleteFinanceTransactionsBeforeOpeningDate` is covered
under "Opening balance date".

### Learning entry point

`setFinanceTransactionCategory({ transactionId, categoryId, scope })` is the single
place that writes a user correction:

- Always sets `category_id`, `category_source = 'user'`, `categorized_at` on the
  target transaction.
- Upserts `finance_merchant_memory` for `(merchant_key, account_id, sign)` via the
  pure `applyMerchantMemoryCorrection` in `src/lib/finance/memory.ts`: on agreement
  with the existing entry, `hit_count += 1` and confidence nudges up (capped at
  `0.99`); on disagreement, the category is replaced, `correction_count += 1`, and
  confidence resets to `0.6` so one correction does not immediately become an
  auto-apply. This write happens for every scope — it is what makes
  `"this_and_future"` meaningfully different from `"this"` in practice, even
  though both write only the target row: the next import or
  `reclassifyFinancePending()` call picks up the updated memory automatically,
  so there is no separate "apply to future" step to run.
- `scope: "this"` (default) and `scope: "this_and_future"` both write only the
  target transaction; the distinction is about *intent* (future transactions
  will benefit from the memory update either way), not a different write path.
- `scope: "all_matching"` additionally recategorizes every other transaction
  sharing the same `merchant_key` whose `category_source !== 'user'`, marking each
  `category_source = 'user'` and nulling `category_confidence`: the user explicitly
  applied the correction, so later imports, `reclassifyFinancePending()` and transfer
  detection never overwrite it (and undoing an import cannot delete it).
  The result's `backfill` array captures each backfilled row's prior `category_id`,
  `category_source`, `category_confidence`, `categorized_at`, and the
  `categoryId` and `categorized_at` stamp the bulk edit applied (`appliedCategoryId`,
  `appliedAt`); passing that array
  to `revertFinanceCategoryBackfill()` is the single undo the UI offers right
  after an `all_matching` edit (`FinanceTransactionsPage`'s backfill banner),
  one `BEGIN IMMEDIATE`/`COMMIT` on the SQLite side. The target transaction's
  own `category_source = 'user'` write is **not** part of the undo — only the
  backfilled rows revert, and even then only a row whose `category_id` still equals
  `appliedCategoryId` **and** whose `categorized_at` is still `appliedAt` — if the
  user manually re-categorized it afterwards, the undo leaves that row alone rather
  than clobbering the newer edit.

`decideFinanceCategorySuggestion` routes an `accepted`/`corrected` decision through
this same entry point (`scope: "this"`), so accepting a suggestion reinforces
memory exactly like a manual edit. Dismissing a suggestion does **not** call
`setFinanceTransactionCategory` — the transaction's category is left alone, and
the suggestion row itself (now `status = 'dismissed'`) becomes the negative
signal `classifyTransaction` reads for the 90-day suppression window.

## Classification pipeline (Phase 4, extended by Phase 8)

`src/lib/finance/classify.ts` exports the pure `classifyTransaction(txn, context)`,
the single place that decides a transaction's category.
The [assistant](assistant.md#budget-changes) writes its own applied categories with source `ai`. Order, highest authority
first — the first stage that produces a category wins:

1. **User-set** (`categorySource === "user"`) — passthrough, never touched.
2. **Enabled `finance_rules`**, ordered by `priority` then id. `matchesRuleMatcher`
   checks `descriptionContains` (against `merchant_key`, case-insensitive),
   `descriptionRegex` (also against `merchant_key`; an invalid pattern is caught
   and simply never matches — it never throws), `accountIds`, `personId`,
   `amountMinMinor`/`amountMaxMinor`, and `sign`. The first matching rule with an
   `actions.categoryId` decides the category (`category_source = 'rule'`,
   confidence `1`); every matching rule's other actions (`merchantDisplay`,
   `personId`, `markTransfer`, `excludeFromBudget`, `excludeFromReports`,
   `addLabels`) are merged and applied regardless of which rule won the category.
3. **Transfer detection's result**, when the caller already resolved this
   transaction via `src/lib/finance/transfers.ts` (import and
   `reclassifyFinancePending()` both skip already-`is_transfer` rows entirely
   rather than routing them back through this stage — transfer detection is the
   authority there). In practice this means a user rule can never override an
   already-detected transfer: both write paths run the whole-history transfer
   pass first and only call `classifyTransaction` for the rows that pass left
   untouched (`is_transfer = 0`), so a transfer-marked row never re-enters the
   pipeline at the rules stage, even though stage 2 is textually "higher
   authority" than stage 3 above.
4. **Learned merchant memory** (`finance_merchant_memory`). Lookup order: exact
   `(merchantKey, accountId, sign)` → `(merchantKey, "", sign)` →
   `(merchantKey, "", 0)`. Auto-applies (`category_source = 'memory'`) at
   `confidence >= 0.85` **and** `hitCount >= 2`; otherwise a pending suggestion
   (`origin: "memory"`) — unless the `(merchantKey, categoryId)` pair was
   dismissed in the last 90 days (`src/lib/finance/dismissed-suggestions.ts`,
   injectable "today" so tests never depend on the real clock), in which case no
   suggestion is written at all. Memory outranks seeds whenever *any* entry
   exists, even below the auto-apply threshold.
5. **Bundled seed heuristics** (`src/lib/finance/seed-heuristics.ts`) — only
   consulted when no memory entry exists at any lookup level. An ordered list of
   `{ pattern, categoryId, confidence }` for merchants unambiguous in the
   Canadian/French context (grocery chains, fuel, telecom, transit/rideshare,
   streaming, pharmacy), matched against `merchant_key`. Confidence is capped at
   `0.7` — a seed always produces a suggestion (`origin: "seed"`), never an
   auto-apply — and is subject to the same 90-day dismissal suppression as memory.
6. **AI** — deliberately *not* a step of the pure `classifyTransaction` function
   (it is async and network-bound, and must never run inside a
   `DbSerialQueue`/`BEGIN IMMEDIATE` slot). A transaction that falls through
   stages 1-5 here (category `Uncategorized`, no suggestion written) becomes a
   candidate for `AppRepository.listFinanceUnknownMerchants`, which
   `FinanceCategorizationService` reads, classifies via the configured AI
   provider, and applies back through
   `AppRepository.applyFinanceCategorizationResults` — see "AI categorization
   (Phase 8)" below for the full flow.
7. **`Uncategorized`**, `category_source = 'default'`.

Both `FinanceSqliteStore.importTransactions` and `FinanceMemoryStore.importTransactions`
run this pipeline over every row the batch actually inserted that transfer
detection left untouched, immediately after transfer detection, inside the same
write. `reclassifyFinancePending()` re-runs the same pipeline (rules, memory,
seeds — no AI, no transfer re-detection) over every existing `category_source !=
'user'`, non-transfer transaction; it is what powers the "Réappliquer les règles"
action on `/finances/rules` and `/finances/review` after a rule is created or
edited. Neither path ever touches a `category_source = 'user'` row.

A "default" `classifyTransaction` outcome means this pass found nothing better
than a suggestion — it is **not** itself a category decision. Both write paths
guard against overwriting an already-categorized row with that non-decision:
when the outcome's `categorySource` is `'default'` but the row's *current*
`category_id` is already a real category (not `fincat:non-categorise`), the
write keeps the row's existing `category_id`/`category_source`/
`category_confidence` and only records the suggestion. This is what makes an
`all_matching` backfill (above) safe from a later `reclassifyFinancePending()`
silently undoing it the moment the merchant stops matching anything stronger
than a suggestion.

### Import

`importFinanceTransactions(input)` takes already-mapped rows (CSV parsing and
column mapping are Phase 1/3 concerns; see `src/lib/finance/csv.ts` and
`import-profile.ts`) and, in **one** write:

0. Drops rows posted before their account's opening balance date (see
   [Opening balance date](#opening-balance-date)); they are reported as skipped.
1. Computes each row's `occurrenceIndex` (`assignOccurrenceIndices`) and 128-bit
   `dedupeHash` (`src/lib/finance/hash.ts`), then inserts in chunks of ≤ 200 rows
   per `INSERT … VALUES (…),(…) ON CONFLICT(account_id, dedupe_hash) DO NOTHING`,
   counting the difference between attempted and inserted rows as duplicates.
2. Runs the near-duplicate pass (`src/lib/finance/near-duplicates.ts`) between this
   batch's new rows and every other existing row in the same accounts — including
   manually entered rows, whose `import_batch_id` is `NULL` rather than some other
   batch's id — reporting matches in the summary without merging or dropping
   anything.
3. Runs transfer detection (`src/lib/finance/transfers.ts`) across the **entire**
   transaction history (not just the batch), applying matched-pair and
   probable-transfer outcomes and writing a pending suggestion wherever the pure
   engine says one is owed. **A transaction whose `category_source = 'user'` is
   excluded from the candidate set entirely** — it can be neither paired as a
   transfer leg nor relabeled by a keyword match, in both `FinanceSqliteStore` and
   `FinanceMemoryStore`. This is the same invariant as the learning entry point
   below, just enforced at the import step too.
4. Writes one `finance_import_batches` row and returns a `FinanceImportSummary`
   (`batchId`, counts, `transfersDetected`, `pendingSuggestions`, `warnings`,
   `nearDuplicates`).

On `TauriSqliteRepository`, the whole call is one `writeExclusive` block issuing a
single `BEGIN IMMEDIATE`/`COMMIT` inside `FinanceSqliteStore.importTransactions` —
it never calls another queue-taking repository method, so it cannot deadlock
`DbSerialQueue`. A 5,000-row import completes inside this one block (see
`repository.contract.ts`'s "imports 5 000 rows" test).

New rows land as `category_id = 'fincat:non-categorise'`, `category_source =
'default'`; transfer detection then runs, and finally the classification
pipeline (see "Classification pipeline (Phase 4)" above) runs over whatever
transfer detection left untouched. A `categoryHint` on the row (the mapped CSV
"category" column) is resolved by `resolveCategoryHint` (`classify.ts`) against
existing active, non-system categories by accent/case-insensitive name or
`Parent / Child` path; an unknown or ambiguous name resolves to nothing. A match
is applied at import as `category_source = 'rule'`, confidence 1, ranking below
user rules and transfer detection but above learned memory and seeds. The hint
is not stored, so a later reclassification keeps the category (a `default`
outcome never overwrites a real category) but cannot re-derive it.

### Undo

`undoFinanceImportBatch(batchId)` is **restricted to the most recent batch for that
batch's account, and for every account represented by its rows** — if a later batch for any of those accounts exists, the call throws
rather than silently doing nothing, because that later batch may have deduped
against a row this undo would otherwise delete. It deletes a batch row's splits and
**all** of its category suggestions (pending or already decided — a deleted
transaction cannot leave an orphaned suggestion behind), repairs the transfer
group of a surviving partner (a partner the user categorized keeps its category,
provenance, and exclusions and only loses the dead group link; otherwise clearing
`is_transfer`/`transfer_group_id`, restoring a pending suggestion so the partner
does not silently fall out of the budget), and **refuses to delete any row whose
`category_source = 'user'`** — those rows are counted in `refusedUserCategorized`
and left exactly as they were, with their `import_batch_id` intact.

### Opening balance date

An account's `balance_as_of` ("Date du solde d'ouverture" on `/finances/accounts`) is the date
its opening balance is stated at. It is the balance at the **start** of that day: a transaction
posted on the date counts, one posted strictly before it is already inside the opening balance.
The rule lives in `src/domain/finance/opening-date.ts` (pure, tested directly).

- **Import skips older rows.** `importFinanceTransactions` drops every row whose `postedDate` is
  before its own account's `balance_as_of` before hashing and inserting (in both stores). They are
  counted in `FinanceImportSummary.skipped` (and the batch's `skipped_count`, added to any rows the
  CSV parser rejected), and one warning per account names the count and the date. `rowCount` still
  counts every submitted row. An account with no effective date (none set, for example one created
  by the import page, or a statement anchor, below) never skips anything. The new-account form pre-fills the date with today, so
  clear it before importing history into an account that should keep older transactions.
- **Cleaning up rows imported earlier.** Rows stored before this rule existed, or before the date
  was set or moved later, are still counted on top of the opening balance.
  `deleteFinanceTransactionsBeforeOpeningDate(accountId)` deletes them in one write: splits and
  suggestions go with them, recurring-series detection re-runs, and a statement anchor is re-based.
  A surviving transfer partner only loses the dead group link (`transfer_group_id` cleared) and
  **stays a transfer** with its category and budget exclusion, so the other account's leg does not
  turn into income or an expense; this differs from [Undo](#undo), which demotes the partner
  because the import that paired it is being reverted (the per-row delete is shared and takes a
  `demote` / `detach` mode). Unlike undo it also deletes hand-categorized rows (reported in
  `userCategorized`) because the caller confirms first. It returns `openingDate: null` and deletes
  nothing when the account has no effective date (below), and throws for an unknown account. There
  is no undo button, so take a manual backup first. Deleted rows also leave the reports and budget
  history.
- **Where it shows.** `FinanceAccountsPage` computes the stale rows with
  `selectTransactionsBeforeOpeningDate` and shows a banner on the account (count, date, and the
  amount by which the balance is off) with "Supprimer ces transactions", a two-step confirmation
  that restates the count and the hand-categorized subset, and a result line.
- **Statement-anchored accounts have no effective date.** An account with a standing statement
  anchor (see "Statement import") is exempt from all of the above, whatever `balance_as_of` still
  says: its opening balance is re-derived from **every** transaction through the statement date,
  so an earlier transaction is valid history and the balance already matches. Import keeps those
  rows, the banner does not appear, and the cleanup deletes nothing. `effectiveOpeningDate`
  (`opening-date.ts`) is the one place that decides this, used by both stores and the accounts
  page; editing the opening balance by hand drops the anchor, and the date applies again.
- **Not covered.** Rows added by hand (`saveFinanceTransaction`) are not filtered; the cleanup
  banner covers them.

## Budget (Phase 5)

`src/domain/finance/budget.ts` is a pure, no-I/O envelope-budget engine —
every number the budget page renders comes from this file, matching the
`computeWeeklyReviewSummary` centralization pattern. Both
`FinanceSqliteStore.computeBudgetState` and
`FinanceMemoryStore.computeBudgetState` take an explicit `baseCurrency` and load the **same input shape**
(via a private `buildBudgetComputationInput`, shared with
`computeCoverOverspending` below) — **two** separate transaction arrays
through the end of the requested month (see "the two transaction arrays"
below), every `finance_budget_entries` row (any month, past or future), and
every category — and hand it to the same `computeFinanceBudgetState`.
**Rollover is never stored**: `carryIn` is recomputed from scratch on every
call, so correcting a transaction six months back automatically fixes every
later month with no migration and no stale cached balance.

Core formulas (all minor units):

```
activity(cat, month)   = Σ amount_minor of that category's transactions (splits expanded) in month
available(cat, month)  = carryIn(cat, month) + assigned(cat, month) + activity(cat, month)
carryIn(cat, month)    = 0 for the first budgeted month; otherwise the previous month's
                          available if it is >= 0, or (per that previous month's
                          overspend_policy) either the negative available itself
                          (carry_negative) or 0 (reduce_next_ready_to_assign, the default)
readyToAssign(M)       = onBudgetBalance(end of M)
                       − Σ available(cat, M) over kind = 'expense' categories (incl. Uncategorized)
                       − Σ assigned(cat, m) for all m > M
                       − deferredIncome(M)
```

There is **no** `+ deferredIncome(M − 1)` release term: `onBudgetBalance` is
a stock (an account balance at a point in time), not a flow, so money held
back from the previous month is still sitting in that same balance at the
end of this one with no further adjustment needed — adding a release term
back in would double-count it. `deferredIncome(M)` is the positive activity
of `kind = 'income'` categories with `defers_to_next_month = 1`; assigning
money to an income-kind category throws (`assertFinanceCategoryAssignable`),
since such a row would be counted by neither side of the balance invariant
(`budget.test.ts` asserts that invariant directly — independently
recomputing the expected balance from the test's own raw account/transaction
fixtures rather than by calling `computeFinanceOnBudgetBalance` itself —
under both overspend policies, on the spec's worked example, and across
consecutive deferred-income months).

**The two transaction arrays.** `FinanceBudgetComputationInput` carries
`transactions` (on-budget accounts in that base currency only, `excluded_from_budget = 0`, splits expanded —
drives `activity`/`available`) and a *separate* `balanceTransactions`
(**every** on-budget transaction, regardless of `excluded_from_budget`).
`onBudgetBalance(M) = opening_balance_minor + Σ balanceTransactions up to end
of M`, across on-budget accounts in the selected base currency — deliberately including excluded rows,
since a transfer (or any other excluded transaction) still moves real money
in and out of the account; `activity` must still exclude it. One
`excluded_from_budget` flag cannot serve both purposes, so the two pure
functions read two different arrays built from the same underlying
`finance_transactions` table.

**Quick-action amounts live on the category state, not in the UI.**
`computeFinanceBudgetState` computes `lastMonthAssignedMinor`,
`average3MonthsAssignedMinor`, and `assignAllReadyToAssignMinor` on every
`FinanceBudgetCategoryState` it returns (each delegates to the matching pure
helper — `computeAssignLastMonthAmount`, `computeAssignAverageLast3MonthsAmount`,
and the in-place `assignedMinor + max(0, readyToAssignMinor)` computation),
so `FinanceBudgetPage`'s "Mois dernier"/"Moy. 3 mois"/"Assigner tout le prêt
à assigner" buttons just read a field off the state it already holds and
write it straight through `setFinanceBudgetAssignment` — **no arithmetic in
the page**. "Cover overspending from another category" is the one quick
action that needs two categories' data at once, so it stays a dedicated
repository method, `computeFinanceCoverOverspending(monthKey, baseCurrency,
fromCategoryId, toCategoryId)`, implemented identically on both stores via the same private
`buildBudgetComputationInput` used by `computeBudgetState`, delegating to the
pure `computeCoverOverspending`; the page calls
`applyFinanceCoverOverspending(monthKey, baseCurrency, fromCategoryId, toCategoryId)`, which
writes both categories' new assignments in one writer-queue transaction.
`selectUnbudgetedCategories` picks out the "Non budgété" band (no assignment,
negative activity, and `availableMinor < 0` — spending already covered by
carry-in, and refunds, are never listed) and `computeUnbudgetedAssignAmountMinor`
is the one-click "Assigner" amount (the uncovered deficit, `max(0, -available)`);
`computeEnvelopePace`/
`computeEnvelopePaceFromState` give a simple spent-vs-elapsed-days fraction
per envelope (no forecasting yet — that is `src/domain/finance/forecast.ts`,
a later phase).

Repository methods: `getFinanceBudgetMonth` reads the advisory
`finance_budget_months` row (`ready_to_assign_note`, `closed_at`), defaulting
to an unsaved empty row rather than throwing when the month has never been
touched. `setFinanceBudgetAssignment(monthKey, categoryId, assignedMinor)` is
an idempotent upsert into `finance_budget_entries`; assigning `0` deletes the
row unless it holds a non-default overspend policy or a note (then the row is kept at
`0`, so an untouched `0.00` field blurring cannot reset the policy).
`setFinanceCategoryOverspendPolicy(monthKey, categoryId, policy)` writes
the policy onto the `(monthKey, categoryId)` entry — creating it with
`assigned_minor = 0` if it does not exist yet, purely so the policy has
somewhere to live — and onto every **already-existing** later entry for that
category; it never creates a future entry just to carry the policy forward.
`computeFinanceCoverOverspending` (above). `setFinanceBudgetMonthClosed`/
`setFinanceBudgetReadyToAssignNote` write the advisory `finance_budget_months`
row; closing a month is a UI-level freeze and changes no arithmetic.

## Screens (Phases 3–5)

### Flag gating

`AppSettings.financeEnabled` gates everything in this section:

- `AppShell`'s nav list supports a per-entry `flag` naming an `AppSettings`
  boolean; the "Finances" entry (`/finances`) carries `flag: "financeEnabled"`
  and disappears from the sidebar when the flag is false.
- `/finances/*` is always registered in `App.tsx` — a `FinanceRoutes` element
  reads `settings.financeEnabled` from `useAppContext()` and renders
  `<Navigate to="/" replace />` instead of its child routes while the flag is
  off, so a stale bookmark or deep link lands on Today rather than 404ing.
- Turning the flag on (in `SettingsPage`'s new "Finances" section, or by any
  other writer of `AppSettings`) does not retroactively create accounts or
  transactions — it only seeds the default category taxonomy once (see
  "Enabling the flag seeds categories" below) and reveals the nav entry and
  routes.

Settings also exposes `financeBaseCurrency` next to the toggle, the
alerts/notify-runout flags (Phase 7), and the three AI categorization flags
(Phase 8) — `financeAiCategorizationEnabled`, `financeAiAutoApplyEnabled`,
`financeAiAutoApplyMinConfidence` — rendered disabled (not hidden) while
`settings.aiEnabled` is false, with a helper line explaining the dependency.
`financeCoachContextEnabled` alone is still **not** shown: it remains a no-op
until the coach-payload integration ships (see "Forecasting and proactive
alerts (Phase 7)"), and showing a checkbox with no effect would be misleading.

### Enabling the flag seeds categories

The default French category taxonomy (`seedFinanceDefaultCategories()`, see
"Default category taxonomy" above) is seeded exactly once, gated on
`AppSettings.financeCategoriesSeededAt` being empty, from two independent
call sites that race harmlessly because the seed is `INSERT OR IGNORE`:

- `SettingsPage`: saving the finance section with `financeEnabled` flipped
  false → true calls `repository.seedFinanceDefaultCategories()` before
  `saveSettings`, then persists the marker in the same save.
- `AppProvider`'s boot sequence: if `financeEnabled` is already true and the
  marker is still empty (e.g. a settings row written by another path, or a
  fresh desktop install with the flag pre-set), the boot sequence seeds and
  sets the marker as one more idempotent startup step. The call is wrapped in
  its own `try`/`catch` and logs only a row count — a seeding failure is
  swallowed rather than thrown, so it can never become a new way to trip the
  eight-second startup timeout.

### Routes and shared tab bar

| Route | Screen |
|---|---|
| `/finances` | `FinanceOverviewPage` — net worth, net liquidity (cash vs short-term debt), this month's cash flow, account list with derived balances, a 6-month spending trend, top categories, and upcoming recurring bills (Phase 6) |
| `/finances/transactions` | `FinanceTransactionsPage` |
| `/finances/budget` | `FinanceBudgetPage` (Phase 5) |
| `/finances/reports` | `FinanceReportsPage` — category/merchant/person spend with drill-down, income-vs-expense trend, month-over-month comparison (Phase 6); bars compare amounts within each list, and Ce mois-ci / Mois dernier / Cette année set the range |
| `/finances/import` | `FinanceImportPage` |
| `/finances/accounts` | `FinanceAccountsPage` |
| `/finances/review` | `FinanceReviewPage` (Phase 4) |
| `/finances/rules` | `FinanceRulesPage` (Phase 4) |
| `/finances/categories` | `FinanceCategoriesPage` — add, rename, archive and restore categories (see "Category management") |

Every `/finances*` page renders `FinanceTabs`
(`src/components/finance/FinanceTabs.tsx`), a shared in-page nav bar. It only
lists tabs for screens that exist today (Overview, Transactions, Budget,
Reports in the bar; Import, Accounts, Review, Rules and Categories folded under
"Gérer", which names the current one) — adding a tab that 404s or
redirects would be worse than omitting it.

`FinanceOverviewPage`'s net worth and cash-flow totals only sum accounts/
transactions whose `currency` equals `AppSettings.financeBaseCurrency` —
minor units from different currencies are never added together. Any account
in a different currency still gets its own card (shown in its own currency)
and is called out by name in a banner (`excludedCurrencies`) rather than
silently excluded. Net worth itself counts **every** account regardless of
`onBudget`/`excludedFromBudget` — those are budget-only exclusions and never
remove money from net worth (see AGENTS.md "Repository parity").

**Net liquidity** (the "Liquidité nette" card under the net-worth hero) answers
"if I paid every short-term debt today, how much cash is left?". It is computed
by the same pure `computeFinanceNetWorth` (so both repositories return it with
no extra method) as `liquidAssetsMinor - shortTermDebtMinor`, base currency
only. Liquid assets are `checking`, `savings` and `cash` accounts; short-term
debt is `credit_card` and `line_of_credit` accounts
(`classifyFinanceLiquidityBucket`). `investment`, `asset` and `other` accounts
and long-term debt (`loan`, `mortgage`) are left out — they only count toward
net worth. The card also shows short-term debt as a share of liquid cash; the
result can be negative.

### FinanceAccountsPage (`/finances/accounts`)

CRUD for both household members (`finance_people`: add, archive/unarchive —
there is no hard delete) and accounts (`finance_accounts`: name, institution,
type, currency, owner person, ownership, on-budget toggle, opening balance as
of a date, an optional manual balance for reconciliation, close/reopen). Transactions
dated before an account's opening balance date are ignored at import and flagged, with a
confirmed delete, when already stored: see [Opening balance date](#opening-balance-date).

A `credit_card` or `line_of_credit` account also shows two extra fields in the form, "Jour
d'échéance du paiement (1–31)" and "Paiement minimum" (see "Credit payment due date and
minimum"); the list line under the balance shows the next due date and minimum.

Each account's derived balance (opening balance + Σ its transactions) is
computed by the pure `computeDerivedBalanceMinor` in
`src/domain/finance/account-balance.ts` (tested directly, no repository
involved) and shown next to every account. When the account also carries a
manual `currentBalanceMinor` (entered as a reconciliation check, typically for
an `asset`/`investment` account with no transaction feed), the sibling pure
function `computeReconciliationDiscrepancy` compares the two and the page
shows a discrepancy banner whenever they disagree.

### FinanceImportPage (`/finances/import`)

1. A "take a manual backup first" notice with a one-click manual backup button
   (desktop only) — undo only covers the most recent import batch per
   account, so an earlier mistake is not recoverable through the UI alone.
2. `<input type="file" accept=".csv,text/csv" multiple>`. Each selected file's
   bytes are read with `FileReader` (not `File.arrayBuffer()`/`File.text()`,
   which jsdom — this app's Testing Library environment — does not
   implement) and decoded by `decodeCsvBytes` in
   `src/lib/finance/import-request.ts`: UTF-8 first, and if that decode
   contains a replacement character (U+FFFD), a second pass re-decodes the
   same bytes as windows-1252 (lossless for any byte sequence) and the page
   shows a banner telling the user the file was re-read. `parseCsv` (Phase 1)
   then turns the decoded text into a header and rows.
   A file with **no header line** (typical of a bank's raw export) is supported: when
   the first line holds a date (`looksLikeDataRow`) the page pre-checks "Ce fichier n'a
   pas de ligne d'en-tête", and the user can tick or untick it for any file (which
   re-parses and resets the mapping). `parseCsv(text, undefined, { hasHeader: false })`
   then reads every line as a transaction and names the columns "Colonne 1…N"; the
   mapping selects, date-format inference (first column) and preview work on those names,
   and row-error/warning line numbers start at 1. The saved profile's signature is
   `buildHeaderSignature(header, false)` — a hash of the column count only, kept apart
   from any real header's signature — so a repeat headerless import with the same number
   of columns reuses its mapping. The flag itself is not stored (no migration).
3. Profile auto-detection: `buildHeaderSignature(header)` is compared against
   every saved `FinanceImportProfile` and against the bundled `MINT_PROFILE`;
   a match pre-fills the column map, date format, and amount mode. No match
   falls back to an empty column map, `single_signed` amount mode, and a
   best-effort date-format guess from `inferDateFormat` over the first 20
   rows (the mapping UI shows a banner when that guess is ambiguous).
4. A mapping form lets the user remap every column (date, description,
   original description, amount — as a single signed column, debit/credit
   columns, or amount + transaction-type column — account, category hint,
   notes, labels) and the date format, with a first-20-row raw preview table
   underneath.
   In debit/credit-columns mode the non-zero side wins: banks that print `0` in the
   unused column (instead of leaving it blank) still import credits as positive.
   In single-signed mode an "Inverser le signe des montants" checkbox flips every
   amount, for credit-card exports that print purchases as positive numbers. It is
   persisted on the profile as `signConvention = "inverted"` (the existing
   `sign_convention` column, no migration; `null` keeps the file's signs), so a
   repeat import of the same header reuses it. Purchases positive, payments negative:
   inversion makes purchases expenses and payments money in. When the amount column
   is mapped and no amount is negative — or the file is bound to a credit-card
   account and positives outnumber negatives — the page shows a banner suggesting
   the inversion. Amount parsing accepts a currency symbol on either side of the sign
   (`-$12.00` and `$-12.00`).
5. Account binding: when the profile maps an account column, the page lists
   every distinct value seen in that column in the file and lets the user
   bind each one to an existing account or create a new one inline. A newly
   created account's `external_key` keeps only the last 4 digits of a
   contiguous 6+ digit run (`\b\d{6,}\b`) found in the bound label, e.g.
   `"Checking 1234567890"` → `"****7890"`; a label with no such run (e.g.
   `"Checking"`) is stored as-is. Matching also masks the file's raw label the
   same way before comparing it against a saved `external_key`, so a repeat
   import whose column happens to format the same real-world account
   differently (e.g. `"CHK 1234567890"` the next month) still auto-binds to
   the existing account instead of asking the user to re-bind. When the
   profile has no account column, a single "this file is one account"
   dropdown is used instead.
6. The profile (with the user's final mapping) is saved via
   `saveFinanceImportProfile` before import. Repeating the same file (or any
   file with the same header signature) reuses that matched profile's id
   rather than minting a new one — `finance_import_profiles.signature` is
   unique, so a fresh id on every import would collide with itself on the
   second import of the same export. The mapped rows are built by the pure
   `buildImportRequest`/`buildImportRows` in
   `src/lib/finance/import-request.ts` (tested directly): rows that fail to
   map (bad date/amount/description) or whose account cannot be resolved are
   collected as errors rather than thrown, and reported in the result panel
   instead of aborting the whole import.
7. `repository.importFinanceTransactions(request)` runs the Phase 2 pipeline;
   the result panel shows imported/duplicates/skipped/errors/new
   accounts/transfers-detected counts, the near-duplicate list (similarity and
   date-diff per match), and any parse warnings.
8. A batch history list (`listFinanceImportBatches`) shows every past import
   with its counts. Undo is offered only on the most recent batch **per
   account** (computed client-side from the newest-first batch list), matching
   the repository's own restriction; a refused-rows count from a partially
   refused undo (rows with `category_source = 'user'`) is surfaced as a
   banner.

### Statement import (`/finances/import`, "Relevé de compte (PDF)")

A card above the CSV importer reads the **latest statement** (PDF) of a chequing,
savings or credit-card account and uses its closing balance as the account's
starting point. Only the most recent statement matters: applying one replaces
the previous starting point, it does not accumulate.

1. **Extraction is local first.** `extractPdfText` (`src/lib/finance/statement-pdf.ts`)
   reads the text layer with pdf.js (`pdfjs-dist`, legacy build, lazy-loaded chunk, no
   network). pdf.js runs **on the main thread**: its worker code is imported through
   the bundler and handed over as `globalThis.pdfjsWorker`, so there is no separate
   Worker script to be served from the desktop webview's custom scheme (the one
   fragile part of the first version). Page text is read from
   `page.streamTextContent()` with an explicit `reader.read()` loop, not
   `page.getTextContent()`: the latter iterates the stream with `for await`, and
   `ReadableStream` async iteration is missing from the WebKit shipped with current macOS
   (the desktop app's engine), where it fails with `undefined is not a function (near
   '...value of readableStream...')`; a test removes that feature to keep the guarantee.
   It reads at most the first 12
   pages, groups fragments into visual lines, and separates columns with a wide
   gap so `label    amount` rows stay on one line. A password-protected PDF or one
   with no selectable text (a scan) raises `StatementPdfError`
   (`encrypted` / `no_text` / `unreadable`); the UI shows a specific message (for a
   generic failure it appends the technical reason — error name and message, never
   statement content — and writes the same to the debug log) and
   the review form still opens (blank) so the user can type the figures; the
   file input is cleared so the same file can be chosen again to retry. A read or
   AI reply that finishes after a newer file was chosen is discarded.
2. **Deterministic parser.** `parseStatementText`
   (`src/lib/finance/statement-parser.ts`, pure, French + English labels) finds
   the closing balance (`Nouveau solde`, `New balance`, `Closing balance`,
   `Total new balance`, `Account balance`, `Solde au …`, …), the opening balance, the
   statement date / period, the product name, bank (Banque Nationale, Desjardins, RBC, TD, BMO, Scotia, CIBC,
   Tangerine) and account type, the last
   four digits of the account or card number, and a currency code. Lines about
   an available balance, credit limit, minimum payment, payment or interest are
   never read as the balance. Every plausible closing-balance line is kept in
   `balanceCandidates` (the same figure printed twice, e.g. summary and payment
   stub, counts once) so a multi-account statement is resolved with one pick.
   Statements lay several columns on one visual line, so a label only owns the
   amount printed **directly** after it (no words in between); a word attached to
   the label (`Available`, `Rewards`, `Cash limit`, …) disqualifies it, interest
   rates (`21.99 %`) are not money, and a bare `Balance` label only borrows the next
   line's amount when the line is just that word. Two "captions above values"
   layouts are understood: a caption row that starts with the balance label
   (`NOUVEAU SOLDE | PAIEMENT MIN. | DATE D'ÉCHÉANCE`) takes the first amount on the
   first value row below, and a summary table whose caption row also names the
   previous balance and ends with the new balance takes the last figure of its
   `TOTAL` row. The statement date is the first date after a statement-date caption
   (not the due date beside it), and a period caption may have its dates up to three
   lines below. A statement whose captions read `A.-Y. MO. J.-D.` prints year-first
   dates (`26 09 17`, `26/08/18 AU 26/09/17`) and is read as year-month-day;
   `2026/10/08` and `2026 10 08` are always understood. A period whose start has no year (`du 10 SEPT au 09 OCT 2026`) takes
   the end's year, or the year before when the start month is later (a period crossing New Year);
   French abbreviations (`SEPT`, `OCT`, `JANV`, …) and the misspelling `Revelé du` are accepted. `Total balance` / `Solde total` is preferred over `Balance due` / `Montant exigible` (installments not yet due are still owed;
   both stay selectable candidates), and a `Previous`/`Opening` word before a label makes it an
   opening figure, never the closing one. The account type comes from the statement's own wording, not from card brands: a
   header naming a line of credit wins, then strong card signals (credit limit, minimum payment,
   available credit) unless the activity has withdrawal and deposit columns, then chequing /
   savings wording in the first 30 lines (`forfait bancaire`, `compte courant`, `épargne`) —
   because "Visa Débit" and another issuer's card name appear in chequing activity. A
   balance line may carry a connector before its date (`solde de clôture le 15 septembre 2026
   = 1 022,79 $`). Column gaps survive as a double space, so a footnote digit before an amount
   (`Montant exigible 1   893,68 $`) is never glued onto it as a thousands group. A currency code is trusted only
   when a single code appears outside foreign-exchange notes
   (`14.60 USD @ 1.4253 incl. 2.5% conversion fee` on a CAD card).
   The statement date is, in order: a line naming it explicitly (`Date du relevé`,
   `Statement date`, …); the end of a range under a real period label (`Période`,
   `Statement period`); a date printed on the balance line; and only as a last
   resort any unlabelled "du … au …" range (a promo or rate window must never win
   over an explicit date). A numeric `a/b/yyyy` date that reads both ways is read
   day-first and flagged `dateAmbiguous`. A trailing `CR` / `DR` on the balance is
   kept (`closingBalanceMarker`) and shown in the field. `confidence` is `high`
   only when a balance and an unambiguous, non-conflicting date were found with no
   competing balances.
3. **AI reading, reconciled with the parser** (`src/lib/ai/finance-statement-extraction.ts`,
   `src/lib/finance/statement-reconcile.ts`). Available only when `aiEnabled`, an API
   provider is ready and `aiPayloadScope` is not `metrics`. Two ways to run it:
   - **Opt-in automatic** (`financeAiStatementEnabled`, Settings → Finances, off by
     default): choosing a PDF runs the local parser first (the form fills immediately),
     then the AI reads a masked, bounded excerpt and the two readings are reconciled.
   - **Manual** (setting off): when the parser's confidence is not `high`, the user
     expands "Essayer l'IA…", sees the exact excerpt that would be sent, and clicks
     "Analyser avec l'IA". The same reconcile step runs on the result. If the automatic
     read fails, the manual retry is offered.

   It is a direct gateway `generateText` call (not a persisted `AiSurface`; no `ai_messages`
   row) using the `finance_categorization` model override or `aiModel`. The reply is
   validated (decimal balance string, real ISO dates, 4-digit last-four, 3-letter
   currency, account type from a fixed list). **Reconcile rules**: the parser's value
   stays the default wherever it found one; the AI fills only what the parser could not
   find; where both have a value and they differ (balance compared by magnitude, so a
   printed `CR` is not a disagreement; date; last four), the parser's value stays and a
   banner shows both with a "Utiliser la valeur de l'IA" button — the AI is never applied
   silently. Both agreeing on balance and an unambiguous date makes the reading `high`
   confidence; an AI-only value is never better than `medium`; any disagreement is
   `medium`. A late AI reply never overwrites a field the user already edited. Privacy
   contract: [ai-settings-and-privacy.md](ai-settings-and-privacy.md#finance-statement-extraction).
4. **The user always reviews.** The form shows the account, the statement date,
   and the balance exactly as printed. The account is auto-selected when the
   statement's masked number matches exactly one account's `external_key`;
   otherwise "+ Créer un nouveau compte à partir du relevé" is pre-selected, with
   name (the product name printed on the statement plus the last four digits, e.g.
   "Walmart Rewards Mastercard (2035)"), type (credit card / chequing / savings /
   line of credit inferred from the wording), and currency (the statement's code, else
   `financeBaseCurrency`) pre-filled and editable. Applying then creates an
   individual, on-budget account (`external_key` = `****<last4>` unless another
   account already uses it, opening balance 0) and applies the statement to it in the
   same click — a later statement for that card binds to it automatically. The new
   account is selected before the balance is applied, so a failure part-way retries
   against it instead of creating a duplicate. Warnings: ambiguous date,
   currency different from the account's, and "a more recent statement was already
   applied to this account".
5. **Applying** calls `repository.applyFinanceStatementBalance({ accountId,
   statementDate, balanceMinor })`. `balanceMinor` is the account's signed balance:
   `statementAmountToAccountBalanceMinor` (`src/domain/finance/statement-balance.ts`)
   stores an amount owed on a `credit_card` / `line_of_credit` / `loan` /
   `mortgage` as a **negative** balance (a printed credit becomes positive) and
   leaves asset accounts as printed. A `CR` / `DR` marker states the direction
   explicitly (`CR` in your favour = positive, `DR` owed = negative) and is used as
   typed, without negating again (`statementInputToAccountBalanceMinor`).

**What "use as the starting balance" means.** Balances stay derived
(`opening + Σ transactions`). The applied statement is a **standing anchor**: its
`statement` balance snapshot (one per account — applying a statement replaces the
previous one) defines `opening_balance_minor = snapshot.balance − Σ(transactions on
the account posted on or before snapshot.as_of_date)`. That formula runs when the
statement is applied **and again after every transaction save, import and import
undo** (`reanchorStatementAccounts` in both stores, inside the same transaction
as the write), so a late in-period transaction or an undone batch never moves the
balance on the statement date off the statement. Consequences:

- the derived balance **as of the statement date equals the statement exactly**;
  transactions imported earlier are kept and absorbed, transactions after that date
  keep flowing on top, and every consumer (accounts page, budget, net worth, daily
  snapshots, forecast) stays correct with no change;
- `finance_transactions` is never modified, and re-applying the same statement is
  idempotent;
- a `finance_account_balance_snapshots` row with `source = 'statement'` is written
  for the statement date; the daily `derived` snapshot job never overwrites that
  row. Derived snapshots already stored for other dates are not rewritten, so the
  net-worth history can show a step where a statement re-bases an account;
- hand-editing the account's opening balance on the accounts screen supersedes the
  anchor (the statement snapshot is dropped), so the edit is never silently
  reverted by the next transaction write;
- `current_balance_minor` / `balance_as_of` (the manual reconciliation check) are
  left as they were.

`applyFinanceStatementBalance` is implemented identically in `FinanceSqliteStore`
(one `BEGIN IMMEDIATE` block inside `writeExclusive`) and `FinanceMemoryStore`, and is
covered by `repository.contract.ts`'s statement tests (late save, import and undo
keep the anchor; same-day derived snapshot; replacement; manual-edit override). Take a
manual backup first, as for CSV imports: the previous opening balance is returned in
the result (`previousOpeningBalanceMinor`) but there is no undo button.

### Account update tracking (weekly review and `/finances`)

`FinanceAccountFreshnessCard` (`src/components/finance/`) lists the **open** accounts that need
a CSV or a statement, so the weekly budget review shows what is left to import. Accounts that
are up to date are not listed (when none are due the section says so). It renders only while
`financeEnabled` is on, embedded under the "Budget" ritual section of `/semaine` (`embedded`
drops the card chrome). It reloads when the app's local `calendarDay` rolls over (midnight,
focus, visibility), so ages never stay on yesterday; while loading it shows a short loading
line. Each row shows a `À mettre à jour` chip, the account and institution, "Données
jusqu'au …" (or "Relevé du …", or "Aucune donnée importée, compte créé le …") with the age in
days, and the account's cadence, most overdue first; a button links to `/finances/import`.

The `/finances` overview has no separate list: it runs the same loader and marks each account
row in its "Comptes" section with a small green `À mettre à jour` pill (`finance-row__update`)
when the account is due. Every open account row also always shows a muted data-date line
(`finance-row__meta`, "Données jusqu'au …", "Relevé du …" or "Aucune donnée importée, compte
créé le …", short date with year) so the balance's age is visible without opening anything. The read goes through `useAsyncResource`, so a slow response from
before a local-day rollover cannot overwrite the new day's pills; a failing read leaves the
pills out rather than breaking the overview.

Rules (pure, `src/domain/finance/account-freshness.ts`, tested directly):

- **Cadence**: each account may carry its own `updateCadenceDays` (whole days, 1–365; column
  `finance_accounts.update_cadence_days`, migration 41, edited on `/finances/accounts` in the
  "Fréquence de mise à jour (jours)" field — blank clears it). Without an override, on-budget
  accounts are expected weekly (7 days) and every other account monthly (30 days).
  `cadenceDaysForAccount` is the single place that decides and ignores a stored value that is
  not a whole number in 1–365 (falls back to the default rather than mis-classifying the
  account); the card labels 7 and 30 as weekly/monthly and anything else as "tous les N
  jours". `saveFinanceAccount` keeps the stored cadence when a caller omits the field
  (`undefined`); only an explicit `null` clears it.
- **Data-through date** = the newest of the account's latest transaction `posted_date`
  (transfers included), its latest `source = 'statement'` balance snapshot date, and its
  manual **verified-on** day. Import time is deliberately not used — importing an old file
  must not make an account look current.
- **Manual verification** (`finance_accounts.last_verified_on`, migration 45, local
  `YYYY-MM-DD`, nullable): a quiet account with no new transactions would otherwise stay
  "À mettre à jour" forever. Each due row in `FinanceAccountFreshnessCard` has a "Marquer à
  jour" button (`markFinanceAccountVerified`, `account-freshness-loader.ts`; the same button sits on
  the `/finances` account rows, and only on rows flagged `À mettre à jour`) for when the
  balance matches the bank: it stamps today's `calendarDay` on the account and the row leaves
  the list until one full cadence has passed again. The verified day only wins when strictly
  newer than the transaction/statement date (a tie keeps the imported-data label); it reads as
  "Vérifié le …" (`dataThroughSource = "verified"`) in the card and on the `/finances`
  account rows. A malformed stored value is ignored and a future day counts as age 0.
  `saveFinanceAccount` keeps the stored day when a caller omits the field (`undefined`); only
  an explicit `null` clears it, and the accounts form never touches it.
- **Due** when the data-through date is at least one full cadence old (a Sunday review sees
  last Sunday's data as due). An account with no transactions and no statement has no
  "never imported" state: it counts from its creation date (local day of `created_at`), so an
  account the user never imports only turns due once a full cadence has passed since it was
  created, and importing resets the clock to the data dates. Future-dated postings count as
  age 0. Closed accounts are skipped.
- Sort: due before fresh; budget accounts before others, then most overdue.

`loadFinanceAccountFreshness` (`src/lib/finance/account-freshness-loader.ts`, `today` passed
in by the caller) gathers the two dates through `listFinanceAccounts`,
`listFinanceLatestTransactionDates` (one grouped `MAX(posted_date) … GROUP BY account_id` read
on SQLite, a single pass in memory — never a table scan per account) and
`listFinanceAccountBalanceSnapshots`. Both stores behave identically, covered by
`repository.contract.ts`. A quiet account that is
genuinely current but had no activity for a cadence shows as due until it is marked verified
(or a statement is applied) — or give it a longer cadence if that is the usual rhythm.

### Credit payment due date and minimum

Credit cards and lines of credit can carry the day of the month their payment is due, so the
screens say when to pay and how much at least. Both values are optional account fields edited on
`/finances/accounts` (only shown for those two types; saving the account as another type clears
them), stored in `finance_accounts.payment_due_day` (whole day 1–31) and
`finance_accounts.minimum_payment_minor` (positive minor units), migration 44, both nullable with
no backfill — an existing account shows nothing until the user opts in. `saveFinanceAccount`
keeps the stored values when a caller omits the fields (`undefined`); only an explicit `null`
clears them, as for the update cadence.

Rules (pure, `src/domain/finance/credit-payment.ts`, tested directly):

- **Opt-in**: `computeFinanceCreditPaymentDue(account, balanceMinor, today)` returns `null` for
  other account types, closed accounts, and accounts with neither a valid due day nor a stored
  minimum. A stored value outside the allowed range is ignored, not mis-read.
- **Next due date**: the due day this month if it is today or later, otherwise next month. A day
  past the end of a short month (31 in April, 30 in February) lands on that month's last day.
  Today counts as due today (`daysUntil = 0`).
- **Amount owed** is the derived balance's negative part (`max(0, -balance)`); a zero or positive
  balance owes nothing and the minimum is `0` ("Aucun solde à payer").
- **Minimum**: the stored value when set, capped at what is owed. When blank it is **inferred** as
  `max(10.00, 3 % of the balance owed)` rounded up to a minor unit and never above the balance
  (`inferMinimumPaymentMinor`; the floor scales with the currency's exponent). This is a typical
  Canadian card rule, not the issuer's figure, so it is labelled "Minimum estimé" until the user
  types the real one from the statement. It is not read from imported statements.
- **Soon**: when something is owed and the due date is within 7 days the line is highlighted.

`FinanceCreditPaymentLine` renders "Échéance le … (dans N jours) · Minimum estimé : …" under the
account on `/finances/accounts` and in the account rows of the `/finances` overview. Nothing is
stored per payment — the app does not know whether a payment was made, only the current balance.

### Category management (`/finances/categories`)

`FinanceCategoriesPage` is the only UI over `saveFinanceCategory` and
`archiveFinanceCategory` (no new repository method, no migration). The taxonomy
is two levels: a *group* (`parentId = null`) holds *categories*. System
categories (`isSystem`) are never listed.

- **Add**: a name plus a parent group, or "Nouveau groupe" with a type
  (`expense` or `income`; transfer/internal stay system-only). A category
  inherits its group's `kind`. The new row is appended after its siblings
  (`nextCategorySortOrder`) with a client-generated `fincat:<uuid>` id, so it
  can never collide with the seeded `fincat:*` slugs. Writes are serialized (a
  second click while a save is pending is ignored) and the parent group is
  re-read before saving, so a stale selection can never create a category under an
  archived group.
- **Rename** inline. Names must be non-empty and unique among *active* siblings
  of the same parent, ignoring case and accents (`validateCategoryName`).
- **Archive** asks where the category's transactions go (same-kind active leaves;
  expense categories may also go to the system "Non catégorisé", income never —
  that bucket is an expense envelope and would stop the income counting toward
  Ready to Assign; `listReassignTargets`) and calls `archiveFinanceCategory`.
  With no valid target the button is disabled. In one write the repository moves
  the category's transactions, splits and merchant memory, **adds each month's
  budget assignment to the target's envelope** (so no funded envelope is left
  hidden), repoints its **recurring series**, and retargets its **pending
  suggestions** (dismissed instead when the target is "Non catégorisé"). Enabled
  rules that pointed at the category are repointed to the same target by the page.
  A group with active categories cannot be archived until they are. Archived
  categories are never suggested again: `classifyTransaction` skips memory entries
  and bundled seeds whose category is archived (`inactiveCategoryIds`), and
  `decideFinanceCategorySuggestion` throws when asked to accept an archived
  category. Archived taxonomy seeds stay archived (the seed is `INSERT OR IGNORE`).
- **Restore** from "Catégories archivées" re-activates a category, refusing when
  its group is still archived or an active sibling already has that name.

The pure rules live in `src/domain/finance/category-management.ts`. Budget,
reports, rules and transaction pickers read `listFinanceCategories()` and pick up
new groups and categories without further changes.

### FinanceTransactionsPage (`/finances/transactions`)

The list is one table: selection, date, description (with its account and category source),
category and amount. Scope, transfer, exclusion and split actions sit under "Plus" in the row.

A paged (25 per page), filtered (date range, account, category, person, free
text search, uncategorized-only) transaction list. Each row supports:

- A category-source badge (`transactions.categorySource.*`, one of `user`,
  `rule`, `memory`, `seed`, `ai`, `default`) next to the date/account/amount
  line, so it is visible at a glance whether a row's category came from a
  manual edit or an automatic stage.
- Inline category edit via `setFinanceTransactionCategory`, with a
  per-row scope selector (`this` / `this_and_future` / `all_matching`) that
  is read at edit time — there is no separate "apply" step. The select always
  has a real category selected (falling back to the system
  `fincat:non-categorise` id rather than an empty `""` option), so every
  change sends a concrete, non-empty `categoryId`; both `FinanceSqliteStore`
  and `FinanceMemoryStore` also reject an empty `categoryId` defensively. When
  the scope is `all_matching` and other rows were backfilled, a banner reports
  the count and offers "Annuler la recatégorisation groupée", which calls
  `revertFinanceCategoryBackfill` with the result's `backfill` entries (see
  "Learning entry point" above) — the banner and its undo apply to only the
  most recent `all_matching` edit in the page's session.
- A split editor (`FinanceTransactionSplit[]`) with client-side sum-invariant
  validation matching the repositories' own `validateSplitTotal`: a non-empty
  allocation must parse and sum exactly to the parent's `amountMinor`; removing
  every row saves an empty list, which clears the splits and restores the
  uncategorized parent. Save stays disabled until that transaction's existing
  splits have loaded, and a superseded load is ignored.
- **Split from an invoice (AI).** Inside the split editor, "Répartir à partir d'une
  facture" takes a PDF (text layer, read locally by `extractPdfText`) or a PNG/JPEG/
  WebP image (≤ 12 MB; larger photos are re-encoded to ≤ 1800 px JPEG when a canvas
  is available) and proposes the amount-per-category split. It is
  `src/components/finance/InvoiceSplitAssistant.tsx` →
  `src/lib/finance/invoice-file.ts` (file → text or data URL) →
  `src/lib/ai/finance-invoice-split.ts` (prompt, call, validation) →
  `src/lib/finance/invoice-splits.ts` (pure reconciliation). Flow: pick a file, the
  user sees exactly what will be sent (the masked text, or the image's name and
  size) and clicks "Envoyer à l'IA"; nothing is sent before that click. The reply
  only **replaces the editor's draft rows** — nothing is written until the user
  clicks Enregistrer, which goes through the usual `saveFinanceTransactionSplits`
  validation. It is not an `AiSurface`, is not persisted, and has no setting of its
  own: it is available when `aiEnabled`, an API key and a `aiPayloadScope` other than
  `metrics` are set (otherwise the editor says how to enable it instead of showing an
  upload). It uses `aiSurfaceModels.finance_categorization` when set, else `aiModel`;
  an image needs a model that accepts images. No repository method or migration.
  - The model may only choose from the allowed categories (active, non-system,
    leaf expense/income categories); an id outside that list becomes an
    uncategorized row the user must fill and is counted in a note.
  - **Amounts are reconciled locally.** The model's amounts are only weights:
    `reconcileInvoiceSplits` merges lines of the same category, ignores
    non-positive/fractional lines, signs the result like the parent, and when the
    lines do not already sum to the transaction rescales them with the
    largest-remainder method (BigInt, exact) so the draft always balances. A rescale
    is flagged ("ajustés proportionnellement"), and an invoice total more than 1 %
    (and 2 minor units) away from the transaction amount is flagged as a probable
    wrong invoice or partial payment. A line that rounds to zero is dropped.
  - Privacy contract: [ai-settings-and-privacy.md](ai-settings-and-privacy.md#finance-invoice-split).
- Accounts can be edited in place (id, external key, notes, closed state and order
  are preserved; the currency is locked once saved). Currencies are validated with
  `normalizeCurrencyCode` before persisting, in accounts and in Settings.
- Imports parse each row with its bound account's currency, mask the account column
  in the stored source row and in default account names, and pass CSV parser
  warnings and mapping errors to the repository as `FinanceImportRequest.rejected`
  so they land in the batch's skipped/error counts, `error_summary` and warnings.
- Unmark transfer (calls `clearFinanceTransfer`) is a per-row action. Marking
  a *pair* as a transfer is a bulk action instead: selecting exactly two rows
  enables "Marquer la paire comme virement" in the bulk toolbar, which calls
  `setFinanceTransfer({ transactionIdA, transactionIdB })`. Different
  accounts and mirrored amounts are not required, but the page shows a
  non-blocking warning when the two selected rows share an account or their
  amounts' magnitudes differ, since either is a sign the pair is not really
  a transfer.
- Exclude/include from budget and from reports (`bulkUpdateFinanceTransactions`
  on a single id).

A bulk-selection toolbar appears once at least one row is checked: apply a
category, exclude the selection from budget/reports, or (with exactly two
rows selected) mark the pair as a transfer.

### FinanceBudgetPage (`/finances/budget`, Phase 5)

A month selector (previous/next, via `addMonthsToMonthKey`), a "Prêt à
assigner" header (amount plus an editable note persisted through
`setFinanceBudgetReadyToAssignNote`), and an envelope grid grouped by
category group (`parent_id === null`), with Assigned (inline-editable —
rendered via `minorToInputString(assignedMinor, currencyExponent(baseCurrency))`,
never `amountMinor / 100`, and parsed on blur via `parseAmountToMinor({
exponent: currencyExponent(baseCurrency) })` before writing through
`setFinanceBudgetAssignment`), Activity, and Available columns per leaf
category. Per-row controls, **all reading an already-computed field off
`computeFinanceBudgetState`'s result rather than recomputing anything in the
page**, folded under an "Options" disclosure (opened automatically while the
envelope is overspent): an overspend-policy select (`setFinanceCategoryOverspendPolicy`),
"Mois dernier" (writes `category.lastMonthAssignedMinor`), "Moy. 3 mois"
(writes `category.average3MonthsAssignedMinor`), "Assigner tout le prêt à
assigner" (asks for confirmation with the resulting amount, then writes
`category.assignAllReadyToAssignMinor`), and — only while
a category's `availableMinor` is negative — a source-category picker plus
"Couvrir" that calls `repository.applyFinanceCoverOverspending` (one atomic
write of both totals). Parent categories that hold spending or an assignment get
their own row above their leaves. Writes run through one in-page queue and
quick actions re-read `computeFinanceBudgetState` inside the queued task, so
overlapping clicks cannot reuse a stale Ready to Assign; a stale month load is
discarded and write/load failures render an alert. A queued write remains tied
to its original month after navigation, but it cannot refresh or overwrite the
newly selected month. Draft assignments and notes retain newer local edits while
an older save or refresh is in flight. The budget totals exclude on-budget
accounts in other currencies and show the same currency-exclusion notice as the
Overview; credit-card balances remain visible in each card's own currency.
Closed on-budget accounts are included when determining that currency-exclusion
notice because their balances still participate in budget arithmetic. While a
selected month is loading, every budget mutation, including close/reopen, is
disabled; once loaded, close/reopen derives its action from that month's stored
`closed_at` value.
Blurring an unchanged
assignment is a no-op. A "Non budgété" band (from
`selectUnbudgetedCategories`) lists categories with uncovered spending, each
with a one-click "Assigner" that adds `computeUnbudgetedAssignAmountMinor(category)`. A plain "solde
des cartes de crédit" line lists each on-budget credit-card account's
derived balance (`computeDerivedBalanceMinor`) — the v1 simplification from
the spec's "Credit-card payment categories" decision, not a payment
envelope. "Clôturer le mois"/"Rouvrir le mois" toggle
`finance_budget_months.closed_at` and disable every input while closed; this
is advisory only and never changes arithmetic.

### FinanceReviewPage (`/finances/review`, Phase 4, extended by Phase 8)

The pending-suggestion queue (`listFinanceCategorySuggestions("pending")`),
grouped by `merchant_key`. A suggestion always proposes a **category** for a
transaction, never a merchant name. Within a merchant, suggestions proposing the
same category from the same `origin` (`memory` | `seed` | `ai`) collapse into
one line — "Catégorie suggérée : X — N transaction(s) · confiance min–max % ·
origine" — with a "Voir les N transaction(s)" disclosure listing each
transaction's date, amount and description. Actions are routed through
`decideFinanceCategorySuggestion`, once per suggestion behind the line:

- **Accepter** — `status: "accepted"` on every suggestion of the line, which
  applies the suggested category via
  `setFinanceTransactionCategory({ scope: "this" })` and reinforces
  `finance_merchant_memory` exactly like a manual edit.
- **Corriger** — opens a category picker; choosing one sends
  `status: "corrected"` with that `categoryId` for **every pending suggestion of
  the merchant** (including lines that proposed a different category), which
  flips memory to the chosen category and resets its confidence to `0.6` (see
  `applyMerchantMemoryCorrection`).
- **Rejeter** — `status: "dismissed"` on every suggestion of the line. The
  transactions' categories are left untouched; each dismissed suggestion row
  becomes the negative signal `classifyTransaction` reads for the 90-day
  `(merchantKey, categoryId)` suppression window on the next import or
  reclassify.

"Accepter tout au-dessus de {{threshold}}%" bulk-accepts every pending
suggestion at or above an 80% confidence floor (a page constant, not a
setting). "Réappliquer les règles" calls `reclassifyFinancePending()` and
reports how many transactions changed and how many new suggestions were
created — useful right after creating or editing a rule on `/finances/rules`.

"Classer les en attente (IA)" calls `FinanceCategorizationService.classifyPending`
(see "AI categorization (Phase 8)" below) and is disabled — not hidden — unless
`settings.aiEnabled` and `settings.financeAiCategorizationEnabled` are on and a
[provider is ready](ai-settings-and-privacy.md#who-answers) (the
service itself only checks `financeAiCategorizationEnabled` and
`aiPayloadScope !== "metrics"` and records a `skipped` run when AI is
unconfigured), with a helper line explaining the dependency and a `title`
tooltip stating the action has a cost. The click is serialized with the other
review actions (`exclusive`/`busyRef`, so a double-click cannot start two
runs and "Réappliquer les règles" cannot run mid-call), and it passes
`bypassCache: true` because it is an explicit re-run. The result message
reports how many merchants were actually sent to the provider (a cached answer
says none were sent), how many suggestions were created and auto-applied, and
how many were skipped because they were recently dismissed; when a later chunk
fails, the counts from the chunks that succeeded are kept next to the warning.
After an import, a non-throwing AI failure (`result.warning`) is logged and
shown as a non-blocking line on the import page; the import itself still
succeeds.

When the AI stage runs after an import and examined at least one merchant, the
import result card reports how many merchants were analysed, how many
suggestions were created and how many were auto-applied, with a link to
`/finances/review` — suggestions below the auto-apply threshold are only
`pending` there, so without this line a successful run looked like nothing had
happened.

When the AI stage does not run after an import — `financeAiCategorizationEnabled`
off, AI not enabled or no API key, or `aiPayloadScope === "metrics"` — and
`listFinanceUnknownMerchants` still reports merchants without a category, the
import result card shows a banner saying how many merchants lack a category, why
AI did not suggest anything, and a link to Settings (`/parametres`). Nothing is
sent to the provider and no setting is changed by this hint.

### FinanceRulesPage (`/finances/rules`, Phase 4)

CRUD for `finance_rules`: name, priority, a single `descriptionContains`
matcher field (the full matcher shape — `descriptionRegex`, `accountIds`,
`personId`, amount bounds, `sign` — is supported by the engine and the
repository but not yet exposed in this form), and a category action. Each rule
card shows its applied count (counted when a rule changes a transaction; a re-run
that finds nothing new neither rewrites the transaction nor counts) and enable/disable and delete actions
(`saveFinanceRule`/`deleteFinanceRule`). "Appliquer aux transactions
existantes" calls the same `reclassifyFinancePending()` as the review page's
"Réappliquer les règles" — the two buttons are the same action surfaced on two
screens, matching how a newly added rule should retroactively reach rows that
already exist.

## Tracking, reports, recurring, net worth (Phase 6)

Pure engines, loaded the same way in both repositories and handed to the same
function (never a SQL `GROUP BY` in one and a JS reduce in the other):

- `src/domain/finance/net-worth.ts` — `computeFinanceNetWorth(asOfDate)`
  splits every account by type into asset/liability
  (`classifyFinanceAccountKind`: `credit_card`/`line_of_credit`/`loan`/
  `mortgage` are liabilities, everything else is an asset), sums balances
  (opening + every transaction through `asOfDate`, **regardless of**
  `excludedFromBudget`/`excludedFromReports`/`onBudget`) in `baseCurrency`
  only, and returns `netWorthMinor = assetsMinor - liabilitiesMinor` plus a
  per-account line list and the set of `excludedCurrencies`.
  `buildFinanceNetWorthHistory` folds daily
  `finance_account_balance_snapshots` rows into a `{ asOfDate, netWorthMinor }`
  series (a liability's snapshot balance is conventionally already negative,
  so the series is a plain per-day sum of raw balances — no sign flip).
- `src/domain/finance/cash-flow.ts` — `computeFinanceCashFlow(monthKey)`
  sums income/expense/net for one month from splits-expanded, transfer- and
  `excludedFromReports`-free lines in `baseCurrency`.
- `src/domain/finance/reports.ts` — `buildFinanceReportLines` is the one
  split-expansion/filter step every report function calls:
  `computeFinanceCategorySpend` (by category or category group, via
  `FinanceReportGroupBy`), `listFinanceCategorySpendDrilldown` (the exact
  lines summing to one category row — the UI's drill-down), `computeFinanceMerchantSpend`,
  `computeFinancePersonSpend`, `computeFinanceTrend` (income/expense by month
  or week), and `computeFinanceMonthOverMonth` (per-category spend across two
  arbitrary ranges).
- `src/lib/finance/recurring-detection.ts` — `detectFinanceRecurringSeries`
  groups the full transaction history by `merchantKey` + `accountId` + sign (the same merchant on two accounts is two series), requires ≥ 3
  occurrences, classifies a cadence (weekly/biweekly/semimonthly/monthly/
  quarterly/annual) from the median day gap when its stddev is within that
  cadence's band half-width, sets `expectedAmountMinor` to the median amount
  and `amountToleranceMinor` to `max(5% of median, 100)`, and computes
  `nextExpectedDate` — calendar-month anchored with end-of-month clamping for
  monthly/quarterly/annual cadences (`addMonthsClamped`; the 31st in a
  30-day/February month lands on that month's last day), plain day arithmetic
  for weekly/biweekly; semimonthly follows two stable days of the month. When the median gap fits both the biweekly and semimonthly bands, two stable anchor days (e.g. the 1st and 15th) classify it semimonthly and `nextExpectedDate` is the next anchor day. Flags `missed` (today past
  `nextExpectedDate` by more than the cadence's tolerance), `amount_changed`
  (newest occurrence outside tolerance), and `ended` (two consecutive
  misses). A series the user confirmed (`confirmedByUser`) is always returned
  by re-detection, even when the fresh group no longer meets the
  3-occurrence/cadence threshold — confirmation pins the series. Both stores feed it only non-transfer, non-`excludedFromReports` transactions, and treat its result as the full set: after the upsert, any unconfirmed series it no longer returns is deleted (import undone, cadence broken). Detection also runs at the end of `undoImportBatch`, inside its transaction.

Repository methods (both implementations, delegating to the pure functions
above): `computeFinanceNetWorth`, `listFinanceNetWorthHistory`,
`computeFinanceCashFlow`, `computeFinanceCategorySpend`,
`listFinanceCategorySpendDrilldown`, `computeFinanceMerchantSpend`,
`computeFinancePersonSpend`, `computeFinanceTrend`,
`computeFinanceMonthOverMonth`, `listFinanceRecurringSeries`,
`saveFinanceRecurringSeries`, `detectFinanceRecurringSeries` (re-runs
detection and upserts every result, preserving confirmed series — called
after every `importFinanceTransactions`, inside its transaction, and on
demand from `/finances`), `snapshotFinanceAccountBalances(asOfDate)` (derives
and upserts one `finance_account_balance_snapshots` row per account, source
`'derived'`, idempotent per day — an upsert on the `(account_id, as_of_date)`
primary key, written in one transaction so a day never keeps a prefix of accounts), and `listFinanceAccountBalanceSnapshots(accountId)`.

### Bootstrap: daily balance snapshots

`useLocalDayReconciliation` (`src/app/use-local-day-reconciliation.ts`) takes
a `financeEnabled` flag alongside the repository. On the same local-day
reconciliation pass that regenerates recurrences and promotes Scheduled
tasks, when `financeEnabled` it also calls
`snapshotFinanceAccountBalances(today)` so the net-worth history has one
point per day the app was open. The call is independently try/caught —
a snapshot failure is logged with a fixed message (the error is never logged, so no
amounts or row data) and never blocks recurrence/promotion or the eight-second startup
timeout. The upsert is idempotent, so every pass (focus, visibility, midnight, and
turning `financeEnabled` on, which is an effect dependency) refreshes today's point,
and it still runs when `reconcileDay` throws.

### FinanceOverviewPage (`/finances`, Phase 6)

**Layout.** A dashboard: a dark terracotta net-worth hero card (total, an
assets/liabilities proportion bar, and the two sub-totals) next to the
cash-flow card (income/expense/net tiles and a "% des revenus dépensés" meter);
the alerts list below, flat and ordered critical → warning → info with
severity-tinted rows (an empty list shows a green "all clear" row); then two
two-column bands — spending trend + top categories (ranked rows with relative
bars), and recurring series + accounts (avatar rows, negative balances in red).
The six trend columns show the localized short month name with the current
month highlighted. Styling for the whole module lives in
`src/styles-finance.css` (imported after `styles.css`), scoped under
`.finance-page` — set on every `/finances/*` page — except
`.finance-alerts-list`, which the Today alerts card shares. The scope also
supplies the generic classes the finance pages use (`tabs`, `stack`,
`list-card`, `actions-row`, `form-grid`, tables, bare buttons) and the
budget's envelope rows (`finance-envelope`).

Net worth (total plus assets/liabilities, with the non-base-currency banner
described above), this month's cash flow (income/expense/net), a 6-month
spending-trend bar chart (one column per month, zero-filled, each printing its
amount; plain CSS bars sized from `computeFinanceTrend`'s `expenseMinor`, no charting
dependency), the current month's top five
spending categories (`computeFinanceCategorySpend`), the account list rendered from the same `computeFinanceNetWorth` lines as the total (so closed accounts and the as-of-today cutoff agree with it; closed accounts are labelled), and upcoming active
recurring series sorted by `nextExpectedDate` and formatted in the account's own currency. Outflows (`expectedAmountMinor < 0`) are **Factures récurrentes à venir**; inflows (`expectedAmountMinor > 0`) are **Revenus récurrents à venir** and are omitted from the bills card. Each list shows at most five series, with Confirmer/Mettre en
pause/Terminer actions that write through `saveFinanceRecurringSeries`. The income card is hidden when there is no upcoming inflow. `load` first calls `detectFinanceRecurringSeries()` so dates and missed/ended series reflect today, and surfaces a load failure instead of a stuck "Chargement...".

### FinanceReportsPage (`/finances/reports`, Phase 6)

A date-range picker (defaults to the current month) feeding every report
below: spending by category with a "Voir le détail" drill-down that lists
the exact transactions summing to that row's total (via
`listFinanceCategorySpendDrilldown`), spending by merchant (top 10), spending
by person, an income-vs-expense table by month, and a month-over-month
per-category comparison against the preceding window of the same length as the selected range. An empty or inverted range is refused before any repository call; loads and drill-downs carry a request id so a stale response is ignored, changing the range closes the open drill-down, and a rejected load shows an error. The drill-down panel takes focus and closes on Escape.

## Forecasting and proactive alerts (Phase 7)

`src/domain/finance/forecast.ts` is pure, takes one `FinanceSnapshot` input
(built by `AppRepository.buildFinanceSnapshot(asOfDate)`), and exports
`computeFinanceForecast(snapshot)` plus `buildFinanceAlerts(forecast, settings)`.
Both repositories load the same rows into the same `FinanceSnapshot` shape and
hand it to the same two functions — never a SQL aggregate in one and a JS
reduce in the other.

**Per-envelope forecast**, for every budgeted category (`envelope =
assignedMinor + carryInMinor > 0`; unbudgeted categories are out of scope
entirely — no ladder, no alert, matching the "Non budgété" band's own
semantics):

- `spentMinor` is the category's actual activity this month **through
  `asOfDate`**, read off `computeFinanceBudgetState` over a budget input
  restricted by `restrictBudgetInputThrough` (never recomputed). A
  future-dated transaction is not spending that has already happened, so it
  affects neither `spentMinor`, the pace, nor `firstActivityMonthKey` until its
  date arrives.
- `currentPaceMinor` / `historicalPaceMinor` exclude transactions matched to
  an **active** recurring series (`merchantKey` + `accountId` + sign) so a
  lump-sum bill is counted once, in `spentMinor`, never smoothed into a pace.
  `historicalPaceMinor` is the **median** (not mean) of the three trailing
  full months' non-recurring daily spend rate — a median resists a single
  legitimate outlier (a car repair) firing an alert on unrelated categories.
- `blendedPaceMinor` follows the elapsed-day ladder (`< 5` → historical,
  `< 12` → 50/50 blend, otherwise current) **unless** there are fewer than 3
  trailing full months of data, in which case `lowConfidence = true` and the
  ladder collapses to pure current pace (rendered as "estimation
  provisoire" — the fallback that would otherwise read an undefined
  historical rate).
- `knownUpcomingMinor` sums **every remaining occurrence this month** of the
  category's active recurring **bills** (`expectedAmountMinor < 0`) — a weekly
  bill counts each week, not just its next date — each added as a lump sum on
  its own day, never smoothed. Only series on on-budget accounts in
  `financeBaseCurrency` count (an off-budget or foreign-currency bill or
  paycheck can neither trigger nor mask an alert).
- `projectedTotalMinor = spentMinor + blendedPaceMinor * remainingDays +
  knownUpcomingMinor`; `runoutDate` is the first remaining day this
  crosses the envelope, found by a day-by-day walk (so a lump-sum bill lands
  exactly on its posting day, not smoothed across the month).
- Status ladder, integer comparisons only (no float threshold): `exhausted`
  (`availableMinor < 0`, or `availableMinor == 0` while spending is still expected this month;
  an envelope spent to the dollar with nothing more expected, such as a mortgage already
  paid, is `on_track`, not an alert) → `will_run_out` (`projectedTotalMinor >=
  envelopeMinor`) → `watch` (`10 * projectedTotalMinor >= 9 * envelopeMinor`,
  i.e. `>= 90%`, strictly below the envelope) → `on_track`.

**Household cash-flow runout** — the more important signal — projects
`onBudgetBalance(today)` (every transaction on on-budget accounts through
today, regardless of `excludedFromBudget`, the same stock-balance rule as the
budget's `onBudgetBalance`) forward 60 days, adding every active recurring
on-budget series's **projected occurrences** in that window as income
(positive) or bills (negative). Occurrences of monthly/quarterly/annual
series are recomputed from the stored `dayOfMonth` anchor for each month
(a 31st bill is the 28th in February and the 31st again in March, never
chained from the clamped date); semimonthly occurrences use both anchor days
(the day of `nextExpectedDate` and of `lastSeenDate`) instead of a fixed
15-day gap; weekly/biweekly add 7/14 days, and subtracting a blended **discretionary pace** (the same
blend, aggregated across all non-recurring, non-transfer, on-budget outflow).
The first day the projected balance drops below
`settings.financeSafetyBufferMinor` is `cashRunoutDate` (`null` if it never
crosses within 60 days).

**Alerts.** `buildFinanceAlerts` ranks: a cash runout inside 14 days
(`critical`, rank 0) → `exhausted` envelopes (`critical`, rank 1) →
`will_run_out` envelopes (`warning`, rank 2) → `watch` envelopes (`info`,
rank 3) → a cash runout further out than 14 days (`warning`, rank 4, still
shown on `/finances` for visibility). Every alert carries a **stable key**
`${kind}:${categoryId-or-"cash"}:${monthKey}` — it does not change as the
same alert's urgency/severity changes day to day, which is what makes the
once-per-day-per-key notification rate limit meaningful.

### Repository surface

`buildFinanceSnapshot(asOfDate)` loads: the current month's
`computeFinanceBudgetState` input/output, on-budget accounts in
`financeBaseCurrency` and every
transaction on them through `asOfDate` (for `onBudgetBalance`), every
on-budget/`excludedFromBudget = 0` transaction through the current month's
`asOfDate` (for pace math — the same filter `budget.ts`'s `activity` uses), the
earliest activity month (for the `lowConfidence` 3-month check), and every
**active** recurring series on those accounts. `computeFinanceForecast(asOfDate)` loads that
snapshot and calls the two pure functions above.

### Alert notification ledger and policy

`finance_alert_notifications` (migration 39) is a tiny additive table —
`(alert_key, notified_on_date)` primary key, `notified_at` — read via
`listNotifiedFinanceAlertKeys(onDate)` and written via
`recordFinanceAlertNotifications(onDate, alertKeys)`. It exists purely to
rate-limit notifications; it is never read by the alerts list on `/finances`
or by `FinanceAlertsCard`, which always show the full current alert set.

`src/lib/finance/alert-notification-policy.ts`'s `evaluateFinanceAlertNotifications`
is pure and patterned after `src/lib/ai/pulse/notification-policy.ts`:
notifies `will_run_out`/`exhausted` envelopes and a cash runout inside 14
days only, **never** `watch`, respects `settings.financeNotifyRunout`, and
skips any alert key already present in the day's ledger.

### Wiring: startup and the local-day boundary

`useLocalDayReconciliation` (`src/app/use-local-day-reconciliation.ts`) now
also takes `financeNotifyRunout`. On the same reconciliation pass that
regenerates recurrences, promotes Scheduled tasks, and snapshots account
balances — which already runs once on mount (the app's "at startup after
bootstrap" trigger) and again at the next local midnight, on window focus,
and on becoming visible — when `financeEnabled && financeNotifyRunout` it
also calls `computeFinanceForecast(today)`, evaluates the notification
policy against today's ledger, sends at most one OS notification per
due alert (every pass re-forecasts and the per-day ledger alone suppresses
keys already delivered; overlapping passes are serialized so none can read the
ledger before another records into it) via `notifyPomodoroCompletion` (the existing
`tauri-plugin-notification` wrapper also used by the Pomodoro and coach-pulse
surfaces — no new plugin, no new capability), and records the keys actually
notified (each key is recorded right after its delivery). No network call is
involved; every failure is caught and logged with a fixed message or counts
only (alert count, notified count — never amounts or the raw error), and this never
blocks the eight-second startup fallback.

### Surfacing

- **`FinanceAlertsCard`** (`src/components/FinanceAlertsCard.tsx`) on Today,
  rendered only when `financeEnabled && financeAlertsOnToday`: the top 3
  alerts by rank plus a link to `/finances`. An empty alert set renders a
  quiet "no alerts" message rather than nothing, so the card's presence
  itself is not a silent all-clear signal that could be confused with "not
  loaded yet". A failed load shows an error banner with a "Réessayer" button
  instead of an empty card.
- **`FinanceOverviewPage`** (`/finances`) gained an "Alertes finances"
  section above the net-worth card, grouped by severity (critical/warning/info),
  showing every alert — not just the top 3.
- **`FinanceBudgetPage`** (`/finances/budget`) shows each envelope's
  `runoutDate` (or status label when there is none) next to its existing
  spent-percentage pace indicator, with a "(estimation provisoire)" suffix
  when `lowConfidence`.
- **Coach context — deferred, not shipped.** The spec allows
  `financeCoachContextEnabled` (default off) to join a compact
  status-and-category-names-only snapshot into the daily pulse payload "only
  if low effort." Given the size of this phase, that integration was
  deliberately skipped: the setting field exists (carried over from an
  earlier phase) and defaults off, but no code reads it yet, and the coach
  pulse payload is unchanged. Phase 8 (AI categorization) shipped
  separately, as the `finance_categorization` surface below — it does not
  touch the coach-pulse payload. Revisit this specific deferral if the
  coach-pulse context is later prioritized.

### Tests

`src/domain/finance/forecast.test.ts` hand-derives every expected number
(mid-month pace, the `elapsedDays < 5` history branch, a rent lump sum
landing on its exact day, median resisting a one-off outlier, an unbudgeted
category producing no alert, the `lowConfidence` + `elapsedDays < 5` + no
history fallback, an already-paid bill counted once, the 89%/91%/100%
status-ladder boundaries, and the household cash-runout date across upcoming
bills/income and a Jan-31-to-Feb-28 month boundary).
`src/lib/finance/alert-notification-policy.test.ts` covers the once-per-day
rate limit, `watch` never notifying, the 14-day cash-runout cutoff, and the
`financeNotifyRunout` flag. `src/lib/storage/repository.contract.ts`'s new
"forecasting and alerts (Phase 7)" block and
`src/lib/storage/migrations/finance-alert-notifications.test.ts` cover
repository parity and the migration. `TodayPage.test.tsx` and
`FinanceAlertsCard.test.tsx` cover the Today card's gating and content.

## AI categorization (Phase 8)

A sixth classification stage, run out-of-band from `classifyTransaction` (see
"Classification pipeline" above): `src/lib/ai/finance-categorization-service.ts`
sends **merchants**, not transactions, to the [chosen provider](ai-settings-and-privacy.md#who-answers) and
applies the answer back to every matching row. See
[docs/ai-settings-and-privacy.md](ai-settings-and-privacy.md#finance-categorization-finance_categorization)
for exactly what is and is not sent and the gating flags.

### Gating

All three must be true, checked both by the service and by the
`/finances/review` button's `disabled` state:

- `settings.aiEnabled`
- a [provider that is ready](ai-settings-and-privacy.md#who-answers) (a key for OpenRouter, the desktop
  app for a subscription)
- `settings.financeAiCategorizationEnabled`

`settings.aiPayloadScope === "metrics"` additionally disables the stage
entirely (a merchant string is structure, not a metric — see
`buildFinanceCategorizationSnapshots`). With any of these off, every other
classification stage still works: the feature degrades, it does not break.

### Unknown merchants

`AppRepository.listFinanceUnknownMerchants(limit)` (the service asks for 400;
the repository default is 40) is a plain read (no
write transaction) returning merchant-level groups — `merchantKey`, a
representative `sign` (mode), `occurrenceCount`, a representative
`amountMinorSample` (median absolute amount), a representative `accountType`
(mode), and the matching `transactionIds` — for every currently
`category_source != "user"`, non-transfer, `Uncategorized` transaction that
has **no pending suggestion yet** (i.e. stages 2-5 all produced nothing at
all, not even a below-threshold suggestion). Exclusion is per transaction, not
per merchant: a merchant with one suggested and one bare row is still listed,
but its `transactionIds` contain only the bare row. Those ids travel with the
request (`transactionIds` on each snapshot chunk and on
`applyFinanceCategorizationResults`) so apply never touches siblings that were
not part of the request.

### Snapshot and privacy caps

`src/lib/ai/context/finance-categorization-snapshot.ts`'s
`buildFinanceCategorizationSnapshots` sanitizes each unknown-merchant group
into a request item. The "merchant string" sent is the group's `merchantKey`
— i.e. `normalizeDescription(descriptionRaw)`, the same normalized
(uppercased, accent-stripped) descriptor already used for matching — run
through `sanitizeMerchantDescriptor` (strips email addresses, card/account-
looking fragments `\b[\dX*]{6,}\b`, digit runs of 4+ characters, and
phone-number-shaped digit groups) and clamped to 60 characters. **This
removes structured identifiers only, not every piece of personal
information**: a counterparty name, a partial address, or any other plain
word present in the original description is sent as-is (e.g. an e-transfer
line like "INTERAC E-TRANSFER JEAN DUPONT" keeps the name). It also buckets
the representative amount into `<10`/`10-50`/`50-200`/`200-1000`/`>1000`
(base currency, integer-minor-unit comparisons only, never a float
division). A group's `amountMinorSample` is a median over its most common
currency only (`FinanceUnknownMerchantGroup.currency`); when that currency is
not the base currency there is no FX conversion, so the bucket is `unknown`. Merchants whose descriptor has no letter left after sanitizing (e.g. a bare account number) are never sent — they stay `Uncategorized` for manual handling. It then chunks the sanitized list into one or more requests of
**at most 40 merchants and 16 KiB of serialized JSON each** — an over-cap
batch is split into more requests, never truncated — each paired with a
`merchantKeyMap` (sanitized request key -> original `merchant_key`
value(s), needed because sanitization can rarely make two distinct
merchants collide on the same text) so results can be applied back to the
right rows. Collision suffixes (`#2`, `#3`, …) are allocated against every key
already in use, so a suffixed key can never equal another merchant's real key.
If the category list alone exceeds 16 KiB, no request is built at all (fail
closed), and a single merchant that cannot fit in an empty chunk is skipped.

### Service, cache, and the schema

`FinanceCategorizationService.classifyPending(repository, settings)`
(`FINANCE_CATEGORIZATION_PROMPT_VERSION = "finance_categorization.v1"`)
lists unknown merchants, builds the snapshot chunks, and for each chunk:
caches by `buildAiInputHash({ promptVersion, scope, snapshot })` exactly like
`GoalPacingService` (a cached answer that only collides with recently dismissed
suggestions creates nothing and is treated as a cache miss, so the provider is
called again); when AI is unconfigured, persists a `status: "skipped"`
`AiMessage` and applies nothing; otherwise calls the provider, does **one**
repair round-trip on invalid JSON (`finance-categorization-validator.ts`
rejects an out-of-list category id, a merchant key outside the request, a
confidence outside `[0, 1]`, an extra field on a merchant object, a
duplicated merchant key, or a response that does not contain exactly one entry
per requested merchant, so an empty or contradictory answer goes to repair and
then fallback instead of being cached as `ok`; extra top-level keys are
ignored). Validator errors and the service's `warning` are constant,
value-free strings (never a merchant descriptor or provider error text),
because callers log them, persists `status: "ok"` or
`"fallback"`, and — on a valid response — applies the result. Every run
(including `"skipped"`) is persisted via `saveCoachPulseEpisode` exactly like
`GoalPacingService`'s `ok`/`fallback` rows, so it is picked up by the
existing AI cost/usage dashboard (`computeAiUsageForMonth`) with no surface
-specific code there. `finance-categorization-loader.ts` can hydrate the most
recent run (any scope), rejecting a stale prompt version like every other
surface's loader; no screen calls it yet.

### Applying results

`AppRepository.applyFinanceCategorizationResults` is the one short exclusive
block (one `BEGIN IMMEDIATE`) that writes the outcome. For each result, for
each of its original merchant key(s) (via `merchantKeyMap`):

- If `(merchantKey, categoryId)` was dismissed in the last 90 days
  (`src/lib/finance/dismissed-suggestions.ts`, the same window memory/seed
  suggestions honor), nothing is written for **any** transaction under that
  merchant key — `suppressedDismissed` counts the merchant key once, not
  the number of transactions it would otherwise have touched.
- Otherwise, for every currently-eligible transaction under that merchant
  key (`category_source != "user"`, not a transfer, still `Uncategorized`)
  that is in the request's `transactionIds` **and** has no pending suggestion
  (one may have appeared during the AI round trip — existing pending
  suggestions are never overwritten),
  a `finance_category_suggestions` row is always written (`origin: "ai"`,
  with `rationale`, `model`, `promptVersion`).
- When `settings.financeAiAutoApplyEnabled` **and**
  `result.confidence >= settings.financeAiAutoApplyMinConfidence` both hold
  (and, by construction, the row was never user-set or already decided by a
  stronger stage), the transaction's category is set directly
  (`category_source = "ai"`) and that same suggestion row is written as
  already `"accepted"` instead of being left in the review queue — there is
  nothing left for the user to decide. Otherwise the suggestion is left
  `"pending"` for `/finances/review`.
- An auto-applied answer is also **remembered**: when no `finance_merchant_memory`
  entry exists yet for `(merchantKey, "" (all accounts), sign)`, one is written
  (`buildAiMemoryEntry`, `source = 'auto_confirm'`, `hitCount` at the auto-apply
  floor, `confidence` = the AI's). The next import then resolves that merchant
  from memory (`category_source = 'memory'`) without calling the model again,
  provided the AI's confidence cleared the memory auto-apply threshold (0.85);
  below it, the entry only resurfaces as a suggestion. An existing memory entry
  is never replaced. A suggestion the user accepts from the review queue is
  learned through `setFinanceTransactionCategory` as before.

A `category_source = "user"` row is never a candidate in the first place (it
never appears in `listFinanceUnknownMerchants`, and
`applyFinanceCategorizationResults`'s eligibility check re-verifies this),
matching the absolute invariant every other automatic stage honors.

### Run triggers

Only two, both explicit — **never** a timer, **never** at startup:

1. After `FinanceImportPage`'s import call resolves (outside the import's own
   transaction), when `financeAiCategorizationEnabled` is on. A failure here
   is logged (counts only) and never surfaces as an import error — the
   import itself already succeeded.
2. The "Classer les en attente (IA)" button on `/finances/review`, with an
   explicit cost-hint tooltip.

### Settings UI

`SettingsPage`'s "Finances" section gained `financeAiCategorizationEnabled`,
`financeAiAutoApplyEnabled`, and `financeAiAutoApplyMinConfidence` (accepts a
comma or dot decimal; a value outside `[0, 1]` or unparsable aborts the save
with `finance.aiAutoApplyMinConfidenceInvalid`, like the safety buffer) — all three rendered `disabled` (not hidden) while
`settings.aiEnabled` is false, with a helper line stating the dependency.

## Related documentation

- [Storage and backups](storage-and-backups.md#finance-tables)
- [Conventions](conventions.md) (minor-units rule)
- [AI settings and privacy](ai-settings-and-privacy.md#finance-categorization-finance_categorization)
- [Statement extraction privacy](ai-settings-and-privacy.md#finance-statement-extraction)
- [Invoice split privacy](ai-settings-and-privacy.md#finance-invoice-split)
- [specs/done/finance.md](../specs/done/finance.md) — the full phased spec, now shipped

## Suggestion lifecycle (Phase 4 review fixes)

A pending suggestion is retired (deleted) when a newer category decision supersedes
it: a manual `setFinanceTransactionCategory` (including `all_matching` backfilled
rows) or a rule/transfer outcome during reclassification. A reclassification that
proposes a different category updates the pending row instead of keeping the stale
one, and one that proposes nothing drops non-AI pending rows.
`decideFinanceCategorySuggestion` only acts on `pending` suggestions; repeating it on
a decided one is a no-op, so merchant memory is never reinforced twice. The review
page also disables its actions while one is running. When several enabled rules
match, `addLabels` is the deduplicated union across all of them. The transactions
page keeps the last bulk-undo banner through unrelated single-row edits.

A recurring bill or income on the overview whose next expected date is before today is marked
"En retard".

The Today alerts card folds into one line ("3 alertes à surveiller") unless cash is forecast to
run out, when it opens by itself.

A transaction row shows its category selector; scope, exclusions and splitting open from
"Portée, exclusion et division".
On the Accounts, Categories and Rules screens the existing list comes before the add forms
(the account form stays above the account list, where editing opens it).
