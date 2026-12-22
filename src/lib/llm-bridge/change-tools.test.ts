import { beforeEach, describe, expect, it } from "vitest";
import { MAX_RUNS_PER_DAY } from "./change-tools";
import { getTodayDate } from "../date";
import { MemoryRepository } from "../storage/memory-repository";
import { seedTestClient, TEST_CLIENT_ID } from "./test-client";
import { type BridgeAccess, callBridgeTool } from "./tools";

const access: BridgeAccess = {
  clientId: TEST_CLIENT_ID,
  scopes: ["capture", "organize", "tasks"],
  sections: ["names", "tasks"],
  decide: () => ({ kind: "apply", report: false }),
};

const parse = (outcome: { result: unknown }) =>
  JSON.parse((outcome.result as { content: { text: string }[] }).content[0].text);
const isError = (outcome: { result: unknown }) =>
  (outcome.result as { isError?: boolean }).isError === true;

describe("changing tasks through the bridge", () => {
  let repository: MemoryRepository;
  let runId: string;
  const call = (name: string, args: unknown = {}, as: BridgeAccess = access) =>
    callBridgeTool(repository, name, args, as);

  const task = async (title: string, bucket: "inbox" | "next_action" = "next_action") =>
    repository.createTask({ title, bucket });

  const change = (
    target: { id: string; updatedAt: string },
    spec: Record<string, unknown>,
    key = `${target.id}:${String(spec.type)}`,
  ) => ({
    idempotencyKey: key,
    taskId: target.id,
    expectedUpdatedAt: target.updatedAt,
    reason: "Demandé",
    change: spec,
  });

  const apply = async (changes: unknown[], as: BridgeAccess = access) =>
    parse(await call("change_tasks", { runId, changes }, as)).outcomes;

  beforeEach(async () => {
    repository = new MemoryRepository();
    await repository.initialize();
    await seedTestClient(repository);
    runId = parse(await call("start_run", { kind: "evening" })).runId;
  });

  it("completes a task, counts it that day, and undoes it", async () => {
    const target = await task("Appeler");

    const [outcome] = await apply([change(target, { type: "complete" })]);
    expect(outcome).toMatchObject({ status: "applied", task: { status: "completed" } });
    expect((await repository.computeDailyTaskStats(getTodayDate())).tasksCompleted).toBe(1);

    const listed = parse(await call("list_run_actions", { runId }));
    expect(listed.actions[0]).toMatchObject({ title: "Appeler", undoable: true });

    const undone = parse(await call("undo_run_actions", { runId }));
    expect(undone.results).toEqual([{ actionId: outcome.actionId, status: "undone" }]);
    expect((await repository.computeDailyTaskStats(getTodayDate())).tasksCompleted).toBe(0);
  });

  it("clarifies an Inbox item and schedules a task", async () => {
    const captured = await task("Trier", "inbox");
    const other = await task("Planifier");

    const [clarified, scheduled] = await apply([
      change(captured, { type: "clarify", bucket: "next_action" }),
      change(other, { type: "schedule", scheduledDate: "2027-01-05" }),
    ]);

    expect(clarified.task.bucket).toBe("next_action");
    expect(scheduled.task.scheduledFor).toMatch(/^2027-01-05/);
  });

  it("answers stale for a task changed since it was read", async () => {
    const target = await task("Ancien");
    await repository.saveTask({ ...target, title: "Nouveau" });

    // Read before the edit: an older version than the stored one.
    const read = { id: target.id, updatedAt: "2026-01-01T00:00:00.000Z" };
    const [outcome] = await apply([change(read, { type: "complete" })]);

    expect(outcome).toMatchObject({ status: "stale", current: { title: "Nouveau" } });
  });

  it("does not repeat a change, and each item fails alone", async () => {
    const target = await task("Un");

    const first = await apply([change(target, { type: "complete" }, "k1")]);
    const again = await apply([
      change(target, { type: "complete" }, "k1"),
      change(await task("Deux"), { type: "clarify" }),
      change(await task("Trois"), { type: "complete", bucket: "next_action" }),
      change(await task("Quatre"), { type: "cancel" }),
    ]);

    expect(first[0].status).toBe("applied");
    expect(again.map((outcome: { status: string }) => outcome.status)).toEqual([
      "duplicate",
      "invalid",
      "invalid",
      "proposed",
    ]);
  });

  it("never changes or lists a hidden task", async () => {
    await repository.saveContext({
      id: "context:personal",
      name: "Personal",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    const target = await repository.createTask({
      title: "SENTINEL",
      bucket: "next_action",
      contextIds: ["context:personal"],
    });
    await repository.updateSettings((current) => ({
      ...current,
      llmBridgeExcludedContextIds: ["context:personal"],
    }));

    const outcomes = await apply([change(target, { type: "complete" })]);

    expect(outcomes[0]).toMatchObject({ status: "invalid", reason: "task not found" });
    expect(JSON.stringify(outcomes)).not.toContain("SENTINEL");
  });

  it("refuses another client's run, a paused assistant and too many runs", async () => {
    await seedTestClient(repository, "interactive", ["tasks"], "assistant-client:other");
    const other = { ...access, clientId: "assistant-client:other" };
    expect(isError(await call("list_run_actions", { runId }, other))).toBe(true);
    expect(isError(await call("undo_run_actions", { runId }, other))).toBe(true);
    expect(isError(await call("change_tasks", { runId, changes: [{}] }, other))).toBe(true);

    for (let index = 1; index < MAX_RUNS_PER_DAY; index += 1) {
      expect(isError(await call("start_run", { kind: "morning" }))).toBe(false);
    }
    expect(isError(await call("start_run", { kind: "morning" }))).toBe(true);

    await repository.updateSettings((current) => ({ ...current, assistantPaused: true }));
    expect(isError(await call("undo_run_actions", { runId }))).toBe(true);
    const [outcome] = await apply([change(await task("x"), { type: "complete" })]);
    expect(outcome).toMatchObject({ status: "suppressed" });
  });

  it("gives no change tool to a client without the tasks scope", async () => {
    const outcome = await call("start_run", { kind: "evening" }, { ...access, scopes: [] });
    expect(isError(outcome)).toBe(true);
  });

  it("turns a wide request into proposals", async () => {
    const targets = [];
    for (let index = 0; index < 6; index += 1) targets.push(await task(`t${index}`));

    const outcomes = await apply(targets.map((target) => change(target, { type: "complete" })));

    expect(new Set(outcomes.map((outcome: { status: string }) => outcome.status))).toEqual(
      new Set(["proposed"]),
    );
  });

  it("adds more Inbox tasks than one run holds", async () => {
    const tasks = Array.from({ length: 50 }, (_, index) => ({ title: `capture ${index}` }));

    const answer = parse(await call("add_tasks", { tasks }));

    expect(answer).toMatchObject({ created: 50, failed: 0 });
  });

  it("promotes a change dated today at once, and undoes it whole", async () => {
    const target = await task("Aujourd'hui");

    const [outcome] = await apply([
      change(target, { type: "schedule", scheduledDate: getTodayDate() }),
    ]);

    expect(outcome.task).toMatchObject({ bucket: "next_action", scheduledFor: null });
    expect(outcome.updatedAt).toBe((await repository.listTasks())[0].updatedAt);
    const undone = parse(await call("undo_run_actions", { runId }));
    expect(undone.results).toEqual([{ actionId: outcome.actionId, status: "undone" }]);

    const added = parse(
      await call("add_tasks", {
        runId,
        tasks: [{ title: "Dû", bucket: "scheduled", scheduledDate: getTodayDate() }],
      }),
    );
    expect(added.outcomes[0].bucket).toBe("next_action");
    expect(parse(await call("undo_run_actions", { runId })).results[0].status).toBe("undone");
    expect((await repository.listTasks()).map((item) => item.title)).toEqual(["Aujourd'hui"]);
  });

  it("refuses a key used for another change", async () => {
    const first = await task("Premier");
    const second = await task("Second");

    await apply([change(first, { type: "complete" }, "1")]);
    const [other] = await apply([change(second, { type: "complete" }, "1")]);
    const [different] = await apply([change(first, { type: "cancel" }, "1")]);

    expect(other).toMatchObject({ status: "invalid" });
    expect(other.reason).toContain("another change");
    expect(different.status).toBe("invalid");
    expect((await repository.listTasks()).map((item) => item.title)).toContain("Second");
  });

  it("keeps a date only on the lists that have one", async () => {
    const dated = await task("Daté");
    const [scheduled] = await apply([
      change(dated, { type: "schedule", scheduledDate: "2027-01-05" }),
    ]);

    const [moved] = await apply([
      change(
        { id: dated.id, updatedAt: scheduled.updatedAt },
        { type: "move", bucket: "next_action" },
        "move",
      ),
    ]);
    const [refused] = await apply([
      change(await task("Trier", "inbox"), {
        type: "clarify",
        bucket: "someday_maybe",
        scheduledDate: "2027-01-05",
      }),
    ]);

    expect(moved.task).toMatchObject({ bucket: "next_action", scheduledFor: null });
    expect(refused.status).toBe("invalid");
  });

  it("says when the day is full without opening more runs", async () => {
    const titles = (from: number) =>
      Array.from({ length: 50 }, (_, index) => ({
        title: `Liste ${from + index}`,
        bucket: "next_action",
      }));
    await call("add_tasks", { tasks: titles(0) });
    await call("add_tasks", { tasks: titles(50) });
    const runs = (await repository.listAssistantRuns()).length;

    const over = parse(await call("add_tasks", { tasks: titles(100) }));

    expect(over.created).toBe(0);
    expect(over.outcomes[0].error).toContain("tomorrow");
    expect((await repository.listAssistantRuns()).length).toBe(runs + 1);
  });

  it("keeps long client ids apart, and reports a save whose run would not close", async () => {
    repository.finishAssistantRun = () => Promise.reject(new Error("locked"));
    const prefix = "x".repeat(198);

    const added = parse(
      await call("add_tasks", {
        tasks: [
          { title: "A", clientId: `${prefix}a` },
          { title: "B", clientId: `${prefix}b` },
        ],
      }),
    );

    expect(added.created).toBe(2);
  });

  it("makes a project again after it was undone, when asked in a conversation", async () => {
    const made = parse(await call("create_project", { runId, title: "Projet" }));
    expect(made.created).toBe(true);
    await call("undo_run_actions", { runId });

    const again = parse(await call("create_project", { runId, title: "Projet" }));

    expect(again.created).toBe(true);
    expect((await repository.listProjects()).map((project) => project.title)).toEqual(["Projet"]);
  });

  it("only proposes a follow-up draft, and accepting adds it under the notes as they are", async () => {
    const waited = await repository.createTask({
      title: "Soumission",
      bucket: "waiting_for",
      notes: "Demandée lundi.",
    });
    const item = change(waited, { type: "draft_follow_up", message: "Bonjour, où en est-on ?" });
    const stored = async () =>
      (await repository.listTasks({})).find((candidate) => candidate.id === waited.id);

    const [outcome] = await apply([item]);
    expect(outcome.status).toBe("proposed");
    expect((await stored())?.notes).toBe("Demandée lundi.");
    const [again] = await apply([item]);
    expect(again.status).toBe("duplicate");

    // A line you add afterwards is not lost on accepting.
    const current = await stored();
    const edited = await repository.saveTask({
      ...(current as NonNullable<typeof current>),
      notes: "Demandée lundi.\nRappelé mardi.",
    });
    await repository.decideAssistantAction(String(outcome.actionId), "accept", {
      expectedUpdatedAt: edited.updatedAt,
    });
    expect((await stored())?.notes).toMatch(
      /^Demandée lundi\.\nRappelé mardi\.\n\nRelance à envoyer \(brouillon du \d{4}-\d{2}-\d{2}\) :\nBonjour, où en est-on \?$/,
    );

    const after = await stored();
    const [second] = await apply([
      change(
        after as NonNullable<typeof after>,
        { type: "draft_follow_up", message: "Encore ?" },
        "second-draft",
      ),
    ]);
    expect(second.status).toBe("invalid");
  });

  it("refuses a follow-up draft for a task that is not waiting", async () => {
    const target = await task("Autre");
    const [outcome] = await apply([
      change(target, { type: "draft_follow_up", message: "Bonjour" }),
    ]);
    expect(outcome.status).toBe("invalid");
  });
});
