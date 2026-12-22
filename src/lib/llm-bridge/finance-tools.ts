/**
 * Read-only finance: the figures the finance screens show, computed by the same calculations.
 * Amounts carry both minor units and formatted text, so a model never converts. No account
 * number, import key, source row or statement text is ever sent.
 */
import { addMonthsToMonthKey } from "../../domain/finance/budget";
import { recurringChanges } from "../../domain/finance-review";
import { getMonthEndDate, getMonthKey } from "../../domain/monthly-review";
import { sanitizeMerchantDescriptor } from "../ai/context/finance-categorization-snapshot";
import { getTodayDate, isValidLocalDate } from "../date";
import { loadFinanceAccountFreshness } from "../finance/account-freshness-loader";
import { formatMoney } from "../finance/money";
import type { AppRepository } from "../storage/repository";
import {
  type Args,
  type BridgeAccess,
  type BridgeTool,
  boundedInteger,
  optionalString,
  textResult,
} from "./common";
import { capAnswer, MAX_ANSWER_BYTES } from "./snapshots/cap";

const MAX_PAGE = 200;
const DEFAULT_PAGE = 50;
const MAX_BILLS = 20;

export const FINANCE_TOOLS: BridgeTool[] = [
  {
    name: "get_finance",
    requires: { section: "finance_summary" },
    description:
      "The household budget for a month: ready to assign, envelopes, forecast alerts, cash flow " +
      "and its change from the month before, upcoming and late bills, net worth and how old each " +
      "account's data is. Never present a balance as current when its account is due for an " +
      "update. Read-only.",
    inputSchema: {
      type: "object",
      properties: { month: { type: "string", description: "YYYY-MM, defaults to this month." } },
      additionalProperties: false,
    },
  },
  {
    name: "list_finance_transactions",
    requires: { section: "finance_transactions" },
    description:
      "Transactions, newest first: date, merchant, amount and category. Filter by dates, " +
      "category, merchant or those still to categorize. Pass nextOffset back as offset to read " +
      "on. Read-only.",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "YYYY-MM-DD" },
        to: { type: "string", description: "YYYY-MM-DD" },
        categoryId: { type: "string" },
        merchant: { type: "string", description: "Part of the merchant name." },
        toCategorize: { type: "boolean" },
        offset: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: 1, maximum: MAX_PAGE },
      },
      additionalProperties: false,
    },
  },
];

/** Names typed by a bank or by you can hold part of an account or card number. */
const scrub = (text: string): string => text.replace(/\d(?:[ -]?\d){3,}/g, "…");

/**
 * A name you or a rule chose, else the bank description without its identifiers. It can still hold
 * words from that description, a counterparty's name among them.
 */
const merchantName = (key: string): string => scrub(sanitizeMerchantDescriptor(key).slice(0, 60));

const money = (minor: number, currency: string) => ({
  minor,
  currency,
  text: formatMoney({ amountMinor: minor, currency }),
});

const loadBase = async (repository: AppRepository) => {
  const [settings, accounts, categories] = await Promise.all([
    repository.getSettings(),
    repository.listFinanceAccounts({ includeClosed: true }),
    repository.listFinanceCategories(true),
  ]);
  if (!settings.financeEnabled) throw new Error("Finance is turned off in TrackDidia.");
  const hidden = new Set(settings.assistantHiddenFinanceAccountIds);
  return {
    currency: settings.financeBaseCurrency,
    hidden,
    hasHidden: accounts.some((account) => hidden.has(account.id)),
    visibleAccounts: accounts.filter((account) => !hidden.has(account.id)),
    accountNames: new Map(accounts.map((account) => [account.id, scrub(account.name)])),
    currencies: new Map(accounts.map((account) => [account.id, account.currency])),
    categories,
    categoryNames: new Map(categories.map((category) => [category.id, category.name])),
  };
};

const readMonth = (args: Args, today: string): string => {
  const month = optionalString(args, "month", 7) ?? getMonthKey(today);
  if (!isValidLocalDate(`${month}-01`)) throw new Error("month must be a valid YYYY-MM");
  return month;
};

