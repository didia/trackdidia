import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useAppContext } from "../../app/app-context";
import { subscribeAssistantChange } from "../../app/assistant-change";
import { useAsyncResource } from "../../app/use-latest-request";
import { getMonthEndDate } from "../../domain/monthly-review";
import { addDays } from "../../lib/date";
import { formatMoney } from "../../lib/finance/money";

/** The weekly budget step: spending against each envelope, and what is left to categorize. */
export const FinanceWeekBudget = ({ weekStart }: { weekStart: string }) => {
  const { t } = useTranslation("finance");
  const { repository, settings, deviceProfile } = useAppContext();
  const active = settings.financeEnabled && deviceProfile === "personal";
  const currency = settings.financeBaseCurrency;
  // The month the week ends in.
  const month = addDays(weekStart, 6).slice(0, 7);
  // A cover accepted just below changes the envelopes.
  const [revision, setRevision] = useState(0);
  useEffect(() => subscribeAssistantChange(() => setRevision((current) => current + 1)), []);
  const resourceKey = useMemo(
    () => ({ repository, active, month, weekStart, currency, revision }),
    [repository, active, month, weekStart, currency, revision],
  );
  const { data, error } = useAsyncResource(
    resourceKey,
    async (key) => {
      if (!key.active) return null;
      const [budget, categories, uncategorized] = await Promise.all([
        key.repository.computeFinanceBudgetState(key.month, key.currency),
        key.repository.listFinanceCategories(true),
        key.repository.listFinanceTransactions({
          uncategorizedOnly: true,
          includeTransfers: false,
          // The week's first days can be in the month before.
          dateFrom: key.weekStart < `${key.month}-01` ? key.weekStart : `${key.month}-01`,
          dateTo: getMonthEndDate(key.month),
        }),
      ]);
      const names = new Map(categories.map((category) => [category.id, category.name]));
      return {
        envelopes: budget.categories
          .filter(
            (envelope) =>
              envelope.assignedMinor !== 0 ||
              envelope.activityMinor !== 0 ||
              envelope.carryInMinor !== 0,
          )
          .map((envelope) => ({ ...envelope, name: names.get(envelope.categoryId) ?? "" })),
        uncategorized: uncategorized.length,
      };
    },
    { refreshing: true },
  );

  if (!data) {
    return error ? <p className="empty-copy">{t("assistant.readFailed")}</p> : null;
  }
  const money = (amountMinor: number) => formatMoney({ amountMinor, currency });

  return (
    <section aria-label={t("assistant.week.title")}>
      <h4>{t("assistant.week.title")}</h4>
      {data.envelopes.length === 0 ? (
        <p className="empty-copy">{t("assistant.week.none")}</p>
      ) : (
        <ul>
          {data.envelopes.map((envelope) => (
            <li key={envelope.categoryId}>
              <strong>{envelope.name}</strong>{" "}
              {t("assistant.week.spent", {
                spent: money(0 - envelope.activityMinor),
                // What the envelope had to spend: what was left over and what was assigned.
                assigned: money(envelope.carryInMinor + envelope.assignedMinor),
              })}
              {envelope.availableMinor < 0 ? (
                <>
                  {" "}
                  <span className="tag-chip">
                    {t("assistant.week.over", { amount: money(0 - envelope.availableMinor) })}
                  </span>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <p>
        {data.uncategorized > 0 ? (
          <Link to="/finances/transactions">
            {t("assistant.week.uncategorized", { count: data.uncategorized })}
          </Link>
        ) : (
          t("assistant.week.allSorted")
        )}
      </p>
    </section>
  );
};
