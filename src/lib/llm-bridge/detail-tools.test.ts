import { beforeEach, describe, expect, it } from "vitest";
import { MemoryRepository } from "../storage/memory-repository";
import { MAX_FULL_NOTES_LENGTH } from "./detail-tools";
import { type BridgeAccess, callBridgeTool } from "./tools";

const access: BridgeAccess = {
  scopes: [],
  sections: ["names", "tasks"],
  decide: () => ({ kind: "propose" }),
};

const text = (outcome: { result: unknown }) =>
  (outcome.result as { content: { text: string }[] }).content[0].text;
const parse = (outcome: { result: unknown }) => JSON.parse(text(outcome));
const isError = (outcome: { result: unknown }) =>
  (outcome.result as { isError?: boolean }).isError === true;

const longNotes = `${"a".repeat(900)} https://example.com/doc fin`;

describe("get_task and get_project", () => {
  let repository: MemoryRepository;
  const call = (name: string, args: unknown, as: BridgeAccess = access) =>
    callBridgeTool(repository, name, args, as);

  const seedProject = async (contextIds: string[] = [], id = "project:one") => {
    const timestamp = "2026-03-01T10:00:00.000Z";
    return repository.saveProject({
      id,
      title: "Projet",
      status: "active",
      statusChangedAt: timestamp,
      notes: longNotes,
      contextIds,
      source: "manual",
      sourceExternalId: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
  };

  const hidePersonal = async () => {
    await repository.saveContext({
      id: "context:personal",
      name: "Personal",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    await repository.updateSettings((current) => ({
      ...current,
      llmBridgeExcludedContextIds: ["context:personal"],
    }));
  };

  beforeEach(async () => {
    repository = new MemoryRepository();
    await repository.initialize();
  });

  it("returns a task's whole notes and link, a finished one included", async () => {
    const task = await repository.createTask({
      title: "Lire",
      bucket: "next_action",
      notes: longNotes,
      sourceUrl: "https://example.com/mail",
    });
    await repository.completeTask(task.id);

    const found = parse(await call("get_task", { taskId: task.id }));

    expect(found).toMatchObject({
      notes: longNotes,
      sourceUrl: "https://example.com/mail",
      status: "completed",
    });
    expect(found.updatedAt).toEqual(expect.any(String));
  });

  it("says when notes are too long to give whole", async () => {
    const task = await repository.createTask({
      title: "Long",
      bucket: "inbox",
      notes: "x".repeat(MAX_FULL_NOTES_LENGTH + 10),
    });

    const found = parse(await call("get_task", { taskId: task.id }));

    expect(found.notes).toHaveLength(MAX_FULL_NOTES_LENGTH);
    expect(found.notesTruncated).toBe(true);
  });

  it("answers for a hidden task or project as for one that does not exist", async () => {
    await hidePersonal();
    const project = await seedProject(["context:personal"]);
    const task = await repository.createTask({
      title: "SENTINEL",
      bucket: "next_action",
      projectId: project.id,
    });

    for (const [name, args] of [
      ["get_task", { taskId: task.id }],
      ["get_project", { projectId: project.id }],
    ] as const) {
      const outcome = await call(name, args);
      expect(isError(outcome)).toBe(true);
      expect(text(outcome)).not.toContain("SENTINEL");
      expect(parse(outcome).error).toMatch(/^No (task|project) with id/);
    }
  });

  it("returns a project with its open tasks as previews, hidden ones counted only", async () => {
    await hidePersonal();
    const project = await seedProject();
    await repository.createTask({
      title: "Suite",
      bucket: "next_action",
      projectId: project.id,
      notes: longNotes,
    });
    await repository.createTask({
      title: "SENTINEL",
      bucket: "next_action",
      projectId: project.id,
      contextIds: ["context:personal"],
    });

    const outcome = await call("get_project", { projectId: project.id });
    const found = parse(outcome);

    expect(found).toMatchObject({
      title: "Projet",
      notes: longNotes,
      hasNextAction: true,
      openTaskCount: 1,
    });
    expect(found.tasks[0].notes.length).toBeLessThan(longNotes.length);
    expect(found.filter.hiddenTaskCount).toBe(1);
    expect(text(outcome)).not.toContain("SENTINEL");
  });

  it("gives no project title or context name without the names section", async () => {
    const project = await seedProject();
    const task = await repository.createTask({
      title: "Suite",
      bucket: "next_action",
      projectId: project.id,
    });
    const tasksOnly = { ...access, sections: ["tasks" as const] };

    for (const outcome of [
      await call("get_task", { taskId: task.id }, tasksOnly),
      await call("get_project", { projectId: project.id }, tasksOnly),
    ]) {
      expect(text(outcome)).not.toContain("Projet");
      expect(parse(outcome).withheld).toEqual(["names"]);
    }
  });

  it("refuses a client without the tasks section", async () => {
    const task = await repository.createTask({ title: "SENTINEL", bucket: "inbox" });

    const outcome = await call("get_task", { taskId: task.id }, { ...access, sections: ["names"] });

    expect(isError(outcome)).toBe(true);
    expect(text(outcome)).not.toContain("SENTINEL");
  });

  it("stays under the size cap, giving up tasks before the project's notes", async () => {
    const project = await seedProject();
    await repository.saveProject({ ...project, notes: "é".repeat(20_000) });
    for (let index = 0; index < 100; index += 1) {
      await repository.createTask({
        title: `Tâche ${index} ${"t".repeat(250)}`,
        bucket: "next_action",
        projectId: project.id,
        notes: "é".repeat(400),
      });
    }

    const outcome = await call("get_project", { projectId: project.id });
    const found = parse(outcome);

    expect(new TextEncoder().encode(text(outcome)).length).toBeLessThanOrEqual(60_000);
    expect(found.notes).toHaveLength(20_000);
    expect(found.tasksTruncated).toBe(true);
    expect(found.openTaskCount).toBe(100);
  });
});
