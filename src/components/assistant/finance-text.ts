/** How a budget change reads: its title and what it would write. Plain text only. */
import type { TFunction } from "i18next";
import type { AssistantData } from "../../app/use-assistant-inbox";
import type { AssistantFinanceRequest } from "../../domain/assistant/types";
import { formatDateMedium } from "../../lib/date";
import { formatMoney } from "../../lib/finance/money";

const category = (t: TFunction<"assistant">, data: AssistantData, id: string): string =>
  data.finance.categories.get(id) ?? t("finance.unknownCategory");

const transaction = (t: TFunction<"assistant">, data: AssistantData, id: string): string => {
  const txn = data.finance.transactions.get(id);
  return txn
    ? t("finance.transaction", {
        merchant: txn.merchantDisplay ?? txn.merchantKey,
        amount: formatMoney({ amountMinor: txn.amountMinor, currency: txn.currency }),
        date: formatDateMedium(txn.postedDate),
      })
    : t("finance.unknownTransaction");
};

export const financeSubject = (
  t: TFunction<"assistant">,
  data: AssistantData,
  request: AssistantFinanceRequest,
): string => {
  switch (request.type) {
    case "categorize_transaction":
    case "split_transaction":
    case "add_recurring_bill":
    case "link_transfer":
      return transaction(t, data, request.transactionId);
    case "assign_budget":
      return t("finance.envelope", {
        category: category(t, data, request.categoryId),
        month: request.monthKey,
      });
    case "cover_overspending":
      return t("finance.envelope", {
        category: category(t, data, request.toCategoryId),
        month: request.monthKey,
      });
    case "add_finance_rule":
      return t("finance.rule", { merchant: request.merchant });
  }
};

/** What the change writes, one line per part. */
export const financeContent = (
  t: TFunction<"assistant">,
  data: AssistantData,
  request: AssistantFinanceRequest,
): string[] => {
  const money = (amountMinor: number) =>
    formatMoney({ amountMinor, currency: data.finance.currency });
  switch (request.type) {
    case "categorize_transaction":
    case "add_finance_rule":
      return [t("finance.category", { category: category(t, data, request.categoryId) })];
    case "assign_budget":
      return [t("finance.assigned", { amount: money(request.assignedMinor) })];
    case "cover_overspending":
      return [
        t("finance.cover", {
          category: category(t, data, request.fromCategoryId),
          amount: money(request.quotedMinor ?? 0),
        }),
      ];
    case "split_transaction": {
      const currency = data.finance.transactions.get(request.transactionId)?.currency;
      return request.splits.map((split) =>
        t("finance.split", {
          category: category(t, data, split.categoryId),
          amount: formatMoney({
            amountMinor: split.amountMinor,
            currency: currency ?? data.finance.currency,
          }),
        }),
      );
    }
    case "link_transfer":
      return [t("finance.transfer", { other: transaction(t, data, request.otherTransactionId) })];
    case "add_recurring_bill":
      return [t(`finance.cadence.${request.cadence}`)];
  }
};