const getFinance = async (repository: AppRepository, args: Args) => {
  const today = getTodayDate();
  const month = readMonth(args, today);
  const base = await loadBase(repository);
  const { currency, hidden, categoryNames } = base;
  const amount = (minor: number) => money(minor, currency);
  const current = month === getMonthKey(today);
  const asOf = getMonthEndDate(month) < today ? getMonthEndDate(month) : today;

  const [budget, cashFlow, previous, netWorth, series, forecast, freshness, history] =
    await Promise.all([
      repository.computeFinanceBudgetState(month, currency),
      repository.computeFinanceCashFlow(month),
      repository.computeFinanceCashFlow(addMonthsToMonthKey(month, -1)),
      repository.computeFinanceNetWorth(asOf),
      repository.listFinanceRecurringSeries("active"),
      // Forecasts are relative to today, as on the budget screen.
      current ? repository.computeFinanceForecast(today) : Promise.resolve(null),
      loadFinanceAccountFreshness(repository, today),
      repository.listFinanceTransactions({ dateTo: getMonthEndDate(month) }),
    ]);
  const flow = (summary: typeof cashFlow) => ({
    income: amount(summary.incomeMinor),
    expense: amount(summary.expenseMinor),
    net: amount(summary.netMinor),
  });
  const accounts = freshness
    .filter((row) => !hidden.has(row.accountId))
    .map((row) => ({
      name: scrub(row.name),
      dataThrough: row.dataThroughDate,
      ageDays: row.ageDays,
      needsUpdate: row.status === "due",
    }));

  return textResult(
    capAnswer({
      month,
      today,
      currency,
      // Hidden accounts are left out of every list by name, and still counted in totals.
      totalsIncludeHiddenAccounts: base.hasHidden,
      // Hidden accounts count in the totals, so their age counts here, unnamed.
      dataMayBeOutdated: freshness.some((row) => row.status === "due"),
      readyToAssign: amount(budget.readyToAssignMinor),
      envelopes: budget.categories.map((envelope) => ({
        categoryId: envelope.categoryId,
        category: categoryNames.get(envelope.categoryId) ?? null,
        assigned: amount(envelope.assignedMinor),
        spent: amount(0 - envelope.activityMinor),
        available: amount(envelope.availableMinor),
      })),
      alerts: (forecast?.alerts ?? []).map((alert) => ({
        kind: alert.kind,
        severity: alert.severity,
        category: alert.categoryId ? (categoryNames.get(alert.categoryId) ?? null) : null,
        runoutDate: alert.runoutDate,
        lowConfidence: alert.lowConfidence,
      })),
      cashFlow: flow(cashFlow),
      previousMonthCashFlow: flow(previous),
      changeFromPreviousMonth: {
        income: amount(cashFlow.incomeMinor - previous.incomeMinor),
        expense: amount(cashFlow.expenseMinor - previous.expenseMinor),
        net: amount(cashFlow.netMinor - previous.netMinor),
      },
      // Bills that became recurring that month, or were paid another amount than the time before.
      billChanges: recurringChanges(
        series.filter((bill) => !hidden.has(bill.accountId)),
        history,
        month,
      )
        .slice(0, MAX_BILLS)
        .map((change) => {
          const own = base.currencies.get(change.accountId) ?? currency;
          return {
            kind: change.kind,
            merchant: merchantName(change.merchantKey),
            expected: money(change.expectedMinor, own),
            ...(change.paidMinor === null ? {} : { paid: money(change.paidMinor, own) }),
            ...(change.previousMinor === null ? {} : { before: money(change.previousMinor, own) }),
          };
        }),
      // As of today whatever the month asked.
      bills: series
        .filter((bill) => bill.expectedAmountMinor < 0 && !hidden.has(bill.accountId))
        .sort((a, b) => a.nextExpectedDate.localeCompare(b.nextExpectedDate))
        .slice(0, MAX_BILLS)
        .map((bill) => ({
          merchant: merchantName(bill.merchantKey),
          expected: money(
            0 - bill.expectedAmountMinor,
            base.currencies.get(bill.accountId) ?? currency,
          ),
          date: bill.nextExpectedDate,
          late: bill.nextExpectedDate < today,
        })),
      netWorth: {
        asOf: netWorth.asOfDate,
        netWorth: amount(netWorth.netWorthMinor),
        assets: amount(netWorth.assetsMinor),
        liabilities: amount(netWorth.liabilitiesMinor),
        netLiquidity: amount(netWorth.netLiquidityMinor),
        excludedCurrencies: netWorth.excludedCurrencies,
        accounts: netWorth.accounts
          .filter((line) => !hidden.has(line.accountId))
          .map((line) => ({
            name: base.accountNames.get(line.accountId) ?? null,
            type: line.type,
            balance: money(line.balanceMinor, line.currency),
            includedInTotal: line.includedInTotal,
          })),
      },
      accounts,
    }),
  );
};

