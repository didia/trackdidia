import { describe, expect, it } from "vitest";
import { getTodayDate } from "../date";
import { MemoryRepository } from "../storage/memory-repository";

const types = async (repository: MemoryRepository, taskId: string) =>
  (await repository.listTaskEvents({ types: ["task_moved_to_waiting_for"] })).filter(
    (event) => event.taskId === taskId,
  ).length;

describe("moving a task to Waiting For", () => {
  it("leaves an event the daily counts ignore", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const task = await repository.createTask({ title: "Soumission", bucket: "inbox" });
    const before = await repository.computeDailyTaskStats(getTodayDate());

    await repository.moveTask(task.id, "waiting_for", []);

    expect(await types(repository, task.id)).toBe(1);
    expect(await repository.computeDailyTaskStats(getTodayDate())).toEqual(before);
  });

  it("is also left by a task created there, and not by a later edit", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const task = await repository.createTask({ title: "Retour", bucket: "waiting_for" });
    await repository.saveTask({ ...task, followUpOn: "2027-01-05" });

    expect(await types(repository, task.id)).toBe(1);
  });
});
