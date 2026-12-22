import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../app/app-context";
import { FinanceTabs } from "../components/finance/FinanceTabs";
import { PageHeader } from "../components/PageHeader";
import { SectionCard } from "../components/SectionCard";
import {
  computeDerivedBalanceMinor,
  computeReconciliationDiscrepancy,
} from "../domain/finance/account-balance";
import {
  effectiveOpeningDate,
  selectTransactionsBeforeOpeningDate,
} from "../domain/finance/opening-date";
import type {
  FinanceAccount,
  FinanceAccountOwnership,
  FinanceAccountType,
  FinancePerson,
  FinanceTransaction,
} from "../domain/finance";
import {
  FINANCE_MAX_CADENCE_DAYS,
  FINANCE_MIN_CADENCE_DAYS,
} from "../domain/finance/account-freshness";
import {
  FINANCE_MAX_PAYMENT_DUE_DAY,
  FINANCE_MIN_PAYMENT_DUE_DAY,
  computeFinanceCreditPaymentDue,
  isFinanceCreditPaymentAccount,
} from "../domain/finance/credit-payment";
import { FinanceCreditPaymentLine } from "../components/finance/FinanceCreditPaymentLine";
import { createEntityId, nowIso } from "../lib/gtd/shared";
import {
  currencyExponent,
  formatMoney,
  normalizeCurrencyCode,
  parseAmountToMinor,
} from "../lib/finance/money";
import { getTodayDate } from "../lib/date";

const ACCOUNT_TYPES: FinanceAccountType[] = [
  "checking",
  "savings",
  "cash",
  "credit_card",
  "line_of_credit",
  "loan",
  "mortgage",
  "investment",
  "asset",
  "other",
];

const OWNERSHIP_VALUES: FinanceAccountOwnership[] = ["individual", "joint"];

interface AccountDraft {
  name: string;
  institution: string;
  type: FinanceAccountType;
  currency: string;
  ownerPersonId: string;
  ownership: FinanceAccountOwnership;
  onBudget: boolean;
  updateCadenceText: string;
  paymentDueDayText: string;
  minimumPaymentText: string;
  openingBalanceText: string;
  balanceAsOf: string;
  manualBalanceText: string;
}

const minorToText = (amountMinor: number, currency: string): string => {
  const exponent = currencyExponent(currency);
  return (amountMinor / 10 ** exponent).toFixed(exponent);
};

const draftFromAccount = (account: FinanceAccount): AccountDraft => ({
  name: account.name,
  institution: account.institution ?? "",
  type: account.type,
  currency: account.currency,
  ownerPersonId: account.ownerPersonId ?? "",
  ownership: account.ownership,
  onBudget: account.onBudget,
  updateCadenceText: account.updateCadenceDays == null ? "" : String(account.updateCadenceDays),
  paymentDueDayText: account.paymentDueDay == null ? "" : String(account.paymentDueDay),
  minimumPaymentText:
    account.minimumPaymentMinor == null
      ? ""
      : minorToText(account.minimumPaymentMinor, account.currency),
  openingBalanceText: minorToText(account.openingBalanceMinor, account.currency),
  balanceAsOf: account.balanceAsOf ?? "",
  manualBalanceText:
    account.currentBalanceMinor === null
      ? ""
      : minorToText(account.currentBalanceMinor, account.currency),
});

const emptyDraft = (currency: string): AccountDraft => ({
  name: "",
  institution: "",
  type: "checking",
  currency,
  ownerPersonId: "",
  ownership: "individual",
  onBudget: true,
  updateCadenceText: "",
  paymentDueDayText: "",
  minimumPaymentText: "",
  openingBalanceText: "0",
  balanceAsOf: getTodayDate(),
  manualBalanceText: "",
});

