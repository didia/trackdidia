/** What the evening and the reviews say about money. Pure, descriptive, no advice. */
import { addDays } from "../lib/date";
import type { FinanceRecurringSeries, FinanceTransaction } from "./finance";
import type { FinanceForecast } from "./finance/forecast";

/** A cash shortfall further out than this is left to the budget screen. */
export const CASH_RISK_WITHIN_DAYS = 14;
export const BILL_DUE_WITHIN_DAYS = 3;

export type EveningFinanceAlert =
  | { kind: "cash"; date: string }
  | { kind: "bill"; merchantKey: string; accountId: string; date: string; amountMinor: number }
  | { kind: "envelope"; categoryId: string };

/** The one thing about money worth saying tonight, or nothing. */
export const eveningFinanceAlert = (input: {
  today: string;
  forecast: Pick<FinanceForecast, "cashRunoutDate" | "envelopes">;
  series: readonly FinanceRecurringSeries[];
}): EveningFinanceAlert | null => {
  const { today, forecast, series } = input;
  const cash = forecast.cashRunoutDate;
  if (cash && cash <= addDays(today, CASH_RISK_WITHIN_DAYS)) return { kind: "cash", date: cash };
  const limit = addDays(today, BILL_DUE_WITHIN_DAYS);
  const bill = series
    .filter(
      (item) =>
        item.status === "active" &&
        item.expectedAmountMinor < 0 &&
        item.nextExpectedDate >= today &&
        item.nextExpectedDate <= limit,
    )
    .sort((a, b) => a.nextExpectedDate.localeCompare(b.nextExpectedDate))[0];
  if (bill) {
    return {
      kind: "bill",
      merchantKey: bill.merchantKey,
      accountId: bill.accountId,
      date: bill.nextExpectedDate,
      amountMinor: -bill.expectedAmountMinor,
    };
  }
  const empty = forecast.envelopes.find((envelope) => envelope.status === "exhausted");
  return empty ? { kind: "envelope", categoryId: empty.categoryId } : null;
};

export interface RecurringChange {
  kind: "new" | "amount";
  merchantKey: string;
  expectedMinor: number;
  /** For "amount": what was actually paid. */
  paidMinor: number | null;
}

/** Recurring bills first seen in a month, or paid for another amount than expected in it. */
export const recurringChanges = (
  series: readonly FinanceRecurringSeries[],
  transactions: readonly FinanceTransaction[],
  monthKey: string,
): RecurringChange[] =>
  series.flatMap((item): RecurringChange[] => {
    if (item.status !== "active" || item.expectedAmountMinor >= 0) return [];
    const expectedMinor = -item.expectedAmountMinor;
    if (item.createdAt.slice(0, 7) === monthKey) {
      return [{ kind: "new", merchantKey: item.merchantKey, expectedMinor, paidMinor: null }];
    }
    const paid = transactions.find(
      (txn) =>
        txn.merchantKey === item.merchantKey &&
        txn.accountId === item.accountId &&
        txn.postedDate.startsWith(monthKey) &&
        txn.amountMinor < 0 &&
        Math.abs(txn.amountMinor - item.expectedAmountMinor) > item.amountToleranceMinor,
    );
    return paid
      ? [
          {
            kind: "amount",
            merchantKey: item.merchantKey,
            expectedMinor,
            paidMinor: -paid.amountMinor,
          },
        ]
      : [];
  });
