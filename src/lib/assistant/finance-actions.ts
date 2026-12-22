/**
 * The budget writes, for the journal. Each goes through the writer the finance screens use; undo
 * puts back the fields it changed, the merchant memory and both envelopes included. No amount or
 * merchant is ever logged from here.
 */
import {
  financeRequestAction,
  financeRequestEntity,
} from "../../domain/assistant/finance-requests";
import { MAX_MERCHANT_TRANSACTIONS_APPLIED } from "../../domain/assistant/limits";
import type {
  AssistantAction,
  AssistantActionType,
  AssistantChange,
  AssistantEntity,
  AssistantEntityTable,
  AssistantFinanceRequest,
} from "../../domain/assistant/types";
import type {
  FinanceBudgetEntry,
  FinanceBudgetMonth,
  FinanceCategory,
  FinanceCategorySuggestion,
  FinanceMerchantMemoryEntry,
  FinanceRecurringCadence,
  FinanceRecurringSeries,
  FinanceRule,
  FinanceTransaction,
  FinanceTransactionFilters,
  FinanceTransactionSplit,
  SetFinanceTransactionCategoryInput,
  SetFinanceTransferPair,
} from "../../domain/finance";
import type {
  CoverOverspendingResult,
  FinanceBudgetPreview,
  FinanceBudgetState,
} from "../../domain/finance/budget";
import type { AppSettings } from "../../domain/types";
import { addDays, addMonths, getTodayDate, toMonthKey } from "../date";
import { isSuggestionDismissed } from "../finance/dismissed-suggestions";
import { normalizeDescription } from "../finance/import-profile";
import { addMonthsClamped } from "../finance/recurring-detection";
import { nowIso } from "../gtd/shared";
import type { AssistantStore } from "../storage/assistant-store";

type Awaitable<T> = T | Promise<T>;

/** The finance writers, as both finance stores have them. */
export interface AssistantFinanceStore {
  getTransaction(id: string): Awaitable<FinanceTransaction | null>;
  listTransactions(filters?: FinanceTransactionFilters): Awaitable<FinanceTransaction[]>;
  saveTransaction(txn: FinanceTransaction): Awaitable<FinanceTransaction>;
  setTransactionCategory(input: SetFinanceTransactionCategoryInput): Awaitable<unknown>;
  retirePendingSuggestions(transactionId: string): Awaitable<void>;
  listCategorySuggestions(
    status?: FinanceCategorySuggestion["status"],
  ): Awaitable<FinanceCategorySuggestion[]>;
  listCategories(includeArchived?: boolean): Awaitable<FinanceCategory[]>;
  getMerchantMemory(
    merchantKey: string,
    accountId: string,
    sign: -1 | 0 | 1,
  ): Awaitable<FinanceMerchantMemoryEntry | null>;
  upsertMerchantMemory(entry: FinanceMerchantMemoryEntry): Awaitable<unknown>;
  forgetMerchantMemory(merchantKey: string, accountId: string, sign: -1 | 0 | 1): Awaitable<void>;
  getBudgetMonth(monthKey: string): Awaitable<FinanceBudgetMonth>;
  listBudgetEntries(): Awaitable<FinanceBudgetEntry[]>;
  setBudgetAssignment(
    monthKey: string,
    categoryId: string,
    assignedMinor: number,
  ): Awaitable<unknown>;
  computeBudgetState(
    monthKey: string,
    baseCurrency: string,
    preview?: FinanceBudgetPreview,
  ): Awaitable<FinanceBudgetState>;
  computeCoverOverspending(
    monthKey: string,
    baseCurrency: string,
    fromCategoryId: string,
    toCategoryId: string,
  ): Awaitable<CoverOverspendingResult>;
  applyCoverOverspending(
    monthKey: string,
    baseCurrency: string,
    fromCategoryId: string,
    toCategoryId: string,
  ): Awaitable<CoverOverspendingResult>;
  listRules(): Awaitable<FinanceRule[]>;
  saveRule(rule: FinanceRule): Awaitable<FinanceRule>;
  deleteRule(id: string): Awaitable<void>;
  listTransactionSplits(transactionId: string): Awaitable<FinanceTransactionSplit[]>;
  saveTransactionSplits(
    transactionId: string,
    splits: FinanceTransactionSplit[],
  ): Awaitable<unknown>;
  setTransfer(pair: SetFinanceTransferPair | null): Awaitable<void>;
  listRecurringSeries(): Awaitable<FinanceRecurringSeries[]>;
  saveRecurringSeries(series: FinanceRecurringSeries): Awaitable<FinanceRecurringSeries>;
  deleteRecurringSeries(id: string): Awaitable<void>;
}

