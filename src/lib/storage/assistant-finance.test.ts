// @vitest-environment node
import type {
  AssistantClient,
  AssistantFinanceRequest,
  AssistantOutcome,
} from "../../domain/assistant/types";
import type { FinanceAccount, FinanceCategory, FinanceTransaction } from "../../domain/finance";
import { createNodeSqliteDatabase } from "../../test/mocks/node-sqlite-database";
import { addMonths, getTodayDate } from "../date";
import { MemoryRepository } from "./memory-repository";
import type { AppRepository } from "./repository";
import { TauriSqliteRepository } from "./tauri-sqlite-repository";

const fixtures = [
  {
    name: "memory",
    create: async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      const failJournal = () => {
        const store = (repository as unknown as { assistantStore: { saveAction: () => unknown } })
          .assistantStore;
        vi.spyOn(store, "saveAction").mockImplementationOnce(() => {
          throw new Error("journal failed");
        });
      };
      return { repository: repository as AppRepository, failJournal };
    },
  },
  {
    name: "SQLite",
    create: async () => {
      const db = createNodeSqliteDatabase();
      const repository = new TauriSqliteRepository("sqlite::memory:", async () => db);
      await repository.initialize();
      const failJournal = () => {
        const execute = db.execute.bind(db);
        vi.spyOn(db, "execute").mockImplementation(async (sql, values) => {
          if (sql.startsWith("INSERT INTO assistant_actions")) throw new Error("journal failed");
          return execute(sql, values);
        });
      };
      return { repository: repository as AppRepository, failJournal };
    },
  },
];

const today = getTodayDate();
const month = today.slice(0, 7);
const stamp = new Date().toISOString();

const account = (id: string, currency: string): FinanceAccount => ({
  id,
  name: id,
  institution: null,
  type: "checking",
  currency,
  ownerPersonId: null,
  ownership: "individual",
  onBudget: true,
  closed: false,
  openingBalanceMinor: 0,
  currentBalanceMinor: null,
  balanceAsOf: null,
  externalKey: id,
  notes: null,
  sortOrder: 0,
  createdAt: stamp,
  updatedAt: stamp,
});

const category = (id: string, kind: FinanceCategory["kind"] = "expense"): FinanceCategory => ({
  id,
  name: id,
  parentId: null,
  kind,
  archived: false,
  isSystem: false,
  defersToNextMonth: false,
  sortOrder: 0,
  createdAt: stamp,
  updatedAt: stamp,
});

