// @vitest-environment node
import { getTodayDate } from "../date";
import { MemoryRepository } from "../storage/memory-repository";
import { seedTestClient, TEST_CLIENT_ID } from "./test-client";
import { type BridgeAccess, callBridgeTool, toolsFor } from "./tools";

const access: BridgeAccess = {
  clientId: TEST_CLIENT_ID,
  scopes: ["tasks", "finance"],
  sections: ["tasks", "finance_transactions"],
  decide: () => ({ kind: "apply", report: false }),
};

const text = (outcome: { result: unknown }) =>
  (outcome.result as { content: { text: string }[] }).content[0].text;

describe("changing finances through the bridge", () => {
  let repository: MemoryRepository;
  const today = getTodayDate();
  const month = today.slice(0, 7);
  const call = async (name: string, args: unknown, as: BridgeAccess = access) =>
    text(await callBridgeTool(repository, name, args, as));

  beforeEach(async () => {
    repository = new MemoryRepository();
    await repository.initialize();
    await seedTestClient(repository);
    await repository.updateSettings((current) => ({ ...current, financeEnabled: true }));
    const stamp = new Date().toISOString();
    await repository.saveFinanceCategory({
      id: "cat:food",
      name: "Épicerie",
      parentId: null,
      kind: "expense",
      archived: false,
      isSystem: false,
      defersToNextMonth: false,
      sortOrder: 0,
      createdAt: stamp,
      updatedAt: stamp,
    });
  });

  const change = async (runId: string, changes: unknown[], as: BridgeAccess = access) =>
    JSON.parse(await call("change_finance", { runId, changes }, as));
  const openRun = async (as: BridgeAccess = access) =>
    JSON.parse(await call("start_run", { kind: "evening" }, as)).runId as string;

  it("is listed only with the finance scope and transactions read", () => {
    const names = (given: BridgeAccess) => toolsFor(given).map((tool) => tool.name);

    expect(names(access)).toContain("change_finance");
    expect(names({ ...access, scopes: ["tasks"] })).not.toContain("change_finance");
    expect(names({ ...access, sections: ["finance_summary"] })).not.toContain("change_finance");
  });

  it("refuses a client that may not read transactions, listed or not", async () => {
    const runId = await openRun();

    const refused = await call(
      "change_finance",
      { runId, changes: [] },
      { ...access, sections: ["tasks"] },
    );

    expect(refused).toContain("may not change finances");
  });

  it("applies what it may, answers each change alone and sends no amount back", async () => {
    const runId = await openRun();
    const assign = (idempotencyKey: string, assignedMinor: unknown) => ({
      idempotencyKey,
      reason: "Demandé",
      change: { type: "assign_budget", month, categoryId: "cat:food", assignedMinor },
    });

    const result = await change(runId, [
      assign("a", 0.5),
      assign("b", 4_321),
      { idempotencyKey: "c", reason: "x", change: { type: "delete_account" } },
    ]);

    // Nothing to assign from: more than is there waits for you.
    expect(result.outcomes.map((outcome: { status: string }) => outcome.status)).toEqual([
      "invalid",
      "proposed",
      "invalid",
    ]);
    expect(JSON.stringify(result)).not.toContain("4321");
    const [waiting] = await repository.listAssistantActions({ status: ["proposed"] });
    expect(waiting.request).toMatchObject({ type: "assign_budget", assignedMinor: 4_321 });
  });
});