export interface FinanceHost {
  finance: AssistantFinanceStore;
  store: AssistantStore;
  settings(): Promise<AppSettings>;
}

type Fields = Record<string, unknown>;

/** A pair refused this long ago may be proposed again. */
const REFUSAL_DAYS = 90;

const CATEGORY_FIELDS = [
  "categoryId",
  "categorySource",
  "categoryConfidence",
  "categorizedAt",
] as const;
const SPLIT_PARENT_FIELDS = [...CATEGORY_FIELDS, "hasSplits"] as const;
const TRANSFER_FIELDS = [
  "isTransfer",
  "transferGroupId",
  "categoryId",
  "categorySource",
  "excludedFromBudget",
] as const;

const pick = <T extends object>(row: T, keys: readonly (keyof T & string)[]): Fields =>
  Object.fromEntries(keys.map((key) => [key, row[key] ?? null]));

const signOf = (amountMinor: number): -1 | 0 | 1 =>
  amountMinor > 0 ? 1 : amountMinor < 0 ? -1 : 0;

/** A transaction a client may act on: one in a hidden account does not exist for it. */
const visibleTransaction = async (
  host: FinanceHost,
  id: string,
): Promise<FinanceTransaction | null> => {
  const txn = await host.finance.getTransaction(id);
  const { assistantHiddenFinanceAccountIds } = await host.settings();
  return txn && !assistantHiddenFinanceAccountIds.includes(txn.accountId) ? txn : null;
};

export const financeActions = async (
  host: FinanceHost,
  request: AssistantFinanceRequest,
): Promise<AssistantActionType[]> => {
  const current =
    request.type === "categorize_transaction"
      ? await visibleTransaction(host, request.transactionId)
      : null;
  return [financeRequestAction(request, current)];
};

/** Transactions of one merchant given the same category count as one change. */
export const merchantGroup = async (
  host: FinanceHost,
  request: AssistantFinanceRequest,
): Promise<string | null> => {
  if (request.type !== "categorize_transaction") return null;
  const txn = await visibleTransaction(host, request.transactionId);
  return txn ? `${txn.merchantKey}\u0000${request.categoryId}` : null;
};

/** The merchant and category a request would tie together, when it ties any. */
const merchantPair = async (
  host: FinanceHost,
  request: AssistantFinanceRequest,
): Promise<{ merchantKey: string; categoryId: string } | null> => {
  if (request.type === "add_finance_rule") {
    return {
      merchantKey: normalizeDescription(request.merchant),
      categoryId: request.categoryId,
    };
  }
  if (request.type !== "categorize_transaction") return null;
  const txn = await visibleTransaction(host, request.transactionId);
  return txn ? { merchantKey: txn.merchantKey, categoryId: request.categoryId } : null;
};

