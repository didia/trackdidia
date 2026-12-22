import { loadDayPlan } from "./day-plan";
import { MemoryRepository } from "./storage/memory-repository";

const MONDAY = "2026-03-09";

describe("loadDayPlan", () => {
  let repository: MemoryRepository;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 2, 9, 9, 0));
    repository = new MemoryRepository();
    await repository.initialize();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const task = async (title: string, estimateMinutes: number, deadline: string | null = null) =>
    repository.saveTask({
      ...(await repository.createTask({ title, bucket: "next_action", deadline })),
      estimateMinutes,
    });

  it("still names the priorities and late work a proposal left out", async () => {
    const chosen = await task("Choisie", 60);
    const priority = await task("Priorité", 60);
    const late = await task("En retard", 60, "2026-03-06");
    await repository.updateSettings((current) => ({
      ...current,
      todayPriorities: { date: MONDAY, taskIds: [priority.id] },
      dayPlanProposal: { date: MONDAY, taskIds: [chosen.id], note: "Ordre" },
    }));

    const view = await loadDayPlan(repository, MONDAY);

    expect(view.plan.blocks.map((block) => block.taskId)).toEqual([
      chosen.id,
      priority.id,
      late.id,
    ]);
    expect(view.proposed).toBe(true);
  });

  it("plans only what is left of a task in progress, and puts it first", async () => {
    const first = await task("Première", 60);
    const long = await task("Longue", 240);
    await repository.updateSettings((current) => ({
      ...current,
      dayPlanProposal: { date: MONDAY, taskIds: [first.id, long.id], note: "" },
    }));
    await repository.startPomodoro({ taskId: long.id });
    vi.setSystemTime(new Date(2026, 2, 9, 12, 0));

    const view = await loadDayPlan(repository, MONDAY);

    expect(view.plan.blocks[0]).toMatchObject({ taskId: long.id, minutes: 60 });
  });
});
