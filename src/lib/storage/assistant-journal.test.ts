// @vitest-environment node
import type {
  AssistantClient,
  AssistantOutcome,
  AssistantRequest,
} from "../../domain/assistant/types";
import type { Task } from "../../domain/types";
import { createNodeSqliteDatabase } from "../../test/mocks/node-sqlite-database";
import { getTodayDate } from "../date";
import { getTableRegistration } from "../sync/registry";
import { MemoryRepository } from "./memory-repository";
import type { AppRepository } from "./repository";
import { TauriSqliteRepository } from "./tauri-sqlite-repository";

const client = (id: string, preset: AssistantClient["preset"]): AssistantClient => ({
  id,
  name: id,
  preset,
  tokenHash: `hash-of-${id}`,
  scopes: [],
  readSections: [],
  createdAt: new Date().toISOString(),
  lastUsedAt: null,
  revokedAt: null,
});

const fixtures = [
  {
    name: "memory",
    create: async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      const failJournal = () => {
        const store = (repository as unknown as { assistantStore: { saveAction: () => unknown } })
          .assistantStore;
        const spy = vi.spyOn(store, "saveAction").mockImplementationOnce(() => {
          throw new Error("journal failed");
        });
        return () => spy.mockRestore();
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
        const spy = vi.spyOn(db, "execute").mockImplementation(async (sql, values) => {
          if (sql.startsWith("INSERT INTO assistant_actions")) throw new Error("journal failed");
          return execute(sql, values);
        });
        return () => spy.mockRestore();
      };
      return { repository: repository as AppRepository, failJournal };
    },
  },
];

afterEach(() => {
  vi.useRealTimers();
});