/** Refused in the last 90 days, on the finance review screen or here. */
export const refusedRecently = async (
  host: FinanceHost,
  request: AssistantFinanceRequest,
): Promise<boolean> => {
  const pair = await merchantPair(host, request);
  if (!pair) return false;
  const today = getTodayDate();
  const dismissed: Array<{ merchantKey: string; categoryId: string; dismissedAt: string }> = [];
  for (const row of await host.finance.listCategorySuggestions("dismissed")) {
    // What was refused in a hidden account tells a client nothing.
    if (!(await visibleTransaction(host, row.transactionId))) continue;
    dismissed.push({
      merchantKey: row.merchantKey,
      categoryId: row.suggestedCategoryId,
      dismissedAt: row.decidedAt ?? row.createdAt,
    });
  }
  const actions = await host.store.listActions({
    status: ["dismissed"],
    createdAfter: `${addDays(today, -REFUSAL_DAYS - 7)}T00:00:00.000Z`,
  });
  for (const action of actions) {
    const refused = action.request;
    // "Not now" and "already done" are not a no to the merchant and the category.
    if (action.decisionReason === "not_now" || action.decisionReason === "already_done") continue;
    if (refused.type !== "categorize_transaction" && refused.type !== "add_finance_rule") {
      continue;
    }
    const other = await merchantPair(host, refused);
    if (other) {
      dismissed.push({ ...other, dismissedAt: action.decidedAt ?? action.createdAt });
    }
  }
  return isSuggestionDismissed(dismissed, pair.merchantKey, pair.categoryId, today);
};

const assignedIn = async (
  host: FinanceHost,
  monthKey: string,
  categoryId: string,
): Promise<number> =>
  (await host.finance.listBudgetEntries()).find(
    (entry) => entry.monthKey === monthKey && entry.categoryId === categoryId,
  )?.assignedMinor ?? 0;

/**
 * Whether the write would leave less than nothing to assign, and less than before, in a month it
 * reaches: its own, the next one (where an overspending is taken back) and the current one.
 */
const leavesLessThanNothing = async (
  host: FinanceHost,
  monthKey: string,
  preview: FinanceBudgetPreview,
): Promise<boolean> => {
  const { financeBaseCurrency } = await host.settings();
  const current = toMonthKey(getTodayDate());
  const months = new Set([monthKey, current]);
  const next = addMonths(monthKey, 1);
  if (next <= current) months.add(next);
  for (const month of months) {
    const before = await host.finance.computeBudgetState(month, financeBaseCurrency);
    const after = await host.finance.computeBudgetState(month, financeBaseCurrency, preview);
    if (after.readyToAssignMinor < Math.min(0, before.readyToAssignMinor)) return true;
  }
  return false;
};

/** More than the applied limit of one merchant, or less than nothing left to assign. */
export const financeLimitReached = async (
  host: FinanceHost,
  request: AssistantFinanceRequest,
  earlier: readonly AssistantAction[],
): Promise<boolean> => {
  if (request.type === "categorize_transaction") {
    const txn = await visibleTransaction(host, request.transactionId);
    if (!txn) return false;
    const group = await merchantGroup(host, request);
    let count = 0;
    for (const action of earlier) {
      if (action.request.type !== "categorize_transaction") continue;
      if ((await merchantGroup(host, action.request)) === group) count += 1;
    }
    if (count >= MAX_MERCHANT_TRANSACTIONS_APPLIED) return true;
    return leavesLessThanNothing(host, toMonthKey(txn.postedDate), {
      transaction: { id: txn.id, categoryId: request.categoryId },
    });
  }
  if (request.type !== "assign_budget") return false;
  return leavesLessThanNothing(host, request.monthKey, {
    assignment: {
      monthKey: request.monthKey,
      categoryId: request.categoryId,
      assignedMinor: request.assignedMinor,
    },
  });
};

/** A cover waits with the amount it showed: what moves is computed again when you accept. */
export const quoteFinanceRequest = async (
  host: FinanceHost,
  request: AssistantFinanceRequest,
): Promise<AssistantFinanceRequest> => {
  if (request.type !== "cover_overspending") return request;
  const { financeBaseCurrency } = await host.settings();
  const cover = await host.finance.computeCoverOverspending(
    request.monthKey,
    financeBaseCurrency,
    request.fromCategoryId,
    request.toCategoryId,
  );
  return { ...request, quotedMinor: cover.amountMinor };
};

/** Whether a category can be put back by an undo. */
export const isArchivedCategory = async (host: FinanceHost, id: unknown): Promise<boolean> =>
  typeof id === "string" &&
  (await host.finance.listCategories(true)).some((item) => item.id === id && item.archived);

