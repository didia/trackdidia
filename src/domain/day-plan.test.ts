import { describe, expect, it } from "vitest";
import { buildDayPlan, defaultWorkHours, normalizeWorkHours, type PlanTask } from "./day-plan";

// A Tuesday; times are local, like work hours.
const date = "2026-03-10";
const at = (clock: string) => new Date(`${date}T${clock}:00`).toISOString();
const task = (id: string, minutes: number): PlanTask => ({ id, minutes, estimated: true });
const input = {
  date,
  now: new Date(`${date}T07:00:00`),
  workHours: defaultWorkHours(),
  busy: [],
  tasks: [] as PlanTask[],
};
const placed = (plan: ReturnType<typeof buildDayPlan>) =>
  plan.blocks.map((block) => [block.taskId, block.start, block.end]);

describe("buildDayPlan", () => {
  it("places tasks in order around the busy times, with a buffer", () => {
    const plan = buildDayPlan({
      ...input,
      busy: [{ start: at("10:00"), end: at("11:00") }],
      tasks: [task("a", 60), task("b", 60), task("c", 30)],
    });

    expect(placed(plan)).toEqual([
      ["a", at("09:00"), at("10:00")],
      ["b", at("11:00"), at("12:00")],
      ["c", at("12:10"), at("12:40")],
    ]);
    expect(plan).toMatchObject({ freeMinutes: 420, capacityMinutes: 315, plannedMinutes: 150 });
  });

  it("keeps a quarter of the free time and names what is left over", () => {
    const plan = buildDayPlan({
      ...input,
      tasks: [task("a", 240), task("b", 120), task("c", 60)],
    });

    expect(plan.capacityMinutes).toBe(360);
    expect(plan.blocks.map((block) => block.taskId)).toEqual(["a", "b"]);
    expect(plan.leftOver).toEqual([{ taskId: "c", minutes: 60, reason: "capacity" }]);
  });

  it("does not cut a task to fit between two busy times", () => {
    const plan = buildDayPlan({
      ...input,
      busy: [
        { start: at("10:00"), end: at("12:00") },
        { start: at("13:00"), end: at("17:00") },
      ],
      tasks: [task("long", 90), task("short", 30)],
    });

    expect(plan.leftOver).toEqual([{ taskId: "long", minutes: 90, reason: "slot" }]);
    expect(placed(plan)).toEqual([["short", at("09:00"), at("09:30")]]);
  });

  it("starts from now today, and plans nothing on a day off or after hours", () => {
    const later = buildDayPlan({
      ...input,
      now: new Date(`${date}T14:02:00`),
      tasks: [task("a", 30)],
    });
    expect(placed(later)).toEqual([["a", at("14:05"), at("14:35")]]);

    const off = buildDayPlan({ ...input, date: "2026-03-15", tasks: [task("a", 30)] });
    expect(off).toMatchObject({ workday: false, blocks: [], capacityMinutes: 0 });

    const after = buildDayPlan({
      ...input,
      now: new Date(`${date}T18:00:00`),
      tasks: [task("a", 30)],
    });
    expect(after).toMatchObject({ workday: true, blocks: [], freeMinutes: 0 });
  });

  it("falls back to the default hours for anything unreadable", () => {
    expect(normalizeWorkHours({ days: [1, 9, 1], start: "25:00", end: "18:30" })).toEqual({
      days: [1],
      start: "09:00",
      end: "18:30",
    });
  });
});
