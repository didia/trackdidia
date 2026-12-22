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
  /** Bills you already made a task of: not said again. */
  handled?: (merchantKey: string, date: string) => boolean;
}): EveningFinanceAlert | null => {
  const { today, forecast, series, handled } = input;
  const cash = forecast.cashRunoutDate;
  if (cash && cash <= addDays(today, CASH_RISK_WITHIN_DAYS)) return { kind: "cash", date: cash };
  const limit = addDays(today, BILL_DUE_WITHIN_DAYS);
  const bill = series
    .filter(
      (item) =>
        item.status === "active" &&
        item.expectedAmountMinor < 0 &&
        item.nextExpectedDate >= today &&
        item.nextExpectedDate <= limit &&
        !handled?.(item.merchantKey, item.nextExpectedDate),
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
  accountId: string;
  expectedMinor: number;
  /** For "amount": what was paid this month, and the time before. */
  paidMinor: number | null;
  previousMinor: number | null;
}

/** Payments it takes for the app to see a bill come back on its own. */
const SEEN_AS_RECURRING = 3;
/** How long an account must have been followed before a first payment means "new". */
const HISTORY_BEFORE_DAYS = 30;

/**
 * What changed in recurring bills in a month, read from the payments themselves: one became
 * recurring, or was paid another amount than the time before. Never from when the app noticed it,
 * so a first import does not make every bill new. `transactions` is the whole history.
 */
export const recurringChanges = (
  series: readonly FinanceRecurringSeries[],
  transactions: readonly FinanceTransaction[],
  monthKey: string,
): RecurringChange[] => {
  const start = `${monthKey}-01`;
  const earliest = new Map<string, string>();
  for (const { accountId, postedDate } of transactions) {
    const known = earliest.get(accountId);
    if (!known || postedDate < known) earliest.set(accountId, postedDate);
  }
  return series.flatMap((item): RecurringChange[] => {
    if (item.status !== "active" || item.expectedAmountMinor >= 0) return [];
    const payments = transactions
      .filter(
        (txn) =>
          txn.merchantKey === item.merchantKey &&
          txn.accountId === item.accountId &&
          txn.amountMinor < 0 &&
          txn.postedDate.slice(0, 7) <= monthKey,
      )
      .sort((a, b) => a.postedDate.localeCompare(b.postedDate));
    const current = payments.filter((txn) => txn.postedDate >= start).at(-1);
    if (!current) return [];
    const before = payments.filter((txn) => txn.postedDate < start);
    const named = {
      merchantKey: item.merchantKey,
      accountId: item.accountId,
      expectedMinor: -item.expectedAmountMinor,
    };
    const first = payments[0].postedDate;
    const watched = (earliest.get(item.accountId) ?? first) <= addDays(first, -HISTORY_BEFORE_DAYS);
    // Said once: the month it came back often enough to be seen, or its first one when you added it.
    const becameRecurring =
      before.length < SEEN_AS_RECURRING && payments.length >= SEEN_AS_RECURRING;
    const addedByYou =
      item.confirmedByUser && before.length === 0 && payments.length < SEEN_AS_RECURRING;
    if (watched && (becameRecurring || addedByYou)) {
      return [{ ...named, kind: "new", paidMinor: null, previousMinor: null }];
    }
    const previous = before.at(-1);
    if (
      !previous ||
      Math.abs(current.amountMinor - previous.amountMinor) <= item.amountToleranceMinor
    ) {
      return [];
    }
    return [
      {
        ...named,
        kind: "amount",
        paidMinor: -current.amountMinor,
        previousMinor: -previous.amountMinor,
      },
    ];
  });
};