const categoryError = async (
  host: FinanceHost,
  categoryId: string,
  kinds: readonly FinanceCategory["kind"][],
): Promise<string | null> => {
  const category = (await host.finance.listCategories(true)).find((item) => item.id === categoryId);
  if (!category || category.archived) return "category not found";
  return kinds.includes(category.kind) ? null : "this category cannot be used here";
};

const envelopeError = async (
  host: FinanceHost,
  monthKey: string,
  categoryIds: readonly string[],
): Promise<string | null> => {
  if ((await host.finance.getBudgetMonth(monthKey)).closedAt) return "this month is closed";
  for (const id of categoryIds) {
    const wrong = await categoryError(host, id, ["expense"]);
    if (wrong) return wrong;
  }
  return null;
};

/** Spending categories: transfers are linked, never picked as a category. */
const SPENDING_KINDS: readonly FinanceCategory["kind"][] = ["expense", "income"];

/** Checks a request against the data: what it names exists and may still be written. */
export const financeDataError = async (
  host: FinanceHost,
  request: AssistantFinanceRequest,
): Promise<string | null> => {
  const settings = await host.settings();
  if (!settings.financeEnabled) return "finance is turned off";

  switch (request.type) {
    case "categorize_transaction": {
      const txn = await visibleTransaction(host, request.transactionId);
      if (!txn) return "transaction not found";
      if (txn.isTransfer) return "a transfer has no category";
      if (txn.hasSplits) return "this transaction is split";
      if (txn.categoryId === request.categoryId) return "already in this category";
      return categoryError(host, request.categoryId, SPENDING_KINDS);
    }
    case "assign_budget": {
      const wrong = await envelopeError(host, request.monthKey, [request.categoryId]);
      if (wrong) return wrong;
      return (await assignedIn(host, request.monthKey, request.categoryId)) ===
        request.assignedMinor
        ? "this amount is already assigned"
        : null;
    }
    case "cover_overspending": {
      const { monthKey, fromCategoryId, toCategoryId } = request;
      const wrong = await envelopeError(host, monthKey, [fromCategoryId, toCategoryId]);
      if (wrong) return wrong;
      const cover = await host.finance.computeCoverOverspending(
        monthKey,
        settings.financeBaseCurrency,
        fromCategoryId,
        toCategoryId,
      );
      return cover.amountMinor > 0 ? null : "nothing to cover from this envelope";
    }
    case "add_finance_rule": {
      const wrong = await categoryError(host, request.categoryId, SPENDING_KINDS);
      if (wrong) return wrong;
      const needle = normalizeDescription(request.merchant);
      if (needle.length < 3) return "invalid merchant";
      const hidden = new Set(settings.assistantHiddenFinanceAccountIds);
      const rows = await host.finance.listTransactions();
      if (!rows.some((row) => !hidden.has(row.accountId) && row.merchantKey.includes(needle))) {
        return "no transaction has this merchant";
      }
      const rules = await host.finance.listRules();
      return rules.some(
        (rule) =>
          rule.enabled &&
          rule.actions.categoryId === request.categoryId &&
          normalizeDescription(rule.matcher.descriptionContains ?? "") === needle,
      )
        ? "a rule already does this"
        : null;
    }
    case "split_transaction": {
      const txn = await visibleTransaction(host, request.transactionId);
      if (!txn) return "transaction not found";
      if (txn.isTransfer) return "a transfer cannot be split";
      if (txn.hasSplits) return "this transaction is already split";
      const total = request.splits.reduce((sum, split) => sum + split.amountMinor, 0);
      if (total !== txn.amountMinor) return "the parts must add up to the transaction amount";
      for (const split of request.splits) {
        const wrong = await categoryError(host, split.categoryId, SPENDING_KINDS);
        if (wrong) return wrong;
      }
      return null;
    }
    case "link_transfer": {
      const first = await visibleTransaction(host, request.transactionId);
      const second = await visibleTransaction(host, request.otherTransactionId);
      if (!first || !second) return "transaction not found";
      if (first.isTransfer || second.isTransfer) return "already a transfer";
      if (first.hasSplits || second.hasSplits) return "this transaction is split";
      if (first.accountId === second.accountId) return "a transfer joins two accounts";
      return first.currency === second.currency &&
        first.amountMinor !== 0 &&
        first.amountMinor + second.amountMinor === 0
        ? null
        : "the amounts of a transfer cancel each other out";
    }
    case "add_recurring_bill": {
      const txn = await visibleTransaction(host, request.transactionId);
      if (!txn) return "transaction not found";
      if (txn.isTransfer) return "a transfer is not a bill";
      if (txn.amountMinor === 0) return "a bill has an amount";
      const series = await host.finance.listRecurringSeries();
      return series.some(
        (item) =>
          item.merchantKey === txn.merchantKey &&
          item.accountId === txn.accountId &&
          signOf(item.expectedAmountMinor) === signOf(txn.amountMinor),
      )
        ? "this is already a recurring bill"
        : null;
    }
  }
};

