import { beforeEach, describe, expect, it } from "vitest";
import { getMonthKey } from "../../domain/monthly-review";
import { getTodayDate } from "../date";
import { MemoryRepository } from "../storage/memory-repository";
import { type BridgeAccess, callBridgeTool } from "./tools";

const access: BridgeAccess = {
  scopes: [],
  sections: ["finance_summary", "finance_transactions"],
  decide: () => ({ kind: "propose" }),
};

const text = (outcome: { result: unknown }) =>
  (outcome.result as { content: { text: string }[] }).content[0].text;
const parse = (outcome: { result: unknown }) => JSON.parse(text(outcome));

describe("finance reads", () => {
  let repository: MemoryRepository;
  const today = getTodayDate();
  const call = (name: string, args: unknown = {}, as: BridgeAccess = access) =>
    callBridgeTool(repository, name, args, as);

  const account = (id: string, name: string, externalKey: string) => ({
    id,
    name,
    institution: null,
    type: "checking" as const,
    currency: "CAD",
    ownerPersonId: null,
    ownership: "individual" as const,
    onBudget: true,
    closed: false,
    openingBalanceMinor: 100_000,
    currentBalanceMinor: null,
    balanceAsOf: null,
    externalKey,
    notes: null,
    sortOrder: 0,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  const transaction = (id: string, accountId: string, merchant: string, amountMinor: number) => ({
    id,
    accountId,
    postedDate: today,
    amountMinor,
    currency: "CAD",
    descriptionRaw: "SENTINEL-statement 4444555566667777",
    descriptionOriginal: null,
    merchantKey: merchant.toLowerCase(),
    merchantDisplay: merchant,
    categoryId: null,
    categorySource: "default" as const,
    categoryConfidence: null,
    categorizedAt: null,
    personId: null,
    notes: null,
    labelsJson: null,
    pending: false,
    isTransfer: false,
    transferGroupId: null,
    excludedFromBudget: false,
    excludedFromReports: false,
    hasSplits: false,
    importBatchId: null,
    dedupeHash: `hash-${id}`,
    sourceRowJson: '{"SENTINEL":"row"}',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  beforeEach(async () => {
    repository = new MemoryRepository();
    await repository.initialize();
    await repository.updateSettings((current) => ({ ...current, financeEnabled: true }));
    await repository.saveFinanceAccount(account("account:a", "Courant 123456", "SENTINEL-key"));
    await repository.saveFinanceAccount(account("account:b", "SENTINEL-conjoint", "key-b"));
    await repository.saveFinanceTransaction(
      transaction("txn:a", "account:a", "Epicerie 99887766", -2_500),
    );
    await repository.saveFinanceTransaction(
      transaction("txn:b", "account:b", "SENTINEL-boutique", -1_000),
    );
    await repository.updateSettings((current) => ({
      ...current,
      assistantHiddenFinanceAccountIds: ["account:b"],
    }));
  });

  it("gives the screens' figures, in minor units and as text", async () => {
    const month = getMonthKey(today);
    const finance = parse(await call("get_finance"));
    const budget = await repository.computeFinanceBudgetState(month, "CAD");
    const flow = await repository.computeFinanceCashFlow(month);
    const netWorth = await repository.computeFinanceNetWorth(today);

    expect(finance.readyToAssign.minor).toBe(budget.readyToAssignMinor);
    expect(finance.cashFlow.expense.minor).toBe(flow.expenseMinor);
    expect(finance.netWorth.netWorth.minor).toBe(netWorth.netWorthMinor);
    expect(finance.cashFlow.expense.text).toContain("$");
    expect(finance.totalsIncludeHiddenAccounts).toBe(true);
  });

  it("never names a hidden account, a number, a key or statement text", async () => {
    for (const name of ["get_finance", "list_finance_transactions"]) {
      const answer = text(await call(name));
      expect(answer, name).not.toContain("SENTINEL");
      expect(answer, name).not.toMatch(/123456|99887766|4444555566667777/);
    }
    const list = parse(await call("list_finance_transactions"));
    expect(list.transactions.map((row: { id: string }) => row.id)).toEqual(["txn:a"]);
    expect(list.hiddenAccountsLeftOut).toBe(true);
  });

  it("filters by merchant name only, not by statement text", async () => {
    expect(parse(await call("list_finance_transactions", { merchant: "epicerie" })).total).toBe(1);
    expect(parse(await call("list_finance_transactions", { merchant: "statement" })).total).toBe(0);
  });

  it("answers nothing without the section or with finance off", async () => {
    const without = { ...access, sections: ["finance_summary" as const] };
    const refused = text(await call("list_finance_transactions", {}, without));
    expect(refused).toContain("may not read finance");

    await repository.updateSettings((current) => ({ ...current, financeEnabled: false }));
    expect(text(await call("get_finance"))).toContain("turned off");
  });

  it("sends no transfer description, and gives a bill its account's currency", async () => {
    await repository.saveFinanceAccount({
      ...account("account:us", "US", "key-us"),
      currency: "USD",
    });
    await repository.saveFinanceTransaction({
      ...transaction("txn:t", "account:a", "x", -500),
      merchantDisplay: null,
      merchantKey: "VIREMENT SENTINEL-PERSONNE",
      isTransfer: true,
    });
    await repository.saveFinanceRecurringSeries({
      id: "series:us",
      merchantKey: "ABONNEMENT 123456789",
      accountId: "account:us",
      categoryId: null,
      cadence: "monthly",
      expectedAmountMinor: -900,
      amountToleranceMinor: 0,
      dayOfMonth: 1,
      lastSeenDate: today,
      nextExpectedDate: today,
      occurrenceCount: 3,
      status: "active",
      confirmedByUser: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const list = await call("list_finance_transactions");
    const finance = parse(await call("get_finance"));

    expect(text(list)).not.toContain("SENTINEL");
    expect(finance.bills[0].expected.currency).toBe("USD");
    expect(finance.bills[0].merchant).not.toContain("123456789");
  });
});
