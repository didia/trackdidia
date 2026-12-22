import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../../app/app-context";
import { useAsyncResource } from "../../app/use-latest-request";
import { addMonthsToMonthKey } from "../../domain/finance/budget";
import { recurringChanges } from "../../domain/finance-review";
import { getMonthEndDate } from "../../domain/monthly-review";
import { formatMoney, formatMoneySigned } from "../../lib/finance/money";

/** The monthly finances step: the month against the previous one, and what changed in bills. */
export const FinanceMonthSummary = ({ monthKey }: { monthKey: string }) => {
  const { t } = useTranslation("finance");
  const { repository, settings, deviceProfile } = useAppContext();
  const active = settings.financeEnabled && deviceProfile === "personal";
  const currency = settings.financeBaseCurrency;
  const resourceKey = useMemo(
    () => ({ repository, active, monthKey }),
    [repository, active, monthKey],
  );
  const { data, error } = useAsyncResource(resourceKey, async (key) => {
    if (!key.active) return null;
    const [current, previous, series, transactions, accounts] = await Promise.all([
      key.repository.computeFinanceCashFlow(key.monthKey),
      key.repository.computeFinanceCashFlow(addMonthsToMonthKey(key.monthKey, -1)),
      key.repository.listFinanceRecurringSeries("active"),
      key.repository.listFinanceTransactions({ dateTo: getMonthEndDate(key.monthKey) }),
      key.repository.listFinanceAccounts({ includeClosed: true }),
    ]);
    return {
      current,
      previous,
      changes: recurringChanges(series, transactions, key.monthKey),
      currencies: new Map(accounts.map((account) => [account.id, account.currency])),
    };
  });

  if (!data) {
    return error ? <p className="empty-copy">{t("assistant.readFailed")}</p> : null;
  }
  const money = (amountMinor: number) => formatMoney({ amountMinor, currency });
  const rows = [
    ["income", data.current.incomeMinor, data.previous.incomeMinor],
    ["expense", data.current.expenseMinor, data.previous.expenseMinor],
    ["net", data.current.netMinor, data.previous.netMinor],
  ] as const;

  return (
    <section aria-label={t("assistant.month.title")}>
      <h4>{t("assistant.month.title")}</h4>
      <ul>
        {rows.map(([key, value, before]) => (
          <li key={key}>
            {t(`assistant.month.${key}`, {
              value: money(value),
              change: formatMoneySigned({ amountMinor: value - before, currency }),
            })}
          </li>
        ))}
      </ul>
      <h4>{t("assistant.month.recurring")}</h4>
      {data.changes.length === 0 ? (
        <p className="empty-copy">{t("assistant.month.noChange")}</p>
      ) : (
        <ul>
          {data.changes.map((change) => {
            // A bill is in its account's currency, not the household's.
            const bill = (amountMinor: number) =>
              formatMoney({
                amountMinor,
                currency: data.currencies.get(change.accountId) ?? currency,
              });
            return (
              <li key={`${change.kind}:${change.accountId}:${change.merchantKey}`}>
                {change.kind === "new"
                  ? t("assistant.month.new", {
                      merchant: change.merchantKey,
                      amount: bill(change.expectedMinor),
                    })
                  : t("assistant.month.amount", {
                      merchant: change.merchantKey,
                      paid: bill(change.paidMinor ?? 0),
                      expected: bill(change.previousMinor ?? 0),
                    })}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
};