const CADENCE_STEP: Record<FinanceRecurringCadence, (date: string, times: number) => string> = {
  weekly: (date, times) => addDays(date, 7 * times),
  biweekly: (date, times) => addDays(date, 14 * times),
  semimonthly: (date, times) => addDays(date, 15 * times),
  monthly: (date, times) => addMonthsClamped(date, times),
  quarterly: (date, times) => addMonthsClamped(date, 3 * times),
  annual: (date, times) => addMonthsClamped(date, 12 * times),
};

/** The first date of the rhythm that is not behind us, counted from the transaction. */
const nextDate = (from: string, cadence: FinanceRecurringCadence, today: string): string => {
  let times = 1;
  while (CADENCE_STEP[cadence](from, times) < today) times += 1;
  return CADENCE_STEP[cadence](from, times);
};

const memoryId = (txn: FinanceTransaction): string =>
  JSON.stringify([txn.merchantKey, txn.accountId, signOf(txn.amountMinor)]);

const memoryKeyOf = (id: string): [string, string, -1 | 0 | 1] =>
  JSON.parse(id) as [string, string, -1 | 0 | 1];

const transactionOf = async (host: FinanceHost, id: string): Promise<FinanceTransaction> => {
  const txn = await host.finance.getTransaction(id);
  if (!txn) throw new Error("finance transaction not found");
  return txn;
};

/** What a write left in the given fields, recorded with what they held. */
const transactionChange = async (
  host: FinanceHost,
  before: FinanceTransaction,
  keys: readonly (keyof FinanceTransaction)[],
): Promise<AssistantChange> => ({
  table: "finance_transactions",
  id: before.id,
  before: pick(before, keys),
  after: pick(await transactionOf(host, before.id), keys),
});

const envelopeChange = (
  monthKey: string,
  categoryId: string,
  before: number,
  after: number,
): AssistantChange => ({
  table: "finance_budget_entries",
  id: `${monthKey}:${categoryId}`,
  before: { assignedMinor: before },
  after: { assignedMinor: after },
});

export interface ExecutedFinance {
  entity: AssistantEntity;
  changes: AssistantChange[];
  eventIds: string[];
}

const done = (
  table: AssistantEntityTable,
  id: string,
  changes: AssistantChange[],
): ExecutedFinance => ({
  entity: { table, id, updatedAt: nowIso(), value: null },
  changes,
  eventIds: [],
});

/**
 * `accepted`: you said yes, so a category is yours and teaches the merchant memory. Applied on
 * its own it is stored as `ai`, which never locks the row nor teaches anything.
 */
