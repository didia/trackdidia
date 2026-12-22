import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultScopes, defaultSections } from "../../domain/assistant/rights";
import { createAssistantClient } from "../assistant/clients";
import { MemoryRepository } from "../storage/memory-repository";
import { handleBridgeRequest } from "./handler";
import { seedTestClient, TEST_CLIENT_ID } from "./test-client";
import {
  type BridgeAccess,
  BridgeRpcError,
  type BridgeTool,
  callBridgeTool,
  LLM_BRIDGE_TOOLS,
  MAX_TASKS_PER_CALL,
} from "./tools";

const fullAccess: BridgeAccess = {
  clientId: TEST_CLIENT_ID,
  scopes: ["capture", "organize"],
  sections: ["names", "tasks"],
  decide: () => ({ kind: "apply", report: false }),
};

const parse = (outcome: { result: unknown }) =>
  JSON.parse((outcome.result as { content: { text: string }[] }).content[0].text);

const isError = (outcome: { result: unknown }) =>
  (outcome.result as { isError?: boolean }).isError === true;

const seedProject = async (repository: MemoryRepository, title: string, status = "active") => {
  const timestamp = "2026-03-01T10:00:00.000Z";
  return repository.saveProject({
    id: `project:${title}`,
    title,
    status: status as "active",
    statusChangedAt: timestamp,
    notes: "",
    contextIds: [],
    source: "manual",
    sourceExternalId: null,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
};

describe("LLM bridge tools", () => {
  let repository: MemoryRepository;

  beforeEach(async () => {
    repository = new MemoryRepository();
    await repository.initialize();
    await seedTestClient(repository);
  });

  it("advertises its tools with object input schemas", () => {
    expect(LLM_BRIDGE_TOOLS.map((tool) => tool.name)).toEqual([
      "list_projects",
      "list_contexts",
      "list_tasks",
      "add_tasks",
      "create_project",
      "get_gtd_health",
      "get_pomodoro_stats",
      "list_pomodoro_sessions",
      "get_task_activity",
      "get_day",
      "get_week",
      "get_goals",
      "get_assistant_context",
      "get_task",
      "get_project",
      "get_finance",
      "list_finance_transactions",
      "start_run",
      "finish_run",
      "change_tasks",
      "list_run_actions",
      "undo_run_actions",
      "set_day_priorities",
      "propose_day_plan",
      "record_metrics",
      "propose_notes",
      "propose_review_items",
      "ask_user",
      "change_finance",
    ]);
    for (const tool of LLM_BRIDGE_TOOLS) {
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.description.length).toBeGreaterThan(10);
    }
  });

  it("adds tasks to the Inbox by default with LLM provenance and lifecycle events", async () => {
    const outcome = await callBridgeTool(
      repository,
      "add_tasks",
      {
        tasks: [{ title: "  Appeler le plombier ", notes: "Fuite sous l'évier" }],
      },
      fullAccess,
    );

    expect(outcome.mutated).toBe(true);
    const body = parse(outcome);
    expect(body.created).toBe(1);
    expect(body.outcomes[0]).toMatchObject({ status: "created", bucket: "inbox" });

    const [task] = await repository.listTasks({ includeCompleted: true });
    expect(task).toMatchObject({
      title: "Appeler le plombier",
      notes: "Fuite sous l'évier",
      bucket: "inbox",
      status: "active",
      source: "manual",
    });
    expect(task.sourceExternalId).toMatch(/^llm:/);
    const events = await repository.listTaskEvents();
    expect(events.filter((event) => event.taskId === task.id).map((event) => event.type)).toContain(
      "task_created",
    );
  });

  it("attaches tasks to an active project by title or id and resolves contexts by name", async () => {
    await seedProject(repository, "Déménagement");
    await repository.saveContext({
      id: "context:personal",
      name: "Personal",
      createdAt: "2026-03-01T10:00:00.000Z",
      updatedAt: "2026-03-01T10:00:00.000Z",
    });

    const body = parse(
      await callBridgeTool(
        repository,
        "add_tasks",
        {
          tasks: [
            { title: "A", project: "déménagement", contexts: ["personal"], bucket: "next_action" },
            { title: "B", project: "project:Déménagement", contexts: ["context:personal"] },
          ],
        },
        fullAccess,
      ),
    );

    expect(body.created).toBe(2);
    const tasks = await repository.listTasks({ includeCompleted: true });
    expect(tasks.map((task) => task.projectId)).toEqual([
      "project:Déménagement",
      "project:Déménagement",
    ]);
    expect(tasks.every((task) => task.contextIds.includes("context:personal"))).toBe(true);
  });

  it("reports per-task errors without blocking valid tasks", async () => {
    await seedProject(repository, "Archivé", "completed");

    const outcome = await callBridgeTool(
      repository,
      "add_tasks",
      {
        tasks: [
          { title: "Valide" },
          { title: "" },
          { title: "Contexte inconnu", contexts: ["Nope"] },
          { title: "Date invalide", deadline: "2026-02-30" },
          { title: "Planned sans projet", bucket: "planned" },
          { title: "Scheduled sans date", bucket: "scheduled" },
          { title: "Date hors scheduled", scheduledDate: "2026-05-01" },
          { title: "Bucket inconnu", bucket: "nowhere" },
          {
            title: "Heure invalide",
            bucket: "scheduled",
            scheduledDate: "2026-05-01",
            scheduledTime: "25:00",
          },
        ],
      },
      fullAccess,
    );

    const body = parse(outcome);
    expect(body.created).toBe(1);
    expect(body.failed).toBe(8);
    expect(isError(outcome)).toBe(false);
    expect(body.outcomes.slice(1).every((o: { status: string }) => o.status === "error")).toBe(
      true,
    );
    expect(await repository.listTasks({ includeCompleted: true })).toHaveLength(1);
  });

  it("creates the task without a project when the project is unknown or inactive", async () => {
    await seedProject(repository, "Archivé", "completed");

    const body = parse(
      await callBridgeTool(
        repository,
        "add_tasks",
        {
          tasks: [
            { title: "Projet inconnu", project: "Nope", bucket: "next_action" },
            { title: "Projet inactif", project: "Archivé" },
          ],
        },
        fullAccess,
      ),
    );

    expect(body.created).toBe(2);
    expect(body.failed).toBe(0);
    for (const outcome of body.outcomes) {
      expect(outcome.status).toBe("created");
      expect(outcome.warnings[0]).toContain("created without a project");
    }
    const tasks = await repository.listTasks({ includeCompleted: true });
    expect(tasks.map((task) => task.projectId)).toEqual([null, null]);
    expect(tasks.map((task) => task.bucket).sort()).toEqual(["inbox", "next_action"]);
  });

  it("falls back from planned to inbox, or scheduled when dated, if the project is unknown", async () => {
    const body = parse(
      await callBridgeTool(
        repository,
        "add_tasks",
        {
          tasks: [
            { title: "Sans date", bucket: "planned", project: "Nope" },
            { title: "Avec date", bucket: "planned", project: "Nope", scheduledDate: "2099-05-01" },
          ],
        },
        fullAccess,
      ),
    );

    expect(body.created).toBe(2);
    expect(body.outcomes.map((o: { bucket: string }) => o.bucket)).toEqual(["inbox", "scheduled"]);
    expect(body.outcomes[0].warnings).toHaveLength(2);
  });

  it("creates scheduled tasks from a local date and time", async () => {
    const body = parse(
      await callBridgeTool(
        repository,
        "add_tasks",
        {
          tasks: [
            {
              title: "Dentiste",
              bucket: "scheduled",
              scheduledDate: "2099-05-01",
              scheduledTime: "14:30",
            },
          ],
        },
        fullAccess,
      ),
    );

    expect(body.created).toBe(1);
    const [task] = await repository.listTasks({ includeCompleted: true });
    expect(task.bucket).toBe("scheduled");
    expect(new Date(task.scheduledFor as string).getTime()).toBe(
      new Date(2099, 4, 1, 14, 30).getTime(),
    );
  });

  it("is idempotent for a repeated clientId", async () => {
    const first = parse(
      await callBridgeTool(
        repository,
        "add_tasks",
        {
          tasks: [{ title: "Une fois", clientId: "k1" }],
        },
        fullAccess,
      ),
    );
    const retry = await callBridgeTool(
      repository,
      "add_tasks",
      {
        tasks: [{ title: "Une fois", clientId: "k1" }],
      },
      fullAccess,
    );

    expect(parse(retry).outcomes[0]).toMatchObject({
      status: "duplicate",
      taskId: first.outcomes[0].taskId,
    });
    expect(retry.mutated).toBe(false);
    expect(await repository.listTasks({ includeCompleted: true })).toHaveLength(1);
  });

  it("stores an http(s) sourceUrl, exposes it in list_tasks, and rejects other schemes", async () => {
    const outcome = await callBridgeTool(
      repository,
      "add_tasks",
      {
        tasks: [
          {
            title: "Répondre à la facture",
            sourceUrl: " https://mail.google.com/mail/u/0/#inbox/abc123 ",
            clientId: "gmail:abc123",
          },
          { title: "Lien piégé", sourceUrl: "javascript:alert(1)" },
          { title: "Lien local", sourceUrl: "message://%3Cid@example.com%3E" },
        ],
      },
      fullAccess,
    );

    const body = parse(outcome);
    expect(body.created).toBe(1);
    expect(body.outcomes[1]).toMatchObject({
      status: "error",
      error: "sourceUrl must be an http(s) URL",
    });
    expect(body.outcomes[2].status).toBe("error");

    const [task] = await repository.listTasks({ includeCompleted: true });
    expect(task.sourceUrl).toBe("https://mail.google.com/mail/u/0/#inbox/abc123");
    expect(task.sourceExternalId).toBe("llm:gmail:abc123");

    const listed = parse(await callBridgeTool(repository, "list_tasks", {}, fullAccess));
    expect(listed.tasks[0].sourceUrl).toBe("https://mail.google.com/mail/u/0/#inbox/abc123");
  });

  it("keeps committed outcomes and still reports a mutation when reconciliation fails", async () => {
    vi.spyOn(repository, "reconcileDay").mockRejectedValue(new Error("db locked"));

    const outcome = await callBridgeTool(
      repository,
      "add_tasks",
      {
        tasks: [{ title: "Sauvegardée" }],
      },
      fullAccess,
    );

    expect(outcome.mutated).toBe(true);
    expect(isError(outcome)).toBe(false);
    const body = parse(outcome);
    expect(body.created).toBe(1);
    expect(body.outcomes[0]).toMatchObject({ status: "created" });
    expect(body.warning).toContain("reconciliation failed");
    expect(await repository.listTasks({ includeCompleted: true })).toHaveLength(1);
  });

  it("rejects empty and oversized batches as invalid params", async () => {
    await expect(
      callBridgeTool(repository, "add_tasks", { tasks: [] }, fullAccess),
    ).rejects.toBeInstanceOf(BridgeRpcError);
    await expect(
      callBridgeTool(
        repository,
        "add_tasks",
        {
          tasks: Array.from({ length: MAX_TASKS_PER_CALL + 1 }, (_, index) => ({
            title: `t${index}`,
          })),
        },
        fullAccess,
      ),
    ).rejects.toMatchObject({ code: -32602 });
    expect(await repository.listTasks({ includeCompleted: true })).toHaveLength(0);
  });

  it("rejects an unknown tool name as invalid params", async () => {
    await expect(
      callBridgeTool(repository, "delete_everything", {}, fullAccess),
    ).rejects.toMatchObject({
      code: -32602,
    });
  });

  it("lists projects (active by default) and contexts", async () => {
    await seedProject(repository, "Actif");
    await seedProject(repository, "Fini", "completed");
    await repository.saveContext({
      id: "context:work",
      name: "Work",
      createdAt: "2026-03-01T10:00:00.000Z",
      updatedAt: "2026-03-01T10:00:00.000Z",
    });

    expect(
      parse(await callBridgeTool(repository, "list_projects", {}, fullAccess)).map(
        (p: { title: string }) => p.title,
      ),
    ).toEqual(["Actif"]);
    expect(
      parse(await callBridgeTool(repository, "list_projects", { status: "all" }, fullAccess)),
    ).toHaveLength(2);
    expect(parse(await callBridgeTool(repository, "list_contexts", {}, fullAccess))).toEqual([
      { id: "context:work", name: "Work" },
    ]);
    expect(
      isError(await callBridgeTool(repository, "list_projects", { status: "bogus" }, fullAccess)),
    ).toBe(true);
  });

  it("lists only active tasks with bucket filter and limit", async () => {
    const keep = await repository.createTask({ title: "Garde", bucket: "inbox" });
    const done = await repository.createTask({ title: "Fait", bucket: "inbox" });
    await repository.completeTask(done.id);
    await repository.createTask({ title: "Autre", bucket: "next_action" });

    const body = parse(
      await callBridgeTool(repository, "list_tasks", { bucket: "inbox", limit: 5 }, fullAccess),
    );
    expect(body.total).toBe(1);
    expect(body.tasks[0].id).toBe(keep.id);
  });

  it("creates a project once and returns the existing one for the same title", async () => {
    const first = await callBridgeTool(
      repository,
      "create_project",
      { title: "Voyage" },
      fullAccess,
    );
    const second = await callBridgeTool(
      repository,
      "create_project",
      { title: "voyage" },
      fullAccess,
    );

    expect(first.mutated).toBe(true);
    expect(second.mutated).toBe(false);
    expect(parse(second)).toMatchObject({ created: false, id: parse(first).id });
    expect(await repository.listProjects()).toHaveLength(1);
  });
});

describe("handleBridgeRequest", () => {
  const setup = async (preset: "interactive" | "capture" | "legacy" | "loop" = "interactive") => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.updateSettings((current) => ({ ...current, assistantLoopsEnabled: true }));
    const { client } = await createAssistantClient(repository, {
      name: "Test",
      preset: preset === "legacy" ? "interactive" : preset,
    });
    if (preset === "legacy") {
      await repository.saveAssistantClient({
        ...client,
        preset,
        scopes: defaultScopes(preset),
        readSections: defaultSections(preset),
      });
    }
    const onMutation = vi.fn();
    const send = (method: string, params?: unknown, tools?: readonly BridgeTool[]) =>
      handleBridgeRequest(repository, { method, params, clientId: client.id }, onMutation, tools);
    const call = (name: string, args: unknown = {}) =>
      send("tools/call", { name, arguments: args });
    const names = async (tools?: readonly BridgeTool[]) =>
      ((await send("tools/list", undefined, tools)) as { tools: { name: string }[] }).tools.map(
        (tool) => tool.name,
      );
    return { repository, client, onMutation, send, call, names };
  };
  const body = async (result: Promise<unknown>) => parse({ result: await result });

  it("serves tools/list, notifies after writes only, and rejects bad requests", async () => {
    const { send, call, names, onMutation } = await setup();

    // Finance is off by default: none of its tools exists then.
    expect(await names()).toEqual(
      LLM_BRIDGE_TOOLS.map((tool) => tool.name).filter((name) => !name.includes("finance")),
    );
    const listed = (await send("tools/list")) as { tools: object[] };
    expect(listed.tools[0]).not.toHaveProperty("requires");

    await call("list_contexts");
    expect(onMutation).not.toHaveBeenCalled();
    await call("add_tasks", { tasks: [{ title: "X" }] });
    expect(onMutation).toHaveBeenCalledTimes(1);

    await expect(send("resources/list", null)).rejects.toMatchObject({ code: -32601 });
    await expect(send("tools/call", { name: 3 })).rejects.toMatchObject({ code: -32602 });
  });

  it("refuses an unknown or revoked client, and records when one was last used", async () => {
    const { repository, client, call, send } = await setup();

    await call("list_contexts");
    expect((await repository.listAssistantClients())[0].lastUsedAt).not.toBeNull();

    await repository.updateAssistantClient(client.id, { revokedAt: new Date().toISOString() });
    await expect(send("tools/list")).rejects.toMatchObject({ code: -32001 });
    await expect(
      handleBridgeRequest(
        repository,
        { method: "tools/list", params: null, clientId: "assistant-client:none" },
        vi.fn(),
      ),
    ).rejects.toMatchObject({ code: -32001 });
  });

  it("gives an email client names and Inbox capture, nothing else", async () => {
    const { repository, call, names } = await setup("capture");
    await seedProject(repository, "voyage");
    await repository.createTask({ title: "Secret", bucket: "next_action" });

    expect(await names()).toEqual(["list_projects", "list_contexts", "add_tasks"]);
    await expect(call("list_tasks")).rejects.toMatchObject({ code: -32602 });
    await expect(call("create_project", { title: "x" })).rejects.toMatchObject({ code: -32602 });

    expect(isError({ result: await call("list_projects", { status: "all" }) })).toBe(true);
    const projects = (await call("list_projects")) as { content: { text: string }[] };
    expect(JSON.parse(projects.content[0].text)[0]).not.toHaveProperty("notes");
    expect(JSON.parse(projects.content[1].text)).toEqual({ withheld: ["tasks"] });

    const result = await body(
      call("add_tasks", {
        tasks: [
          { title: "Captured", clientId: "mail-1" },
          { title: "Sorted", bucket: "next_action" },
        ],
      }),
    );
    expect(result).toMatchObject({ created: 1, failed: 1 });
    const again = await body(call("add_tasks", { tasks: [{ title: "x", clientId: "mail-1" }] }));
    expect(again.outcomes[0]).toEqual({
      index: 0,
      status: "duplicate",
      taskId: result.outcomes[0].taskId,
    });
  });

  it("keeps the original token to capture, organize and the task reads", async () => {
    const { names, call } = await setup("legacy");

    expect(await names()).toEqual([
      "list_projects",
      "list_contexts",
      "list_tasks",
      "add_tasks",
      "create_project",
      "get_gtd_health",
      "get_pomodoro_stats",
      "list_pomodoro_sessions",
      "get_task_activity",
      "get_day",
      "get_week",
      "get_assistant_context",
      "get_task",
      "get_project",
    ]);
    expect(
      await body(call("add_tasks", { tasks: [{ title: "Sorted", bucket: "next_action" }] })),
    ).toMatchObject({ created: 1 });
  });

  it("sends no context without the names section", async () => {
    const { repository, client, call } = await setup();
    await repository.createTask({ title: "T", contextIds: ["context:personal"] });
    await repository.updateAssistantClient(client.id, { readSections: ["tasks"] });

    const result = await body(call("list_tasks"));

    expect(result.tasks).toHaveLength(1);
    expect(result.tasks[0]).not.toHaveProperty("contextIds");
  });

  it("writes nothing while the assistant is paused, and still reads", async () => {
    const { repository, call, onMutation } = await setup();
    await repository.updateSettings((current) => ({ ...current, assistantPaused: true }));

    for (const [name, args] of [
      ["add_tasks", { tasks: [{ title: "X" }] }],
      ["create_project", { title: "X" }],
    ] as const) {
      expect(isError({ result: await call(name, args) })).toBe(true);
    }
    expect(await repository.listTasks()).toEqual([]);
    expect(await repository.listProjects()).toEqual([]);
    expect(onMutation).not.toHaveBeenCalled();
    expect(isError({ result: await call("list_tasks") })).toBe(false);
  });

  it("makes a scheduled client name its run, and only propose what sorts", async () => {
    const { repository, call } = await setup("loop");

    expect(isError({ result: await call("add_tasks", { tasks: [{ title: "No run" }] }) })).toBe(
      true,
    );

    const { runId } = await body(call("start_run", { kind: "evening" }));
    expect(await body(call("add_tasks", { runId, tasks: [{ title: "Ok" }] }))).toMatchObject({
      created: 1,
    });
    expect(
      await body(call("add_tasks", { runId, tasks: [{ title: "Next", bucket: "next_action" }] })),
    ).toMatchObject({ created: 0, proposed: 1 });
    expect(await body(call("create_project", { runId, title: "Later" }))).toMatchObject({
      created: false,
      proposed: true,
    });
    expect(await repository.listProjects()).toEqual([]);
    expect((await repository.listTasks({ includeCompleted: true })).map((t) => t.title)).toEqual([
      "Ok",
    ]);
  });

  it("on a work profile, lists no personal tool and refuses a direct call", async () => {
    const { repository, call, names, client } = await setup();
    const personal: BridgeTool = {
      name: "read_metrics",
      description: "A personal reading tool",
      inputSchema: { type: "object" },
      requires: { section: "metrics" },
    };
    const writer: BridgeTool = {
      name: "record_metrics",
      description: "A personal writing tool",
      inputSchema: { type: "object" },
      requires: { scope: "day" },
    };
    const tools = [...LLM_BRIDGE_TOOLS, personal, writer];
    await repository.updateAssistantClient(client.id, { readSections: ["names", "metrics"] });
    expect(await names(tools)).toContain("read_metrics");
    expect(await names(tools)).toContain("record_metrics");

    await repository.updateSettings((current) => ({ ...current, syncProfile: "work" }));

    expect(await names(tools)).not.toContain("read_metrics");
    expect(await names(tools)).not.toContain("record_metrics");
    await expect(call("read_metrics")).rejects.toMatchObject({ code: -32602 });
  });
});
