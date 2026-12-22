import { selectTodayTasks } from "./today-tasks";
import type { Task, TaskEvent } from "./types";

const TODAY = "2026-12-21";

const task = (id: string, overrides: Partial<Task> = {}): Task =>
  ({
    id,
    title: id,
    status: "active",
    bucket: "next_action",
    deadline: null,
    ...overrides,
  }) as Task;

const promotion = (taskId: string, eventDate = TODAY, from = "scheduled"): TaskEvent =>
  ({
    taskId,
    eventDate,
    type: "task_moved_to_next_action",
    metadata: { from },
  }) as unknown as TaskEvent;

const ids = (list: Task[]) => list.map((item) => item.id);

describe("selectTodayTasks", () => {
  it("splits overdue deadlines from what is due or scheduled today", () => {
    const result = selectTodayTasks(
      [
        task("late", { deadline: "2026-12-18" }),
        task("due", { deadline: TODAY }),
        task("promoted"),
        task("tomorrow", { deadline: "2026-12-22" }),
        task("plain"),
      ],
      [promotion("promoted")],
      TODAY,
    );

    expect(ids(result.late)).toEqual(["late"]);
    expect(ids(result.today)).toEqual(["due", "promoted"]);
  });

  it("ignores older promotions, manual moves, finished tasks and other buckets", () => {
    const result = selectTodayTasks(
      [
        task("yesterday"),
        task("from-inbox"),
        task("done", { status: "completed", deadline: TODAY }),
        task("waiting", { bucket: "waiting_for", deadline: "2026-12-01" }),
      ],
      [promotion("yesterday", "2026-12-20"), promotion("from-inbox", TODAY, "inbox")],
      TODAY,
    );

    expect(result).toEqual({ late: [], today: [], followUps: [] });
  });

  it("lists the follow-ups whose date has come, oldest first", () => {
    const waiting = (id: string, followUpOn: string | null) =>
      task(id, { bucket: "waiting_for", followUpOn });
    const result = selectTodayTasks(
      [waiting("today", TODAY), waiting("old", "2026-12-10"), waiting("later", "2026-12-30")],
      [],
      TODAY,
    );
    expect(ids(result.followUps)).toEqual(["old", "today"]);
    expect(result.today).toEqual([]);
  });
});
