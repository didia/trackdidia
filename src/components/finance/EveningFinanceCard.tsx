import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useAppContext } from "../../app/app-context";
import { notifyGtdExternalChange } from "../../app/gtd-external-change";
import { useAsyncResource } from "../../app/use-latest-request";
import { eveningFinanceAlert } from "../../domain/finance-review";
import { formatDateLong } from "../../lib/date";
import { logDebug } from "../../lib/debug";
import { formatMoney } from "../../lib/finance/money";
import { SectionCard } from "../SectionCard";

/** At most one thing about money in the evening, and only when something needs you. */
export const EveningFinanceCard = () => {
  const { t } = useTranslation("finance");
  const { repository, settings, deviceProfile, calendarDay } = useAppContext();
  const active = settings.financeEnabled && deviceProfile === "personal";
  const currency = settings.financeBaseCurrency;
  const billTask = (merchant: string) => t("assistant.evening.taskTitle", { merchant });
  const resourceKey = useMemo(
    () => ({ repository, active, today: calendarDay }),
    [repository, active, calendarDay],
  );
  const { data } = useAsyncResource(
    resourceKey,
    async ({ repository: from, active: on, today }) => {
      if (!on) return null;
      try {
        const [{ forecast }, series, categories, accounts, tasks] = await Promise.all([
          from.computeFinanceForecast(today),
          from.listFinanceRecurringSeries("active"),
          from.listFinanceCategories(true),
          from.listFinanceAccounts({ includeClosed: true }),
          from.listTasks({ includeCompleted: true }),
        ]);
        // A task already made of a bill, open or done, is not offered again.
        const made = new Set(tasks.map((task) => `${task.title}\u0000${task.deadline}`));
        const alert = eveningFinanceAlert({
          today,
          forecast,
          series,
          handled: (merchant, date) => made.has(`${billTask(merchant)}\u0000${date}`),
        });
        if (!alert) return null;
        return {
          alert,
          category:
            alert.kind === "envelope"
              ? (categories.find((item) => item.id === alert.categoryId)?.name ?? "")
              : "",
          currency:
            alert.kind === "bill"
              ? accounts.find((account) => account.id === alert.accountId)?.currency
              : undefined,
        };
      } catch (error) {
        logDebug("warn", "evening.finance", "Failed to read the budget", error);
        return null;
      }
    },
  );
  const [added, setAdded] = useState(false);

  if (!data) return null;
  const { alert } = data;
  const amount =
    alert.kind === "bill"
      ? formatMoney({ amountMinor: alert.amountMinor, currency: data.currency ?? currency })
      : "";

  const addTask = async (merchant: string, date: string) => {
    setAdded(true);
    try {
      await repository.createTask({
        title: billTask(merchant),
        bucket: "inbox",
        deadline: date,
      });
      notifyGtdExternalChange();
    } catch (error) {
      setAdded(false);
      logDebug("warn", "evening.finance", "Failed to add the task", error);
    }
  };

  return (
    <SectionCard title={t("assistant.evening.title")}>
      <p>
        {alert.kind === "cash"
          ? t("assistant.evening.cash", { date: formatDateLong(alert.date) })
          : alert.kind === "bill"
            ? t("assistant.evening.bill", {
                date: formatDateLong(alert.date),
                merchant: alert.merchantKey,
                amount,
              })
            : t("assistant.evening.envelope", { category: data.category })}
      </p>
      <div className="form-actions">
        <Link className="button" to="/finances">
          {t("assistant.evening.open")}
        </Link>
        {alert.kind === "bill" ? (
          <button
            type="button"
            className="button button--ghost"
            disabled={added}
            onClick={() => void addTask(alert.merchantKey, alert.date)}
          >
            {t(added ? "assistant.evening.taskAdded" : "assistant.evening.task")}
          </button>
        ) : null}
      </div>
    </SectionCard>
  );
};
