/** Pure rules of the budget changes: are they well formed, and what do they amount to. */
import type { FinanceRecurringCadence, FinanceTransaction } from "../finance";
import type {
  AssistantActionType,
  AssistantEntityTable,
  AssistantFinanceRequest,
  AssistantRequest,
} from "./types";

export const MAX_SPLITS = 10;
export const MIN_RULE_TEXT = 3;
export const MAX_RULE_TEXT = 100;
export const RECURRING_CADENCES: readonly FinanceRecurringCadence[] = [
  "weekly",
  "biweekly",
  "semimonthly",
  "monthly",
  "quarterly",
  "annual",
];

const KEYS: Record<AssistantFinanceRequest["type"], readonly string[]> = {
  categorize_transaction: ["type", "transactionId", "categoryId"],
  assign_budget: ["type", "monthKey", "categoryId", "assignedMinor"],
  cover_overspending: ["type", "monthKey", "fromCategoryId", "toCategoryId", "quotedMinor"],
  add_finance_rule: ["type", "merchant", "categoryId"],
  split_transaction: ["type", "transactionId", "splits"],
  link_transfer: ["type", "transactionId", "otherTransactionId"],
  add_recurring_bill: ["type", "transactionId", "cadence"],
};

export const isFinanceRequest = (request: AssistantRequest): request is AssistantFinanceRequest =>
  Object.hasOwn(KEYS, request?.type ?? "");

const isId = (value: unknown): boolean =>
  typeof value === "string" && value.length > 0 && value.length <= 300;

const isMonth = (value: unknown): boolean =>
  typeof value === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);

const isSplit = (value: unknown): boolean => {
  if (typeof value !== "object" || value === null) return false;
  const split = value as Record<string, unknown>;
  return (
    Object.keys(split).every((key) => key === "amountMinor" || key === "categoryId") &&
    Number.isSafeInteger(split.amountMinor) &&
    split.amountMinor !== 0 &&
    isId(split.categoryId)
  );
};

/** `null` when the request is well formed. */
export const financeRequestError = (request: AssistantFinanceRequest): string | null => {
  if (!Object.keys(request).every((key) => KEYS[request.type].includes(key))) {
    return "unknown field";
  }
  switch (request.type) {
    case "categorize_transaction":
      return isId(request.transactionId) && isId(request.categoryId) ? null : "invalid ids";
    case "assign_budget":
      if (!isMonth(request.monthKey) || !isId(request.categoryId)) return "invalid envelope";
      return Number.isSafeInteger(request.assignedMinor) && request.assignedMinor >= 0
        ? null
        : "assignedMinor is a whole number of minor units, zero or more";
    case "cover_overspending":
      if (!isMonth(request.monthKey)) return "invalid month";
      if (!isId(request.fromCategoryId) || !isId(request.toCategoryId)) return "invalid envelope";
      if (request.quotedMinor !== undefined && !Number.isSafeInteger(request.quotedMinor)) {
        return "invalid amount";
      }
      return request.fromCategoryId === request.toCategoryId ? "two different envelopes" : null;
    case "add_finance_rule": {
      const text = typeof request.merchant === "string" ? request.merchant.trim() : "";
      if (text.length < MIN_RULE_TEXT || text.length > MAX_RULE_TEXT) return "invalid merchant";
      return isId(request.categoryId) ? null : "invalid category";
    }
    case "split_transaction":
      if (!isId(request.transactionId)) return "invalid transaction";
      return Array.isArray(request.splits) &&
        request.splits.length >= 2 &&
        request.splits.length <= MAX_SPLITS &&
        request.splits.every(isSplit)
        ? null
        : `a split has 2 to ${MAX_SPLITS} parts, each with a category and an amount`;
    case "link_transfer":
      if (!isId(request.transactionId) || !isId(request.otherTransactionId)) {
        return "invalid transaction";
      }
      return request.transactionId === request.otherTransactionId
        ? "two different transactions"
        : null;
    case "add_recurring_bill":
      if (!isId(request.transactionId)) return "invalid transaction";
      return RECURRING_CADENCES.includes(request.cadence) ? null : "unknown cadence";
  }
};

/** A category you chose yourself is locked: changing it is a different right. */
export const financeRequestAction = (
  request: AssistantFinanceRequest,
  current: Pick<FinanceTransaction, "categorySource"> | null,
): AssistantActionType => {
  switch (request.type) {
    case "categorize_transaction":
      // What you chose, or what a rule or a learned merchant of yours chose.
      return ["user", "rule", "memory"].includes(current?.categorySource ?? "")
        ? "recategorize_user_transaction"
        : "categorize_transaction";
    case "assign_budget":
    case "cover_overspending":
      return "assign_budget";
    default:
      return "change_finance_structure";
  }
};

/** What a request is about: an edited proposal keeps it, and a newer one replaces it. */
export const financeRequestTarget = (request: AssistantFinanceRequest): string => {
  switch (request.type) {
    case "categorize_transaction":
      return `category:${request.transactionId}`;
    case "assign_budget":
      return `budget:${request.monthKey}:${request.categoryId}`;
    case "cover_overspending":
      return `cover:${request.monthKey}:${request.fromCategoryId}:${request.toCategoryId}`;
    case "add_finance_rule":
      return `rule:${request.merchant.trim().toLowerCase()}`;
    case "split_transaction":
      return `split:${request.transactionId}`;
    case "link_transfer":
      return `transfer:${[request.transactionId, request.otherTransactionId].sort().join(":")}`;
    case "add_recurring_bill":
      return `recurring:${request.transactionId}`;
  }
};

/** The row a request is about; the id stays empty for something to create. */
export const financeRequestEntity = (
  request: AssistantFinanceRequest,
): { table: AssistantEntityTable; id: string } => {
  switch (request.type) {
    case "categorize_transaction":
    case "split_transaction":
    case "link_transfer":
      return { table: "finance_transactions", id: request.transactionId };
    case "assign_budget":
      return { table: "finance_budget_entries", id: `${request.monthKey}:${request.categoryId}` };
    case "cover_overspending":
      return { table: "finance_budget_entries", id: `${request.monthKey}:${request.toCategoryId}` };
    case "add_finance_rule":
      return { table: "finance_rules", id: "" };
    case "add_recurring_bill":
      return { table: "finance_recurring_series", id: "" };
  }
};