export const FinanceAccountsPage = () => {
  const { t } = useTranslation("finance");
  const { repository, settings } = useAppContext();
  const [people, setPeople] = useState<FinancePerson[]>([]);
  const [accounts, setAccounts] = useState<FinanceAccount[]>([]);
  const [transactionsByAccount, setTransactionsByAccount] = useState<
    Record<string, FinanceTransaction[]>
  >({});
  const [personDraftName, setPersonDraftName] = useState("");
  const [accountDraft, setAccountDraft] = useState<AccountDraft>(
    emptyDraft(settings.financeBaseCurrency),
  );
  const [accountError, setAccountError] = useState("");
  const [editingAccount, setEditingAccount] = useState<FinanceAccount | null>(null);
  const [anchoredAccountIds, setAnchoredAccountIds] = useState<Set<string>>(new Set());
  // Two-step delete of transactions that predate an account's opening balance date.
  const [confirmingStaleAccountId, setConfirmingStaleAccountId] = useState<string | null>(null);
  const [staleMessage, setStaleMessage] = useState<{ accountId: string; text: string } | null>(
    null,
  );

  const load = useCallback(async () => {
    const [nextPeople, nextAccounts, allTransactions] = await Promise.all([
      repository.listFinancePeople(),
      repository.listFinanceAccounts({ includeClosed: true }),
      repository.listFinanceTransactions(),
    ]);
    // A statement-anchored account has no effective opening date (see `effectiveOpeningDate`).
    const snapshotLists = await Promise.all(
      nextAccounts.map((account) => repository.listFinanceAccountBalanceSnapshots(account.id)),
    );
    setAnchoredAccountIds(
      new Set(
        nextAccounts
          .filter((_, index) =>
            snapshotLists[index].some((snapshot) => snapshot.source === "statement"),
          )
          .map((account) => account.id),
      ),
    );
    setPeople(nextPeople);
    setAccounts(nextAccounts);
    const grouped: Record<string, FinanceTransaction[]> = {};
    for (const transaction of allTransactions) {
      (grouped[transaction.accountId] ??= []).push(transaction);
    }
    setTransactionsByAccount(grouped);
  }, [repository]);

  useEffect(() => {
    void load();
  }, [load]);

  const personNameById = useMemo(
    () => new Map(people.map((person) => [person.id, person.displayName])),
    [people],
  );

  const addPerson = async () => {
    const displayName = personDraftName.trim();
    if (!displayName) {
      return;
    }
    const timestamp = nowIso();
    await repository.saveFinancePerson({
      id: createEntityId("finance-person"),
      displayName,
      color: null,
      archived: false,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    setPersonDraftName("");
    await load();
  };

  const archivePerson = async (person: FinancePerson) => {
    await repository.saveFinancePerson({
      ...person,
      archived: !person.archived,
      updatedAt: nowIso(),
    });
    await load();
  };

  const addAccount = async () => {
    const name = accountDraft.name.trim();
    if (!name) {
      setAccountError(t("accounts.errors.nameRequired"));
      return;
    }

    const currency = normalizeCurrencyCode(accountDraft.currency || settings.financeBaseCurrency);
    if (!currency) {
      setAccountError(t("accounts.errors.invalidCurrency"));
      return;
    }

    const exponent = currencyExponent(currency);
    const openingParsed = parseAmountToMinor(accountDraft.openingBalanceText || "0", { exponent });
    if (!openingParsed.ok) {
      setAccountError(t("accounts.errors.invalidOpeningBalance"));
      return;
    }

    const cadenceText = accountDraft.updateCadenceText.trim();
    let updateCadenceDays: number | null = null;
    if (cadenceText.length > 0) {
      const parsedCadence = Number(cadenceText);
      if (
        !Number.isInteger(parsedCadence) ||
        parsedCadence < FINANCE_MIN_CADENCE_DAYS ||
        parsedCadence > FINANCE_MAX_CADENCE_DAYS
      ) {
        setAccountError(t("accounts.errors.invalidCadence"));
        return;
      }
      updateCadenceDays = parsedCadence;
    }

    // Due day and minimum only exist for credit accounts; switching an account to another type
    // clears them rather than leaving values nobody can see or edit.
    let paymentDueDay: number | null = null;
    let minimumPaymentMinor: number | null = null;
    if (isFinanceCreditPaymentAccount(accountDraft.type)) {
      const dueDayText = accountDraft.paymentDueDayText.trim();
      if (dueDayText.length > 0) {
        const parsedDueDay = Number(dueDayText);
        if (
          !Number.isInteger(parsedDueDay) ||
          parsedDueDay < FINANCE_MIN_PAYMENT_DUE_DAY ||
          parsedDueDay > FINANCE_MAX_PAYMENT_DUE_DAY
        ) {
          setAccountError(t("accounts.errors.invalidPaymentDueDay"));
          return;
        }
        paymentDueDay = parsedDueDay;
      }
      if (accountDraft.minimumPaymentText.trim().length > 0) {
        const minimumParsed = parseAmountToMinor(accountDraft.minimumPaymentText, { exponent });
        if (!minimumParsed.ok || minimumParsed.amountMinor <= 0) {
          setAccountError(t("accounts.errors.invalidMinimumPayment"));
          return;
        }
        minimumPaymentMinor = minimumParsed.amountMinor;
      }
    }

    let manualBalanceMinor: number | null = null;
    if (accountDraft.manualBalanceText.trim().length > 0) {
      const manualParsed = parseAmountToMinor(accountDraft.manualBalanceText, { exponent });
      if (!manualParsed.ok) {
        setAccountError(t("accounts.errors.invalidManualBalance"));
        return;
      }
      manualBalanceMinor = manualParsed.amountMinor;
    }

    setAccountError("");
    const timestamp = nowIso();
    // Editing keeps the account's identity (id, key, notes, closed state, order) so imported
    // transactions stay attached to it; only the form's fields change.
    await repository.saveFinanceAccount({
      id: editingAccount?.id ?? createEntityId("finance-account"),
      name,
      institution: accountDraft.institution.trim() || null,
      type: accountDraft.type,
      currency,
      ownerPersonId: accountDraft.ownerPersonId || null,
      ownership: accountDraft.ownership,
      onBudget: accountDraft.onBudget,
      closed: editingAccount?.closed ?? false,
      openingBalanceMinor: openingParsed.amountMinor,
      currentBalanceMinor: manualBalanceMinor,
      balanceAsOf: accountDraft.balanceAsOf || null,
      externalKey: editingAccount?.externalKey ?? null,
      updateCadenceDays,
      paymentDueDay,
      minimumPaymentMinor,
      notes: editingAccount?.notes ?? null,
      sortOrder: editingAccount?.sortOrder ?? accounts.length,
      createdAt: editingAccount?.createdAt ?? timestamp,
      updatedAt: timestamp,
    });
    setEditingAccount(null);
    setAccountDraft(emptyDraft(settings.financeBaseCurrency));
    await load();
  };

  const startEditing = (account: FinanceAccount) => {
    setEditingAccount(account);
    setAccountDraft(draftFromAccount(account));
    setAccountError("");
  };

  const cancelEditing = () => {
    setEditingAccount(null);
    setAccountDraft(emptyDraft(settings.financeBaseCurrency));
    setAccountError("");
  };

  const deleteStaleTransactions = async (account: FinanceAccount) => {
    setConfirmingStaleAccountId(null);
    try {
      const result = await repository.deleteFinanceTransactionsBeforeOpeningDate(account.id);
      setStaleMessage({
        accountId: account.id,
        text: t("accounts.stale.done", { count: result.deleted }),
      });
    } catch {
      setStaleMessage({ accountId: account.id, text: t("accounts.stale.failed") });
    }
    await load();
  };

  const toggleOnBudget = async (account: FinanceAccount) => {
    await repository.saveFinanceAccount({
      ...account,
      onBudget: !account.onBudget,
      updatedAt: nowIso(),
    });
    await load();
  };

  const toggleClosed = async (account: FinanceAccount) => {
    if (account.closed) {
      await repository.saveFinanceAccount({ ...account, closed: false, updatedAt: nowIso() });
    } else {
      await repository.closeFinanceAccount(account.id);
    }
    await load();
  };

  const isAssetLike = accountDraft.type === "asset" || accountDraft.type === "investment";
  const isCreditLike = isFinanceCreditPaymentAccount(accountDraft.type);
  const today = getTodayDate();

  return (
    <div className="page finance-page">
      <PageHeader eyebrow={t("accounts.hero.eyebrow")} title={t("accounts.hero.title")} />
      <FinanceTabs />

      <SectionCard
        title={editingAccount ? t("accounts.editAccountTitle") : t("accounts.addAccountTitle")}
      >
        <div className="form-grid">
          <label>
            <span>{t("accounts.fields.name")}</span>
            <input
              value={accountDraft.name}
              onChange={(event) =>
                setAccountDraft((current) => ({ ...current, name: event.target.value }))
              }
            />
          </label>
          <label>
            <span>{t("accounts.fields.institution")}</span>
            <input
              value={accountDraft.institution}
              onChange={(event) =>
                setAccountDraft((current) => ({ ...current, institution: event.target.value }))
              }
            />
          </label>
          <label>
            <span>{t("accounts.fields.type")}</span>
            <select
              value={accountDraft.type}
              onChange={(event) =>
                setAccountDraft((current) => ({
                  ...current,
                  type: event.target.value as FinanceAccountType,
                }))
              }
            >
              {ACCOUNT_TYPES.map((type) => (
                <option key={type} value={type}>
                  {t(`accounts.types.${type}`)}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>{t("accounts.fields.currency")}</span>
            <input
              value={accountDraft.currency}
              disabled={editingAccount !== null}
              onChange={(event) =>
                setAccountDraft((current) => ({ ...current, currency: event.target.value }))
              }
            />
          </label>
          <label>
            <span>{t("accounts.fields.owner")}</span>
            <select
              value={accountDraft.ownerPersonId}
              onChange={(event) =>
                setAccountDraft((current) => ({ ...current, ownerPersonId: event.target.value }))
              }
            >
              <option value="">{t("accounts.fields.noOwner")}</option>
              {people.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.displayName}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>{t("accounts.fields.ownership")}</span>
            <select
              value={accountDraft.ownership}
              onChange={(event) =>
                setAccountDraft((current) => ({
                  ...current,
                  ownership: event.target.value as FinanceAccountOwnership,
                }))
              }
            >
              {OWNERSHIP_VALUES.map((value) => (
                <option key={value} value={value}>
                  {t(`accounts.ownership.${value}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="switch-row">
            <input
              type="checkbox"
              checked={accountDraft.onBudget}
              onChange={(event) =>
                setAccountDraft((current) => ({ ...current, onBudget: event.target.checked }))
              }
            />
            <span>{t("accounts.fields.onBudget")}</span>
          </label>
          <label>
            <span>{t("accounts.fields.updateCadence")}</span>
            <input
              type="number"
              min={FINANCE_MIN_CADENCE_DAYS}
              max={FINANCE_MAX_CADENCE_DAYS}
              step={1}
              value={accountDraft.updateCadenceText}
              placeholder={t(
                accountDraft.onBudget
                  ? "accounts.fields.updateCadencePlaceholderWeekly"
                  : "accounts.fields.updateCadencePlaceholderMonthly",
              )}
              onChange={(event) =>
                setAccountDraft((current) => ({
                  ...current,
                  updateCadenceText: event.target.value,
                }))
              }
            />
          </label>
          {isCreditLike ? (
            <>
              <label>
                <span>{t("accounts.fields.paymentDueDay")}</span>
                <input
                  type="number"
                  min={FINANCE_MIN_PAYMENT_DUE_DAY}
                  max={FINANCE_MAX_PAYMENT_DUE_DAY}
                  step={1}
                  value={accountDraft.paymentDueDayText}
                  placeholder={t("accounts.fields.paymentDueDayPlaceholder")}
                  onChange={(event) =>
                    setAccountDraft((current) => ({
                      ...current,
                      paymentDueDayText: event.target.value,
                    }))
                  }
                />
              </label>
              <label>
                <span>{t("accounts.fields.minimumPayment")}</span>
                <input
                  value={accountDraft.minimumPaymentText}
                  placeholder={t("accounts.fields.minimumPaymentPlaceholder")}
                  onChange={(event) =>
                    setAccountDraft((current) => ({
                      ...current,
                      minimumPaymentText: event.target.value,
                    }))
                  }
                />
              </label>
            </>
          ) : null}
          <label>
            <span>{t("accounts.fields.openingBalance")}</span>
            <input
              value={accountDraft.openingBalanceText}
              onChange={(event) =>
                setAccountDraft((current) => ({
                  ...current,
                  openingBalanceText: event.target.value,
                }))
              }
            />
          </label>
          <label>
            <span>{t("accounts.fields.balanceAsOf")}</span>
            <input
              type="date"
              value={accountDraft.balanceAsOf}
              onChange={(event) =>
                setAccountDraft((current) => ({ ...current, balanceAsOf: event.target.value }))
              }
            />
            <small>{t("accounts.fields.balanceAsOfHint")}</small>
          </label>
          {isAssetLike ? (
            <label>
              <span>{t("accounts.fields.manualBalance")}</span>
              <input
                value={accountDraft.manualBalanceText}
                onChange={(event) =>
                  setAccountDraft((current) => ({
                    ...current,
                    manualBalanceText: event.target.value,
                  }))
                }
                placeholder={t("accounts.fields.manualBalancePlaceholder")}
              />
            </label>
          ) : null}
        </div>
        {accountError ? <p className="field-error">{accountError}</p> : null}
        <div className="form-actions">
          <button
            type="button"
            className="button button--primary"
            onClick={() => void addAccount()}
          >
            {editingAccount ? t("accounts.saveAccount") : t("accounts.addAccount")}
          </button>
          {editingAccount ? (
            <button type="button" className="button" onClick={cancelEditing}>
              {t("accounts.cancelEdit")}
            </button>
          ) : null}
        </div>
      </SectionCard>

      <SectionCard title={t("accounts.listTitle")}>
        {accounts.length === 0 ? <p>{t("accounts.noAccounts")}</p> : null}
        <div className="stack">
          {accounts.map((account) => {
            const transactions = transactionsByAccount[account.id] ?? [];
            const derivedBalanceMinor = computeDerivedBalanceMinor(account, transactions);
            const discrepancy = computeReconciliationDiscrepancy(account, transactions);
            const openingDate = effectiveOpeningDate(account, anchoredAccountIds.has(account.id));
            const staleTransactions = selectTransactionsBeforeOpeningDate(
              { balanceAsOf: openingDate },
              transactions,
            );
            const staleTotalMinor = staleTransactions.reduce(
              (total, txn) => total + txn.amountMinor,
              0,
            );
            const staleUserCount = staleTransactions.filter(
              (txn) => txn.categorySource === "user",
            ).length;
            const creditPayment = computeFinanceCreditPaymentDue(
              account,
              derivedBalanceMinor,
              today,
            );
            return (
              <article key={account.id} className="list-card">
                <h3>
                  {account.name} {account.closed ? `(${t("accounts.closedTag")})` : ""}
                </h3>
                <p>
                  {t(`accounts.types.${account.type}`)} ·{" "}
                  {account.ownerPersonId
                    ? (personNameById.get(account.ownerPersonId) ?? "")
                    : t("accounts.fields.noOwner")}{" "}
                  · {t(`accounts.ownership.${account.ownership}`)}
                </p>
                <p>
                  {t("accounts.derivedBalance")}:{" "}
                  {formatMoney({ amountMinor: derivedBalanceMinor, currency: account.currency })}
                </p>
                {creditPayment ? (
                  <p>
                    <FinanceCreditPaymentLine
                      due={creditPayment}
                      currency={account.currency}
                      testId={`finance-account-payment-${account.id}`}
                    />
                  </p>
                ) : null}
                {discrepancy ? (
                  <p className="banner">
                    {t("accounts.discrepancy", {
                      derived: formatMoney({
                        amountMinor: discrepancy.derivedBalanceMinor,
                        currency: account.currency,
                      }),
                      manual: formatMoney({
                        amountMinor: discrepancy.currentBalanceMinor,
                        currency: account.currency,
                      }),
                    })}
                  </p>
                ) : null}
                {staleTransactions.length > 0 && openingDate ? (
                  <div className="banner" data-testid={`finance-account-stale-${account.id}`}>
                    <p>
                      {t("accounts.stale.banner", {
                        count: staleTransactions.length,
                        date: openingDate,
                        amount: formatMoney({
                          amountMinor: staleTotalMinor,
                          currency: account.currency,
                        }),
                      })}
                    </p>
                    {confirmingStaleAccountId === account.id ? (
                      <>
                        <p>
                          {t("accounts.stale.confirm", {
                            count: staleTransactions.length,
                            date: openingDate,
                          })}
                          {staleUserCount > 0
                            ? ` ${t("accounts.stale.confirmUser", { count: staleUserCount })}`
                            : ""}
                        </p>
                        <div className="actions-row">
                          <button
                            type="button"
                            className="button"
                            onClick={() => void deleteStaleTransactions(account)}
                          >
                            {t("accounts.stale.confirmYes")}
                          </button>
                          <button
                            type="button"
                            className="button"
                            onClick={() => setConfirmingStaleAccountId(null)}
                          >
                            {t("accounts.stale.cancel")}
                          </button>
                        </div>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="button"
                        onClick={() => setConfirmingStaleAccountId(account.id)}
                      >
                        {t("accounts.stale.delete")}
                      </button>
                    )}
                  </div>
                ) : null}
                {staleMessage?.accountId === account.id ? <p>{staleMessage.text}</p> : null}
                <label className="switch-row">
                  <input
                    type="checkbox"
                    checked={account.onBudget}
                    onChange={() => void toggleOnBudget(account)}
                  />
                  <span>{t("accounts.fields.onBudget")}</span>
                </label>
                <div className="actions-row">
                  <button type="button" className="button" onClick={() => startEditing(account)}>
                    {t("accounts.edit")}
                  </button>
                  <button
                    type="button"
                    className="button"
                    onClick={() => void toggleClosed(account)}
                  >
                    {account.closed ? t("accounts.reopen") : t("accounts.close")}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      </SectionCard>

      <SectionCard title={t("accounts.peopleTitle")}>
        <div className="inline-form">
          <input
            value={personDraftName}
            onChange={(event) => setPersonDraftName(event.target.value)}
            placeholder={t("accounts.peoplePlaceholder")}
            aria-label={t("accounts.peoplePlaceholder")}
          />
          <button
            type="button"
            className="button button--primary"
            disabled={!personDraftName.trim()}
            onClick={() => void addPerson()}
          >
            {t("accounts.addPerson")}
          </button>
        </div>
        <div className="stack">
          {people.map((person) => (
            <article key={person.id} className="list-card">
              <h3>{person.displayName}</h3>
              <button type="button" className="button" onClick={() => void archivePerson(person)}>
                {person.archived ? t("accounts.unarchive") : t("accounts.archive")}
              </button>
            </article>
          ))}
        </div>
      </SectionCard>
    </div>
  );
};