describe.each(fixtures)("$name assistant journal", ({ create }) => {
  const setup = async (preset: AssistantClient["preset"] = "interactive") => {
    const fixture = await create();
    const { repository } = fixture;
    await repository.saveAssistantClient(client("client:a", preset));
    const run = await repository.startAssistantRun({
      clientId: "client:a",
      kind: "adhoc",
      scopeKey: getTodayDate(),
    });
    let keys = 0;
    const submit = (request: AssistantRequest, key?: string) => {
      keys += 1;
      return repository.submitAssistantAction({
        runId: run.id,
        clientId: "client:a",
        idempotencyKey: key ?? `key-${keys}`,
        reason: "because",
        request,
      });
    };
    const task = async (id: string) =>
      (await repository.listTasks()).find((candidate) => candidate.id === id) as Task;
    const stats = () => repository.computeDailyTaskStats(getTodayDate());
    return { ...fixture, run, submit, task, stats };
  };

  const actionId = (outcome: AssistantOutcome): string => {
    if (!("actionId" in outcome)) throw new Error(`no action: ${JSON.stringify(outcome)}`);
    return outcome.actionId;
  };

  const complete = (task: Task): AssistantRequest => ({
    type: "complete_task",
    taskId: task.id,
    expectedUpdatedAt: task.updatedAt,
  });

  it("applies once, and answers a repeat with the first result", async () => {
    const { repository, submit } = await setup();
    const request: AssistantRequest = { type: "add_task", task: { title: "Call the bank" } };

    const first = await submit(request, "same");
    const repeat = await submit(request, "same");

    expect(first.status).toBe("applied");
    expect(repeat).toMatchObject({
      status: "duplicate",
      actionId: actionId(first),
      original: { status: "applied" },
    });
    expect(await repository.listTasks()).toHaveLength(1);
    expect(await repository.listAssistantActions()).toHaveLength(1);
  });

  it.each(["add_task", "complete_task"] as const)(
    "saves neither the %s change nor its journal row when the row fails",
    async (type) => {
      const { repository, submit, stats, failJournal } = await setup();
      const existing = await repository.createTask({ title: "Kept", bucket: "next_action" });
      const before = { tasks: await repository.listTasks(), stats: await stats() };
      const restore = failJournal();

      const request: AssistantRequest =
        type === "add_task" ? { type, task: { title: "New" } } : complete(existing);
      await expect(submit(request, "retry")).rejects.toThrow("journal failed");
      restore();

      expect(await repository.listTasks()).toEqual(before.tasks);
      expect(await stats()).toEqual(before.stats);
      expect(await repository.listAssistantActions()).toEqual([]);
      expect((await submit(request, "retry")).status).toBe("applied");
    },
  );

  it("answers stale instead of overwriting a task changed since it was read", async () => {
    const { repository, submit, task } = await setup();
    const read = await repository.createTask({ title: "Read", bucket: "next_action" });
    await repository.saveTask({ ...read, title: "Renamed by me" });

    const outcome = await submit(complete({ ...read, updatedAt: "2026-01-01T00:00:00.000Z" }));

    expect(outcome).toMatchObject({ status: "stale", current: { id: read.id } });
    expect((await task(read.id)).status).toBe("active");
    expect(await repository.listAssistantActions()).toEqual([]);
  });

  it("proposes for a loop, then applies on your answer, and undo leaves the metrics as before", async () => {
    const { repository, submit, task, stats } = await setup("loop");
    const target = await repository.createTask({ title: "Ship", bucket: "next_action" });
    const before = await stats();

    const proposed = await submit(complete(target));
    expect(proposed.status).toBe("proposed");
    expect((await task(target.id)).status).toBe("active");

    const accepted = await repository.decideAssistantAction(actionId(proposed), "accept");
    expect(accepted.status).toBe("applied");
    expect((await stats()).tasksCompleted).toBe(before.tasksCompleted + 1);

    const [undone] = await repository.undoAssistantActions([actionId(proposed)]);
    expect(undone.status).toBe("undone");
    expect(await task(target.id)).toMatchObject({ status: "active", completedAt: null });
    expect(await stats()).toEqual(before);
    expect((await repository.undoAssistantActions([actionId(proposed)]))[0].status).toBe(
      "unavailable",
    );
  });

  it("asks again when the task changed while a proposal waited", async () => {
    const { repository, submit, task } = await setup("loop");
    const target = await repository.createTask({ title: "Ship", bucket: "next_action" });
    const proposed = await submit(complete(target));
    // `updatedAt` has millisecond precision.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await repository.saveTask({ ...target, notes: "changed" });

    const stale = await repository.decideAssistantAction(actionId(proposed), "accept");
    expect(stale.status).toBe("stale");
    expect((await task(target.id)).status).toBe("active");

    const current = await task(target.id);
    const accepted = await repository.decideAssistantAction(actionId(proposed), "accept", {
      expectedUpdatedAt: current.updatedAt,
    });
    expect(accepted.status).toBe("applied");
  });

  it("keeps the reason of a refusal and changes nothing", async () => {
    const { repository, submit, task } = await setup("loop");
    const target = await repository.createTask({ title: "Ship", bucket: "next_action" });
    const proposed = await submit(complete(target));

    await repository.decideAssistantAction(actionId(proposed), "dismiss", {
      decisionReason: "not_now",
    });

    expect((await task(target.id)).status).toBe("active");
    expect((await repository.listAssistantActions())[0]).toMatchObject({
      status: "dismissed",
      decisionReason: "not_now",
    });
    expect((await repository.decideAssistantAction(actionId(proposed), "accept")).status).toBe(
      "dismissed",
    );
  });

  it("undoes a completion together with the Planned task it promoted", async () => {
    const { repository, submit, task, stats } = await setup();
    const project = await repository.saveProject({
      id: "",
      title: "Atlas",
      status: "active",
      statusChangedAt: "",
      notes: "",
      contextIds: [],
      source: "manual",
      sourceExternalId: null,
      createdAt: "",
      updatedAt: "",
    });
    const next = await repository.createTask({
      title: "First",
      bucket: "next_action",
      projectId: project.id,
    });
    const planned = await repository.createTask({
      title: "Second",
      bucket: "planned",
      projectId: project.id,
    });
    const before = await stats();

    const outcome = await submit(complete(next));
    expect((await task(planned.id)).bucket).toBe("next_action");

    await repository.undoAssistantActions([actionId(outcome)]);
    expect((await task(next.id)).status).toBe("active");
    expect((await task(planned.id)).bucket).toBe("planned");
    expect(await stats()).toEqual(before);
  });

  it("refuses to undo, entirely, once you changed what the action wrote", async () => {
    const { repository, submit, task } = await setup();
    const target = await repository.createTask({ title: "Draft" });
    const outcome = await submit({
      type: "update_task",
      taskId: target.id,
      expectedUpdatedAt: target.updatedAt,
      changes: { title: "Write the draft", bucket: "next_action" },
    });
    await repository.saveTask({ ...(await task(target.id)), title: "My own title" });

    const [result] = await repository.undoAssistantActions([actionId(outcome)]);

    expect(result).toMatchObject({
      status: "conflict",
      conflicts: [{ id: target.id, field: "title", current: "My own title" }],
    });
    expect((await task(target.id)).bucket).toBe("next_action");
  });

  it("undoes a whole run from last to first: additions, a project, edits, a removal", async () => {
    const { repository, submit, task, stats } = await setup();
    const existing = await repository.createTask({ title: "Old", bucket: "next_action" });
    const before = await stats();

    const project = await submit({ type: "create_project", project: { title: "New project" } });
    if (project.status !== "applied") throw new Error("not applied");
    await submit({
      type: "add_task",
      task: { title: "Step", bucket: "next_action", projectId: project.entity.id },
    });
    const edited = await submit({
      type: "update_task",
      taskId: existing.id,
      expectedUpdatedAt: existing.updatedAt,
      changes: { notes: "context" },
    });
    expect(edited.status).toBe("applied");
    const removal = await submit({
      type: "cancel_task",
      taskId: existing.id,
      expectedUpdatedAt: (await task(existing.id)).updatedAt,
    });
    expect(removal.status).toBe("proposed");
    await repository.decideAssistantAction(actionId(removal), "accept");

    const ids = (await repository.listAssistantActions()).map((action) => action.id);
    const results = await repository.undoAssistantActions(ids);

    expect(results.map((result) => result.status)).toEqual([
      "undone",
      "undone",
      "undone",
      "undone",
    ]);
    expect(await repository.listTasks()).toMatchObject([
      { id: existing.id, status: "active", notes: "" },
    ]);
    expect(await repository.listProjects()).toEqual([]);
    expect(await stats()).toEqual(before);
  });

  it("does not delete a created project that has tasks now", async () => {
    const { repository, submit } = await setup();
    const outcome = await submit({ type: "create_project", project: { title: "Kept" } });
    if (outcome.status !== "applied") throw new Error("not applied");
    await repository.createTask({ title: "Mine", projectId: outcome.entity.id });

    const [result] = await repository.undoAssistantActions([outcome.actionId]);

    expect(result.status).toBe("conflict");
    expect(await repository.listProjects()).toHaveLength(1);
  });

  it("only proposes completing a recurring task, and cannot undo it", async () => {
    const { repository, submit } = await setup();
    await repository.saveRecurringTaskTemplate({
      id: "",
      title: "Water the plants",
      notes: "",
      targetBucket: "next_action",
      contextIds: [],
      projectId: null,
      ruleType: "daily",
      dailyInterval: 1,
      weeklyInterval: 1,
      weeklyDays: [],
      monthlyMode: "day_of_month",
      dayOfMonth: null,
      nthWeek: null,
      weekday: null,
      scheduledTime: null,
      startDate: getTodayDate(),
      status: "active",
      lastGeneratedForDate: null,
      pendingMissedOccurrences: 0,
      statusChangedAt: "",
      createdAt: "",
      updatedAt: "",
    });
    await repository.generateDueRecurringTasks(getTodayDate());
    const [instance] = await repository.listTasks();

    const proposed = await submit(complete(instance));
    expect(proposed.status).toBe("proposed");
    expect((await repository.decideAssistantAction(actionId(proposed), "accept")).status).toBe(
      "applied",
    );
    expect((await repository.undoAssistantActions([actionId(proposed)]))[0].status).toBe(
      "unavailable",
    );
  });

  it("refuses a paused assistant, a revoked client and an unknown run", async () => {
    const { repository, submit } = await setup();
    const request: AssistantRequest = { type: "add_task", task: { title: "No" } };
    await repository.updateSettings((current) => ({ ...current, assistantPaused: true }));
    expect(await submit(request)).toEqual({ status: "suppressed", reason: "paused" });
    await repository.updateSettings((current) => ({ ...current, assistantPaused: false }));
    await repository.saveAssistantClient({
      ...client("client:a", "interactive"),
      revokedAt: new Date().toISOString(),
    });
    expect((await submit(request)).status).toBe("denied");
    expect(
      (
        await repository.submitAssistantAction({
          runId: "assistant-run:none",
          clientId: "client:b",
          idempotencyKey: "other",
          reason: "",
          request,
        })
      ).status,
    ).toBe("denied");
    expect(await repository.listTasks()).toEqual([]);
  });

  it("answers invalid without writing for a malformed change", async () => {
    const { repository, submit } = await setup();
    expect((await submit({ type: "add_task", task: { title: "  " } })).status).toBe("invalid");
    expect(
      (await submit({ type: "add_task", task: { title: "x", bucket: "planned" } })).status,
    ).toBe("invalid");
    expect(
      (
        await submit({
          type: "complete_task",
          taskId: "task:none",
          expectedUpdatedAt: "2026-01-01T00:00:00.000Z",
        })
      ).status,
    ).toBe("invalid");
    expect(await repository.listTasks()).toEqual([]);
  });

  it("expires proposals, abandons idle runs, ends undo and forgets old rows", async () => {
    const { repository, submit, run } = await setup("loop");
    const added = await submit({ type: "add_task", task: { title: "Kept" } });
    const target = await repository.createTask({ title: "Ship", bucket: "next_action" });
    await submit(complete(target));
    const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

    expect(await repository.sweepAssistantActions(inDays(8))).toEqual({ expired: 1, purged: 0 });
    expect((await repository.listAssistantRuns())[0]).toMatchObject({
      id: run.id,
      status: "abandoned",
    });

    await repository.sweepAssistantActions(inDays(31));
    expect((await repository.undoAssistantActions([actionId(added)]))[0].status).toBe(
      "unavailable",
    );
    expect(await repository.listTasks()).toHaveLength(2);

    expect((await repository.sweepAssistantActions(inDays(400))).purged).toBe(2);
    expect(await repository.listAssistantActions()).toEqual([]);
    expect(await repository.listAssistantRuns()).toEqual([]);
  });

  it("abandons a run with no call for thirty minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { repository, submit } = await setup();
    vi.setSystemTime(Date.now() + 31 * 60_000);

    const outcome = await submit({ type: "add_task", task: { title: "Late" } });

    expect(outcome.status).toBe("invalid");
    expect((await repository.listAssistantRuns())[0].status).toBe("abandoned");
    expect(await repository.listTasks()).toEqual([]);
  });
});

it("keeps the journal tables on this device", () => {
  for (const table of ["assistant_clients", "assistant_runs", "assistant_actions"]) {
    expect(getTableRegistration(table)).toMatchObject({
      domain: "device",
      mergeClass: "device-local",
    });
  }
});