export const executeFinance = async (
  host: FinanceHost,
  request: AssistantFinanceRequest,
  accepted: boolean,
): Promise<ExecutedFinance> => {
  const { table, id } = financeRequestEntity(request);
  const { financeBaseCurrency } = await host.settings();

  switch (request.type) {
    case "categorize_transaction": {
      const before = await transactionOf(host, request.transactionId);
      if (!accepted) {
        const now = nowIso();
        await host.finance.saveTransaction({
          ...before,
          categoryId: request.categoryId,
          categorySource: "ai",
          categoryConfidence: null,
          categorizedAt: now,
        });
        await host.finance.retirePendingSuggestions(before.id);
        return done(table, id, [await transactionChange(host, before, CATEGORY_FIELDS)]);
      }
      const sign = signOf(before.amountMinor);
      const memoryBefore = await host.finance.getMerchantMemory(
        before.merchantKey,
        before.accountId,
        sign,
      );
      await host.finance.setTransactionCategory({
        transactionId: before.id,
        categoryId: request.categoryId,
        scope: "this",
      });
      const memory = await host.finance.getMerchantMemory(
        before.merchantKey,
        before.accountId,
        sign,
      );
      return done(table, id, [
        await transactionChange(host, before, CATEGORY_FIELDS),
        {
          table: "finance_merchant_memory",
          id: memoryId(before),
          before: memoryBefore ? { ...memoryBefore } : null,
          after: memory
            ? pick(memory, ["categoryId", "hitCount", "correctionCount", "updatedAt"])
            : {},
        },
      ]);
    }
    case "assign_budget": {
      const before = await assignedIn(host, request.monthKey, request.categoryId);
      await host.finance.setBudgetAssignment(
        request.monthKey,
        request.categoryId,
        request.assignedMinor,
      );
      return done(table, id, [
        envelopeChange(request.monthKey, request.categoryId, before, request.assignedMinor),
      ]);
    }
    case "cover_overspending": {
      const { monthKey, fromCategoryId, toCategoryId } = request;
      const from = await assignedIn(host, monthKey, fromCategoryId);
      const to = await assignedIn(host, monthKey, toCategoryId);
      const cover = await host.finance.applyCoverOverspending(
        monthKey,
        financeBaseCurrency,
        fromCategoryId,
        toCategoryId,
      );
      return done(table, id, [
        envelopeChange(monthKey, fromCategoryId, from, cover.fromNewAssignedMinor),
        envelopeChange(monthKey, toCategoryId, to, cover.toNewAssignedMinor),
      ]);
    }
    case "add_finance_rule": {
      const rules = await host.finance.listRules();
      const merchant = request.merchant.trim();
      const rule = await host.finance.saveRule({
        id: "",
        name: merchant,
        // Last in line: it never takes over from a rule of yours.
        priority: rules.reduce((highest, item) => Math.max(highest, item.priority), 0) + 10,
        enabled: true,
        matcher: { descriptionContains: merchant },
        actions: { categoryId: request.categoryId },
        createdAt: "",
        updatedAt: "",
        lastAppliedAt: null,
        appliedCount: 0,
      });
      return done(table, rule.id, [
        {
          table,
          id: rule.id,
          before: null,
          after: pick(rule, ["matcher", "actions", "enabled"]),
        },
      ]);
    }
    case "split_transaction": {
      const before = await transactionOf(host, request.transactionId);
      await host.finance.saveTransactionSplits(
        before.id,
        request.splits.map((split, index) => ({
          id: "",
          transactionId: before.id,
          amountMinor: split.amountMinor,
          categoryId: split.categoryId,
          notes: null,
          sortOrder: index,
          createdAt: "",
        })),
      );
      return done(table, id, [
        await transactionChange(host, before, SPLIT_PARENT_FIELDS),
        {
          table: "finance_transaction_splits",
          id: before.id,
          before: { splits: [] },
          after: { splits: await readSplits(host, before.id) },
        },
      ]);
    }
    case "link_transfer": {
      const first = await transactionOf(host, request.transactionId);
      const second = await transactionOf(host, request.otherTransactionId);
      await host.finance.setTransfer({ transactionIdA: first.id, transactionIdB: second.id });
      await host.finance.retirePendingSuggestions(first.id);
      await host.finance.retirePendingSuggestions(second.id);
      return done(table, id, [
        await transactionChange(host, first, TRANSFER_FIELDS),
        await transactionChange(host, second, TRANSFER_FIELDS),
      ]);
    }
    case "add_recurring_bill": {
      const txn = await transactionOf(host, request.transactionId);
      const sign = signOf(txn.amountMinor);
      const occurrences = (await host.finance.listTransactions()).filter(
        (row) =>
          row.merchantKey === txn.merchantKey &&
          row.accountId === txn.accountId &&
          signOf(row.amountMinor) === sign,
      );
      const series = await host.finance.saveRecurringSeries({
        id: "",
        merchantKey: txn.merchantKey,
        accountId: txn.accountId,
        categoryId: txn.categoryId,
        cadence: request.cadence,
        expectedAmountMinor: txn.amountMinor,
        amountToleranceMinor: Math.round(Math.abs(txn.amountMinor) / 10),
        dayOfMonth: Number(txn.postedDate.slice(8, 10)),
        lastSeenDate: txn.postedDate,
        nextExpectedDate: nextDate(txn.postedDate, request.cadence, getTodayDate()),
        occurrenceCount: occurrences.length,
        status: "active",
        confirmedByUser: true,
        createdAt: "",
        updatedAt: "",
      });
      return done(table, series.id, [
        {
          table,
          id: series.id,
          before: null,
          after: pick(series, ["cadence", "expectedAmountMinor", "status"]),
        },
      ]);
    }
  }
};

