import { beforeEach, describe, expect, it } from "vitest";
import { addDays, getTodayDate } from "../date";
import { MemoryRepository } from "../storage/memory-repository";
import { seedTestClient, TEST_CLIENT_ID } from "./test-client";
import type { AppRepository } from "../storage/repository";
import { type BridgeAccess, callBridgeTool } from "./tools";

const access: BridgeAccess = {
  clientId: TEST_CLIENT_ID,
  scopes: ["capture", "organize"],
  sections: ["names", "tasks"],
  decide: () => ({ kind: "apply", report: false }),
};

const READS = [
  "list_projects",
  "list_contexts",
  "list_tasks",
  "get_gtd_health",
  "get_pomodoro_stats",
  "list_pomodoro_sessions",
  "get_task_activity",
] as const;

const ALLOWED = new Set([
  "listTasks",
  "listProjects",
  "listContexts",
  "listTaskEvents",
  "listPomodoroSessionsBetween",
  "getPomodoroState",
  "getSettings",
]);

const text = (outcome: { result: unknown }) =>
  (outcome.result as { content: { text: string }[] }).content[0].text;
const parse = (outcome: { result: unknown }) => JSON.parse(text(outcome));
const isError = (outcome: { result: unknown }) =>
  (outcome.result as { isError?: boolean }).isError === true;

