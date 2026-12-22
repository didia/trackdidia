import { describe, expect, it } from "vitest";
import type { Task, TaskEvent } from "../../domain/types";
import { toLocalDateString } from "../date";
import { rewriteEmbeddedIds } from "../sync/reference-rewrite";
import {
  buildDailyTaskStats,
  buildLifecycleEvents,
  buildVoidEvents,
  createTaskFromInput,
  effectiveTaskEvents,
  freeDedupeKey,
  voidEventDedupeKey,
} from "./engine";

const at = (date: string, time = "10:00") => new Date(`${date}T${time}:00`).toISOString();

const yesterdayTask = (overrides: Partial<Task> = {}): Task => ({
  ...createTaskFromInput({ title: "Envoyer le rapport", bucket: "next_action" }),
  createdAt: at("2026-05-04"),
  updatedAt: at("2026-05-04"),
  ...overrides,
});

const complete = (task: Task, date: string) => {
  const completed: Task = {
    ...task,
    status: "completed",
    completedAt: at(date, "15:00"),
    updatedAt: at(date, "15:00"),
  };
  return { completed, events: buildLifecycleEvents(task, completed) };
};

const stats = (task: Task, events: TaskEvent[], date: string) =>
  buildDailyTaskStats([task], effectiveTaskEvents(events), date);

describe("voided lifecycle events", () => {
  it.each(["2026-05-05", "2026-05-06"])(
    "complete then void restores the daily counts on %s",
    (date) => {
      const task = yesterdayTask();
      const created = buildLifecycleEvents(null, task);
      const before = stats(task, created, date);
      const { completed, events } = complete(task, "2026-05-05");
      expect(stats(completed, [...created, ...events], "2026-05-05").tasksCompleted).toBe(1);

      // Undo writes the previous row back and voids the events the completion created.
      const ledger = [...created, ...events, ...buildVoidEvents(events)];
      expect(stats(task, ledger, date)).toEqual(before);
    },
  );

  it("voids once, whatever the arrival order", () => {
    const task = yesterdayTask();
    const { events } = complete(task, "2026-05-05");
    const [marker] = buildVoidEvents(events);
    expect(marker?.dedupeKey).toBe(voidEventDedupeKey(events[0]!.id));
    expect(buildVoidEvents([marker!])).toEqual([]);

    expect(effectiveTaskEvents([marker!, ...events])).toEqual([]);
    expect(effectiveTaskEvents([...events, marker!, ...buildVoidEvents(events)])).toEqual([]);
  });

  it("keeps a later occurrence of a recurring task that reuses its id", () => {
    const task = yesterdayTask();
    const first = complete(task, "2026-05-05").events;
    const second = complete(task, "2026-05-06").events;
    const ledger = effectiveTaskEvents([...first, ...second, ...buildVoidEvents(first)]);
    expect(ledger).toEqual(second);
    expect(toLocalDateString(ledger[0]!.eventAt)).toBeDefined();
  });

  it("is ignored by the sync id rewrite", () => {
    const key = voidEventDedupeKey("task-event:abc");
    const aliases = (id: string) => (id === "task:abc" ? "task:def" : id);
    expect(rewriteEmbeddedIds(key, aliases)).toBe(key);
  });
});

describe("voided keyed events", () => {
  const keyed = (id: string, key: string): TaskEvent => ({
    id,
    taskId: "task:a",
    type: "task_moved_to_next_action",
    eventDate: "2026-05-05",
    eventAt: at("2026-05-05"),
    createdAt: at("2026-05-05"),
    dedupeKey: key,
    metadata: {},
  });
  const key = "task_moved_to_next_action:pullback:task:a:2026-05-05";

  it("also voids the copy another device wrote under its own id", () => {
    const mine = keyed("event:mine", key);
    const theirs = keyed("event:theirs", key);
    expect(effectiveTaskEvents([theirs, ...buildVoidEvents([mine])])).toEqual([]);
  });

  it("counts the same thing done again, under the next key", () => {
    const first = keyed("event:first", key);
    const voided = [first, ...buildVoidEvents([first])];
    expect(freeDedupeKey(keyed("event:second", key), [first])).toBeNull();
    const nextKey = freeDedupeKey(keyed("event:second", key), voided);
    expect(nextKey).toBe(`${key}#2`);
    const second = keyed("event:second", nextKey as string);
    expect(effectiveTaskEvents([...voided, second])).toEqual([second]);
    expect(freeDedupeKey(keyed("event:third", key), [...voided, second])).toBeNull();
  });
});