const readSplits = async (host: FinanceHost, transactionId: string) =>
  (await host.finance.listTransactionSplits(transactionId)).map((split) => ({
    amountMinor: split.amountMinor,
    categoryId: split.categoryId,
  }));

const envelopeOf = (id: string): [string, string] => {
  const cut = id.indexOf(":");
  return [id.slice(0, cut), id.slice(cut + 1)];
};

export const isFinanceTable = (table: AssistantEntityTable): boolean =>
  table.startsWith("finance_");

/** The fields of one row, as an action records them. Null when the row can no longer be changed. */
export const readFinanceFields = async (
  host: FinanceHost,
  table: AssistantEntityTable,
  id: string,
): Promise<Fields | null> => {
  switch (table) {
    case "finance_transactions": {
      const txn = await host.finance.getTransaction(id);
      return txn ? { ...txn } : null;
    }
    case "finance_transaction_splits":
      return { splits: await readSplits(host, id) };
    case "finance_merchant_memory": {
      const entry = await host.finance.getMerchantMemory(...memoryKeyOf(id));
      return entry ? { ...entry } : null;
    }
    case "finance_budget_entries": {
      const [monthKey, categoryId] = envelopeOf(id);
      if ((await host.finance.getBudgetMonth(monthKey)).closedAt) return null;
      return { assignedMinor: await assignedIn(host, monthKey, categoryId) };
    }
    case "finance_rules": {
      const rule = (await host.finance.listRules()).find((item) => item.id === id);
      return rule ? { ...rule } : null;
    }
    case "finance_recurring_series": {
      const series = (await host.finance.listRecurringSeries()).find((item) => item.id === id);
      return series ? { ...series } : null;
    }
    default:
      return null;
  }
};

/** Puts fields back. An empty `fields` for a row the action created removes it. */
export const writeFinanceFields = async (
  host: FinanceHost,
  table: AssistantEntityTable,
  id: string,
  fields: Fields | null,
): Promise<void> => {
  switch (table) {
    case "finance_transactions": {
      const txn = await transactionOf(host, id);
      await host.finance.saveTransaction({ ...txn, ...fields });
      return;
    }
    case "finance_transaction_splits": {
      const splits = (fields?.splits ?? []) as FinanceTransactionSplit[];
      await host.finance.saveTransactionSplits(id, splits);
      return;
    }
    case "finance_merchant_memory":
      if (fields) {
        await host.finance.upsertMerchantMemory(fields as unknown as FinanceMerchantMemoryEntry);
      } else {
        await host.finance.forgetMerchantMemory(...memoryKeyOf(id));
      }
      return;
    case "finance_budget_entries": {
      const [monthKey, categoryId] = envelopeOf(id);
      await host.finance.setBudgetAssignment(monthKey, categoryId, Number(fields?.assignedMinor));
      return;
    }
    case "finance_rules":
      await host.finance.deleteRule(id);
      return;
    case "finance_recurring_series":
      await host.finance.deleteRecurringSeries(id);
      return;
  }
};