const transaction = (
  id: string,
  amountMinor: number,
  overrides: Partial<FinanceTransaction> = {},
): FinanceTransaction => ({
  id,
  accountId: "account:a",
  postedDate: today,
  amountMinor,
  currency: "CAD",
  descriptionRaw: "raw",
  descriptionOriginal: null,
  merchantKey: "MARCHE TEST",
  merchantDisplay: "Marché test",
  categoryId: "fincat:non-categorise",
  categorySource: "default",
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
  sourceRowJson: "{}",
  createdAt: stamp,
  updatedAt: stamp,
  ...overrides,
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe.each(fixtures)("$name assistant budget changes", ({ create }) => {
  const setup = async (preset: AssistantClient["preset"] = "interactive", currency = "CAD") => {
    const { repository, failJournal } = await create();
    await repository.updateSettings((current) => ({
      ...current,
      financeEnabled: true,
      financeBaseCurrency: currency,
    }));
    await repository.saveFinanceAccount(account("account:a", currency));
    await repository.saveFinanceAccount(account("account:b", currency));
    for (const id of ["cat:food", "cat:fun"]) await repository.saveFinanceCategory(category(id));
    await repository.saveFinanceCategory(category("cat:pay", "income"));
    const save = (row: FinanceTransaction) =>
      repository.saveFinanceTransaction({ ...row, currency });
    await save(transaction("txn:pay", 1_000_000, { categoryId: "cat:pay", merchantKey: "PAIE" }));
    await save(transaction("txn:a", -2_500));
    await repository.saveAssistantClient({
      id: "client:a",
      name: "client",
      preset,
      tokenHash: "hash",
      scopes: ["finance"],
      readSections: ["finance_transactions"],
      createdAt: stamp,
      lastUsedAt: null,
      revokedAt: null,
    });
    let run = await repository.startAssistantRun({
      clientId: "client:a",
      kind: "adhoc",
      scopeKey: today,
    });
    let keys = 0;
    const submit = (request: AssistantFinanceRequest, key?: string) => {
      keys += 1;
      return repository.submitAssistantAction({
        runId: run.id,
        clientId: "client:a",
        idempotencyKey: key ?? `key-${keys}`,
        reason: "because",
        request,
      });
    };
    const txn = async (id: string) =>
      (await repository.getFinanceTransaction(id)) as FinanceTransaction;
    const assigned = async () => {
      const state = await repository.computeFinanceBudgetState(month, currency);
      return {
        readyToAssign: state.readyToAssignMinor,
        food: state.categories.find((item) => item.categoryId === "cat:food")?.assignedMinor ?? 0,
        fun: state.categories.find((item) => item.categoryId === "cat:fun")?.assignedMinor ?? 0,
      };
    };
    const newRun = async () => {
      await repository.finishAssistantRun(run.id, "completed", "");
      run = await repository.startAssistantRun({
        clientId: "client:a",
        kind: "adhoc",
        scopeKey: today,
      });
    };
    return { repository, failJournal, submit, txn, assigned, save, newRun };
  };

  const actionId = (outcome: AssistantOutcome): string => {
    if (!("actionId" in outcome)) throw new Error(`no action: ${JSON.stringify(outcome)}`);
    return outcome.actionId;
  };
  const categorize = (transactionId: string, categoryId = "cat:food"): AssistantFinanceRequest => ({
    type: "categorize_transaction",
    transactionId,
    categoryId,
  });
  const assign = (assignedMinor: number, categoryId = "cat:food"): AssistantFinanceRequest => ({
    type: "assign_budget",
    monthKey: month,
    categoryId,
    assignedMinor,
  });

  it("applies a category as its own, teaching nothing, once however often asked", async () => {
    const { repository, submit, txn } = await setup();

    const applied = await submit(categorize("txn:a"), "same");
    const again = await submit(categorize("txn:a"), "same");

    expect([applied.status, again.status]).toEqual(["applied", "duplicate"]);
    expect(await txn("txn:a")).toMatchObject({ categoryId: "cat:food", categorySource: "ai" });
    expect(await repository.listFinanceMerchantMemory()).toEqual([]);
    expect(await repository.listAssistantActions()).toHaveLength(1);

    await repository.undoAssistantActions([actionId(applied)]);
    expect(await txn("txn:a")).toMatchObject({
      categoryId: "fincat:non-categorise",
      categorySource: "default",
    });
  });

  it("only proposes over a category you chose, learns when you accept, and undoes both", async () => {
    const { repository, submit, txn } = await setup();
    await repository.setFinanceTransactionCategory({
      transactionId: "txn:a",
      categoryId: "cat:fun",
      scope: "this",
    });
    const memory = await repository.listFinanceMerchantMemory();

    const proposed = await submit(categorize("txn:a"));
    expect(proposed.status).toBe("proposed");
    expect(await txn("txn:a")).toMatchObject({ categoryId: "cat:fun", categorySource: "user" });

    await repository.decideAssistantAction(actionId(proposed), "accept");
    expect(await txn("txn:a")).toMatchObject({ categoryId: "cat:food", categorySource: "user" });
    expect(await repository.listFinanceMerchantMemory()).toMatchObject([
      { categoryId: "cat:food" },
    ]);

    expect(await repository.undoAssistantActions([actionId(proposed)])).toMatchObject([
      { status: "undone" },
    ]);
    expect(await txn("txn:a")).toMatchObject({ categoryId: "cat:fun", categorySource: "user" });
    expect(await repository.listFinanceMerchantMemory()).toEqual(memory);
  });

  it("closes the waiting suggestion, and never repeats a refused pair", async () => {
    const { repository, submit, save } = await setup();
    const suggestion = (id: string, transactionId: string) => ({
      id,
      transactionId,
      merchantKey: "MARCHE TEST",
      suggestedCategoryId: "cat:food",
      confidence: 0.6,
      origin: "seed" as const,
      rationale: null,
      model: null,
      promptVersion: null,
      status: "pending" as const,
      decidedAt: null,
      createdAt: stamp,
    });
    await save(transaction("txn:b", -900));
    await repository.saveFinanceCategorySuggestions([suggestion("sug:a", "txn:a")]);

    await submit(categorize("txn:a"));
    expect(await repository.listFinanceCategorySuggestions("pending")).toEqual([]);

    await repository.saveFinanceCategorySuggestions([suggestion("sug:b", "txn:b")]);
    await repository.decideFinanceCategorySuggestion("sug:b", { status: "dismissed" });
    expect(await submit(categorize("txn:b"))).toEqual({
      status: "suppressed",
      reason: "recently_dismissed",
    });
  });

  it("counts one merchant and category as one change, up to fifty transactions", async () => {
    const { submit, save } = await setup();
    const statuses: string[] = [];
    for (let index = 0; index < 51; index += 1) {
      await save(transaction(`txn:n${index}`, -100 - index));
      statuses.push((await submit(categorize(`txn:n${index}`))).status);
    }

    expect(statuses.slice(0, 50)).toEqual(Array(50).fill("applied"));
    expect(statuses[50]).toBe("proposed");
  });

  it("holds the merchant limit over the day, whatever the run", async () => {
    const { submit, save, newRun } = await setup();
    for (let index = 0; index < 50; index += 1) {
      await save(transaction(`txn:n${index}`, -100 - index));
      await submit(categorize(`txn:n${index}`));
    }
    await save(transaction("txn:more", -900));
    await newRun();

    expect((await submit(categorize("txn:more"))).status).toBe("proposed");
  });

  it("proposes a category that would leave less than nothing to assign", async () => {
    const { submit, txn, save } = await setup();
    await save(
      transaction("txn:in", 2_000_000, { categoryId: "cat:pay", merchantKey: "AUTRE PAIE" }),
    );
    await submit(assign(2_500_000));

    expect((await submit(categorize("txn:in"))).status).toBe("proposed");
    expect((await txn("txn:in")).categoryId).toBe("cat:pay");
  });

  it("proposes an assignment in a past month that the current one cannot bear", async () => {
    const { repository, submit, save } = await setup();
    const earlier = addMonths(month, -1);
    await save(
      transaction("txn:old", 10_000, {
        categoryId: "cat:pay",
        merchantKey: "PAIE",
        postedDate: `${earlier}-02`,
      }),
    );
    await repository.setFinanceBudgetAssignment(month, "cat:fun", 1_000_000);

    const outcome = await submit({
      type: "assign_budget",
      monthKey: earlier,
      categoryId: "cat:food",
      assignedMinor: 15_000,
    });

    expect(outcome.status).toBe("proposed");
  });

  it("keeps a category a rule chose unless you accept another", async () => {
    const { submit, txn, save } = await setup();
    await save(transaction("txn:r", -700, { categoryId: "cat:fun", categorySource: "rule" }));

    expect((await submit(categorize("txn:r"))).status).toBe("proposed");
    expect((await txn("txn:r")).categoryId).toBe("cat:fun");
  });

  it("asks again when the amount a cover would move has changed", async () => {
    const { repository, submit, assigned, save } = await setup("loop");
    await repository.setFinanceBudgetAssignment(month, "cat:fun", 5_000);
    await save(transaction("txn:food", -1_200, { categoryId: "cat:food" }));
    const request: AssistantFinanceRequest = {
      type: "cover_overspending",
      monthKey: month,
      fromCategoryId: "cat:fun",
      toCategoryId: "cat:food",
    };
    const proposed = await submit(request, "cover");
    expect(proposed.status).toBe("proposed");
    expect((await submit(request, "cover")).status).toBe("duplicate");
    await save(transaction("txn:food2", -300, { categoryId: "cat:food" }));

    expect(await repository.decideAssistantAction(actionId(proposed), "accept")).toEqual({
      status: "invalid",
      reason: "the amount changed",
    });
    expect((await assigned()).food).toBe(0);
    expect((await repository.listAssistantActions())[0].request).toMatchObject({
      quotedMinor: 1_500,
    });
    expect((await repository.decideAssistantAction(actionId(proposed), "accept")).status).toBe(
      "applied",
    );
    expect((await assigned()).food).toBe(1_500);
  });

  it("undoes one of two accepted categories of a merchant, leaving what was learned", async () => {
    const { repository, submit, txn, save } = await setup("loop");
    await save(transaction("txn:b", -900));
    const ids = [
      actionId(await submit(categorize("txn:a"))),
      actionId(await submit(categorize("txn:b"))),
    ];
    for (const id of ids) await repository.decideAssistantAction(id, "accept");
    const memory = await repository.listFinanceMerchantMemory();

    expect(await repository.undoAssistantActions([ids[0]])).toMatchObject([{ status: "undone" }]);
    expect((await txn("txn:a")).categoryId).toBe("fincat:non-categorise");
    expect(await repository.listFinanceMerchantMemory()).toEqual(memory);
  });

  it("does not put back a category you archived since", async () => {
    const { repository, submit, txn, save } = await setup();
    await save(transaction("txn:o", -700, { categoryId: "cat:fun" }));
    const applied = await submit(categorize("txn:o"));
    await repository.saveFinanceCategory({ ...category("cat:fun"), archived: true });

    expect(await repository.undoAssistantActions([actionId(applied)])).toMatchObject([
      { status: "conflict" },
    ]);
    expect((await txn("txn:o")).categoryId).toBe("cat:food");
  });

  it("does not hold a refusal that only said you had done it", async () => {
    const { repository, submit, save } = await setup("loop");
    await save(transaction("txn:b", -900));
    const first = await submit(categorize("txn:a"));
    await repository.decideAssistantAction(actionId(first), "dismiss", {
      decisionReason: "already_done",
    });

    expect((await submit(categorize("txn:b"))).status).toBe("proposed");
  });

  it("says nothing about what was refused in a hidden account", async () => {
    const { repository, submit } = await setup("loop");
    const first = await submit(categorize("txn:a"));
    await repository.decideAssistantAction(actionId(first), "dismiss");
    await repository.updateSettings((current) => ({
      ...current,
      assistantHiddenFinanceAccountIds: ["account:a"],
    }));

    expect(await submit(categorize("txn:a"))).toEqual({
      status: "invalid",
      reason: "transaction not found",
    });
  });

  it("leaves a hidden account alone", async () => {
    const { repository, submit, txn } = await setup();
    await repository.updateSettings((current) => ({
      ...current,
      assistantHiddenFinanceAccountIds: ["account:a"],
    }));

    expect(await submit(categorize("txn:a"))).toEqual({
      status: "invalid",
      reason: "transaction not found",
    });
    expect((await txn("txn:a")).categorySource).toBe("default");
  });

  // Minor units of a currency with no decimals, two and three.
  it.each(["JPY", "CAD", "KWD"])("assigns and undoes to the unit in %s", async (currency) => {
    const { repository, submit, assigned } = await setup("interactive", currency);
    await repository.setFinanceBudgetAssignment(month, "cat:food", 1_001);
    const before = await assigned();

    const applied = await submit(assign(4_003));
    const again = await submit(assign(4_003), "key-1");
    expect([applied.status, again.status]).toEqual(["applied", "duplicate"]);
    expect(await assigned()).toMatchObject({
      food: 4_003,
      readyToAssign: before.readyToAssign - 3_002,
    });

    await repository.undoAssistantActions([actionId(applied)]);
    expect(await assigned()).toEqual(before);
  });

  it("proposes what would assign more than there is, and refuses a closed month", async () => {
    const { repository, submit, assigned } = await setup();

    expect((await submit(assign(2_000_000))).status).toBe("proposed");
    expect((await assigned()).food).toBe(0);
    expect((await submit(assign(100, "cat:pay"))).status).toBe("invalid");

    await repository.setFinanceBudgetMonthClosed(month, true);
    expect(await submit(assign(100))).toEqual({
      status: "invalid",
      reason: "this month is closed",
    });
  });

  it("covers an overspent envelope, changing both, and undoes both", async () => {
    const { repository, submit, assigned, save } = await setup();
    await repository.setFinanceBudgetAssignment(month, "cat:fun", 5_000);
    await save(transaction("txn:food", -1_200, { categoryId: "cat:food" }));
    const before = await assigned();

    const applied = await submit({
      type: "cover_overspending",
      monthKey: month,
      fromCategoryId: "cat:fun",
      toCategoryId: "cat:food",
    });

    expect(applied.status).toBe("applied");
    expect(await assigned()).toMatchObject({ food: 1_200, fun: 3_800 });
    await repository.undoAssistantActions([actionId(applied)]);
    expect(await assigned()).toEqual(before);
  });

  it("only proposes rules, splits, transfers and bills, and undoes what you accept", async () => {
    const { repository, submit, txn, save } = await setup();
    await save(transaction("txn:out", -7_000, { merchantKey: "VIREMENT" }));
    await save(transaction("txn:in", 7_000, { merchantKey: "VIREMENT", accountId: "account:b" }));
    const requests: AssistantFinanceRequest[] = [
      { type: "add_finance_rule", merchant: "marche", categoryId: "cat:food" },
      {
        type: "split_transaction",
        transactionId: "txn:a",
        splits: [
          { amountMinor: -2_000, categoryId: "cat:food" },
          { amountMinor: -500, categoryId: "cat:fun" },
        ],
      },
      { type: "link_transfer", transactionId: "txn:out", otherTransactionId: "txn:in" },
      { type: "add_recurring_bill", transactionId: "txn:a", cadence: "monthly" },
    ];
    const ids: string[] = [];
    for (const request of requests) {
      const outcome = await submit(request);
      expect(outcome.status).toBe("proposed");
      ids.push(actionId(outcome));
    }
    expect(await repository.listFinanceRules()).toEqual([]);

    for (const id of ids) {
      expect((await repository.decideAssistantAction(id, "accept")).status).toBe("applied");
    }
    expect(await repository.listFinanceRules()).toMatchObject([
      { matcher: { descriptionContains: "marche" }, actions: { categoryId: "cat:food" } },
    ]);
    expect(await repository.listFinanceTransactionSplits("txn:a")).toHaveLength(2);
    expect(await txn("txn:out")).toMatchObject({ isTransfer: true });
    expect(await repository.listFinanceRecurringSeries()).toMatchObject([
      { merchantKey: "MARCHE TEST", cadence: "monthly", confirmedByUser: true },
    ]);

    const results = await repository.undoAssistantActions(ids);
    expect(results.map((result) => result.status)).toEqual(Array(4).fill("undone"));
    expect(await repository.listFinanceRules()).toEqual([]);
    expect(await repository.listFinanceTransactionSplits("txn:a")).toEqual([]);
    expect(await txn("txn:a")).toMatchObject({ hasSplits: false, categorySource: "default" });
    expect(await txn("txn:in")).toMatchObject({ isTransfer: false, transferGroupId: null });
    expect(await repository.listFinanceRecurringSeries()).toEqual([]);
  });

  it("saves neither the change nor its row when the journal fails", async () => {
    const { repository, submit, assigned, failJournal } = await setup();
    failJournal();

    await expect(submit(assign(300))).rejects.toThrow("journal failed");

    expect((await assigned()).food).toBe(0);
    expect(await repository.listAssistantActions()).toEqual([]);
  });

  it("does nothing once finance is off, nor on the work profile", async () => {
    const { repository, submit } = await setup();
    await repository.updateSettings((current) => ({ ...current, financeEnabled: false }));
    expect((await submit(categorize("txn:a"))).status).toBe("invalid");

    await repository.updateSettings((current) => ({
      ...current,
      financeEnabled: true,
      syncProfile: "work",
    }));
    expect((await submit(categorize("txn:a"))).status).toBe("denied");
  });
});
