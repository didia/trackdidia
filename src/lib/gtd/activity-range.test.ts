import { describe, expect, it } from "vitest";
import { MemoryRepository } from "../storage/memory-repository";
import { getTodayDate } from "../date";
import { buildTaskActivityRange } from "./activity-range";
import { buildDailyTaskStats } from "./engine";

describe("buildTaskActivityRange", () => {
  it("gives each day the numbers of the daily metrics", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const done = await repository.createTask({ title: "Faire", bucket: "next_action" });
    await repository.completeTask(done.id);
    await repository.createTask({ title: "Capturer" });
    const today = getTodayDate();
    const tasks = await repository.listTasks({ includeCompleted: true });
    const events = await repository.listTaskEvents();

    const activity = buildTaskActivityRange(tasks, events, today, today);

    expect(activity.days).toEqual([buildDailyTaskStats(tasks, events, today)]);
    expect(activity.totals).toMatchObject({ completed: 1, captured: 2, cancelled: 0 });
  });
});