const readDate = (args: Args, key: string): string | undefined => {
  const date = optionalString(args, key, 10);
  if (date !== undefined && !isValidLocalDate(date)) {
    throw new Error(`${key} must be a valid YYYY-MM-DD date`);
  }
  return date;
};

const size = (value: object): number =>
  new TextEncoder().encode(JSON.stringify(value, null, 2)).length;

const listTransactions = async (repository: AppRepository, args: Args) => {
  const offset = boundedInteger(args, "offset", 0, 0, Number.MAX_SAFE_INTEGER);
  const limit = boundedInteger(args, "limit", DEFAULT_PAGE, 1, MAX_PAGE);
  const merchantQuery = optionalString(args, "merchant", 100)?.trim().toLowerCase();
  const categoryId = optionalString(args, "categoryId", 200);
  const dateFrom = readDate(args, "from");
  const dateTo = readDate(args, "to");
  const base = await loadBase(repository);
  const accountIds = base.visibleAccounts.map((account) => account.id);
  const found =
    accountIds.length === 0
      ? []
      : await repository.listFinanceTransactions({
          accountIds,
          dateFrom,
          dateTo,
          categoryIds: categoryId ? [categoryId] : undefined,
          uncategorizedOnly: args.toCategorize === true,
          includeTransfers: true,
        });
  // A transfer's description names people and accounts, not a merchant.
  const merchant = (row: (typeof found)[number]): string | null => {
    if (row.merchantDisplay) return scrub(row.merchantDisplay);
    return row.isTransfer ? null : merchantName(row.merchantKey);
  };
  // Matched here against the merchant name alone: the repository search also reads statement text.
  const matching = found
    .filter((row) => !merchantQuery || merchant(row)?.toLowerCase().includes(merchantQuery))
    .sort((a, b) => b.postedDate.localeCompare(a.postedDate) || b.id.localeCompare(a.id));

  const transactions = await Promise.all(
    matching.slice(offset, offset + limit).map(async (row) => {
      const splits = row.hasSplits ? await repository.listFinanceTransactionSplits(row.id) : [];
      return {
        id: row.id,
        date: row.postedDate,
        merchant: merchant(row),
        account: base.accountNames.get(row.accountId) ?? null,
        amount: money(row.amountMinor, row.currency),
        categoryId: row.categoryId,
        category: row.categoryId ? (base.categoryNames.get(row.categoryId) ?? null) : null,
        ...(row.pending ? { pending: true } : {}),
        ...(row.isTransfer ? { transfer: true } : {}),
        // Left out of the figures of get_finance: adding the list up must skip them too.
        ...(row.excludedFromBudget ? { excludedFromBudget: true } : {}),
        ...(row.excludedFromReports ? { excludedFromReports: true } : {}),
        ...(splits.length > 0
          ? {
              splits: splits.map((split) => ({
                amount: money(split.amountMinor, row.currency),
                categoryId: split.categoryId,
              })),
            }
          : {}),
        updatedAt: row.updatedAt,
      };
    }),
  );
  const answer = (page: typeof transactions) => {
    const next = offset + page.length;
    return {
      total: matching.length,
      returned: page.length,
      offset,
      nextOffset: page.length > 0 && next < matching.length ? next : null,
      hiddenAccountsLeftOut: base.hasHidden,
      categories: base.categories
        .filter((category) => !category.archived)
        .map((category) => ({ id: category.id, name: category.name, kind: category.kind })),
      transactions: page,
    };
  };
  // A shorter page, not a cut one: nextOffset has to stay right.
  let page = transactions;
  while (page.length > 1 && size(answer(page)) > MAX_ANSWER_BYTES) {
    page = page.slice(0, Math.floor(page.length / 2));
  }
  return textResult(capAnswer(answer(page)));
};

export const callFinanceTool = (
  repository: AppRepository,
  name: string,
  args: Args,
  access: BridgeAccess,
): Promise<unknown> | null => {
  const tool = FINANCE_TOOLS.find((candidate) => candidate.name === name);
  if (!tool || "scope" in tool.requires || !("section" in tool.requires)) return null;
  // Listing a tool is not the check: a client may call one it was never shown.
  if (!access.sections.includes(tool.requires.section)) {
    return Promise.reject(new Error("This client may not read finance."));
  }
  return name === "get_finance" ? getFinance(repository, args) : listTransactions(repository, args);
};