describe("coaching reads and the exclusion filter", () => {
  let repository: MemoryRepository;
  const call = (name: string, args: unknown = {}, as: BridgeAccess = access) =>
    callBridgeTool(repository, name, args, as);

  const PERSONAL = "context:personal";

  const excludePersonal = () =>
    repository.updateSettings((current) => ({
      ...current,
      llmBridgeExcludedContextIds: [PERSONAL],
    }));

  const seedProject = (title: string, contextIds: string[]) =>
    repository.saveProject({
      id: `project:${title === "Caché sans noms" ? "sans-noms" : title}`,
      title,
      status: "active",
      statusChangedAt: new Date().toISOString(),
      notes: "",
      contextIds,
      source: "manual",
      sourceExternalId: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

  beforeEach(async () => {
    repository = new MemoryRepository();
    await repository.initialize();
    await seedTestClient(repository);
    await repository.saveContext({
      id: PERSONAL,
      name: "Personal",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  });

  it("never shows a hidden task, project or title, through any read", async () => {
    const personal = PERSONAL;
    await seedProject("SENTINEL-project", [personal]);
    await repository.createTask({
      title: "SENTINEL-tagged",
      bucket: "inbox",
      contextIds: [personal],
    });
    const inherited = await repository.createTask({
      title: "SENTINEL-inherited",
      bucket: "next_action",
      projectId: "project:SENTINEL-project",
      deadline: addDays(getTodayDate(), -1),
    });
    const state = await repository.startPomodoro({ taskId: inherited.id });
    await repository.stopPomodoroSession(state.activeSession?.id as string, "cancelled");
    await repository.startPomodoro({ taskId: inherited.id });
    await repository.completeTask(inherited.id);
    await excludePersonal();

    for (const name of READS) {
      const outcome = await call(name);
      expect(isError(outcome), name).toBe(false);
      expect(outcome.mutated, name).toBe(false);
      expect(text(outcome), name).not.toContain("SENTINEL");
    }
    expect(parse(await call("list_tasks")).filter).toEqual({
      excludedContexts: ["Personal"],
      hiddenTaskCount: 1,
    });
    expect(
      parse(await call("list_contexts")).map((row: { name: string }) => row.name),
    ).not.toContain("Personal");
    expect(isError(await call("list_tasks", { context: "Personal" }))).toBe(true);
  });

  it("describes nothing stored about a hidden row in a write response", async () => {
    await call("add_tasks", { tasks: [{ title: "Avant", clientId: "c1" }] });
    const [task] = await repository.listTasks();
    const personal = PERSONAL;
    await repository.saveTask({ ...task, title: "SENTINEL", contextIds: [personal] });
    await seedProject("Maison", [personal]);
    await excludePersonal();

    const replay = await call("add_tasks", { tasks: [{ title: "Avant", clientId: "c1" }] });
    expect(parse(replay).outcomes).toEqual([{ index: 0, status: "duplicate", hidden: true }]);
    expect(text(replay)).not.toContain(task.id);

    expect(parse(await call("create_project", { title: "maison" }))).toEqual({
      created: false,
      hidden: true,
    });
    const attached = parse(await call("add_tasks", { tasks: [{ title: "x", project: "Maison" }] }));
    expect(attached.outcomes[0].warnings).toHaveLength(1);
    const unknown = parse(
      await call("add_tasks", { tasks: [{ title: "y", contexts: ["Personal"] }] }),
    );
    expect(unknown.outcomes[0].error).toContain("Unknown context");
    expect((await repository.listProjects()).filter((row) => row.title === "Maison")).toHaveLength(
      1,
    );
  });

  it("reads only the GTD and Pomodoro methods", async () => {
    const guarded = new Proxy(repository, {
      get(target, key) {
        const value = Reflect.get(target, key, target);
        if (typeof value !== "function") return value;
        if (!ALLOWED.has(String(key))) throw new Error(`forbidden read: ${String(key)}`);
        return value.bind(target);
      },
    }) as AppRepository;

    for (const name of READS) {
      const outcome = await callBridgeTool(guarded, name, {}, access);
      expect(isError(outcome), `${name}: ${text(outcome)}`).toBe(false);
    }
  });

  it("walks a backlog larger than one page, oldest first", async () => {
    for (let index = 0; index < 201; index++) {
      await repository.createTask({
        id: `task:${String(index).padStart(3, "0")}`,
        title: `t${index}`,
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
      });
    }

    const first = parse(await call("list_tasks", { order: "oldest", limit: 200 }));
    expect(first).toMatchObject({ total: 201, returned: 200, nextOffset: 200 });
    expect(first.tasks[0].title).toBe("t0");
    expect(first.tasks[0].ageDays).toBeGreaterThan(0);
    const rest = parse(await call("list_tasks", { order: "oldest", offset: 200 }));
    expect(rest).toMatchObject({ returned: 1, nextOffset: null });
    expect(parse(await call("list_tasks")).tasks[0].title).toBe("t200");
  });

  it("filters by a context inherited from the project", async () => {
    const personal = PERSONAL;
    await seedProject("Maison", [personal]);
    await repository.createTask({
      title: "héritée",
      bucket: "next_action",
      projectId: "project:Maison",
    });
    await repository.createTask({ title: "autre", bucket: "next_action" });

    const listed = parse(await call("list_tasks", { context: "personal" }));

    expect(listed.tasks).toMatchObject([
      { title: "héritée", project: "Maison", contexts: ["Personal"] },
    ]);
  });

  it("leaves names out for a client without the names section", async () => {
    await seedProject("Caché sans noms", []);

    const health = await call("get_gtd_health", {}, { ...access, sections: ["tasks"] });

    expect(text(health)).not.toContain("Caché sans noms");
  });

  it("counts hidden tasks over the whole list, whatever the search", async () => {
    await repository.createTask({ title: "SENTINEL", bucket: "inbox", contextIds: [PERSONAL] });
    await excludePersonal();

    for (const args of [{ search: "SENTINEL" }, { search: "absent" }, { bucket: "reference" }]) {
      expect(parse(await call("list_tasks", args)).filter.hiddenTaskCount).toBe(1);
    }
  });

  it("does not name the hidden contexts to a client without names", async () => {
    await repository.createTask({ title: "x", bucket: "inbox", contextIds: [PERSONAL] });
    await excludePersonal();

    for (const name of READS.filter((read) => !["list_projects", "list_contexts"].includes(read))) {
      const outcome = await call(name, {}, { ...access, sections: ["tasks"] });
      expect(text(outcome), name).not.toContain("Personal");
    }
  });

  it("gives a break the time it lasted", async () => {
    const started = await repository.startPomodoro({ title: "x" });
    await repository.stopPomodoroSession(started.activeSession?.id as string, "completed");
    const pause = await repository.startPomodoro();
    expect(pause.activeSession?.kind).toBe("short_break");
    const later = new Date(Date.parse(pause.activeSession?.startedAt as string) + 5 * 60_000);
    await repository.stopPomodoroSession(
      pause.activeSession?.id as string,
      "completed",
      later.toISOString(),
    );

    const listed = parse(await call("list_pomodoro_sessions", { kind: "break" }));

    expect(listed.sessions).toMatchObject([{ minutes: 5 }]);
  });

  it("accepts an end date alone", async () => {
    const yesterday = addDays(getTodayDate(), -1);

    const listed = parse(await call("list_pomodoro_sessions", { to: yesterday }));

    expect(listed).toMatchObject({ from: yesterday, to: yesterday });
  });

  it("refuses arguments outside the documented bounds", async () => {
    const today = getTodayDate();
    const bad: [string, unknown][] = [
      ["get_gtd_health", { windowDays: 6 }],
      ["get_gtd_health", { windowDays: 29 }],
      ["get_gtd_health", { itemLimit: 51 }],
      ["get_pomodoro_stats", { from: addDays(today, -31), to: today }],
      ["get_pomodoro_stats", { to: addDays(today, 1) }],
      ["get_task_activity", { from: "2026-13-01" }],
      ["list_pomodoro_sessions", { from: addDays(today, -7), to: today }],
      ["list_pomodoro_sessions", { kind: "nap" }],
    ];

    for (const [name, args] of bad) {
      expect(isError(await call(name, args)), `${name} ${JSON.stringify(args)}`).toBe(true);
    }
    expect(isError(await call("get_pomodoro_stats", { from: addDays(today, -30) }))).toBe(false);
  });
});
