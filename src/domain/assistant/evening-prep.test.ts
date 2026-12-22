import { createEmptyDailyEntry } from "../daily-entry";
import { metricDefinitions, principleDefinitions } from "../definitions";
import type { PomodoroSessionDetails, Task } from "../types";
import { buildEveningPrep, type EveningPrepInput } from "./evening-prep";

const DATE = "2026-03-10";

const task = (id: string, overrides: Partial<Task> = {}): Task =>
  ({
    id,
    title: id,
    status: "active",
    bucket: "next_action",
    scheduledFor: null,
    deadline: null,
    completedAt: null,
    ...overrides,
  }) as Task;

const session = (
  taskId: string,
  overrides: Partial<PomodoroSessionDetails> = {},
): PomodoroSessionDetails =>
  ({
    kind: "focus",
    status: "completed",
    segments: [{ taskId }],
    ...overrides,
  }) as PomodoroSessionDetails;

const prep = (overrides: Partial<EveningPrepInput> = {}) =>
  buildEveningPrep({
    date: DATE,
    entry: createEmptyDailyEntry(DATE),
    tasks: [],
    events: [],
    sessions: [],
    todayPriorities: [],
    tomorrowPriorities: [],
    ...overrides,
  });

const ids = (tasks: Task[]) => tasks.map((item) => item.id);

describe("buildEveningPrep", () => {
  it("separates what is known from what is missing", () => {
    const entry = createEmptyDailyEntry(DATE);
    const metric = metricDefinitions[0].key;
    const principle = principleDefinitions[0].key;
    entry.metrics[metric] = 0;
    entry.principleChecks[principle] = false;
    const result = prep({ entry });
    expect(result.known.metrics).toEqual([metric]);
    expect(result.known.principles).toEqual([principle]);
    expect(result.missing.metrics).toHaveLength(metricDefinitions.length - 1);
    expect(result.missing.principles).toHaveLength(principleDefinitions.length - 1);
  });

  it("lists what was picked, due or worked on and is still open, and late items apart", () => {
    const result = prep({
      tasks: [
        task("picked"),
        task("worked"),
        task("due", { deadline: DATE }),
        task("late", { deadline: "2026-03-01" }),
        task("done", { status: "completed", completedAt: `${DATE}T12:00:00` }),
        task("other"),
        task("mail", { bucket: "inbox" }),
      ],
      sessions: [session("worked"), session("late"), session("done")],
      todayPriorities: ["picked", "done", "gone"],
    });
    expect(ids(result.unfinished)).toEqual(["picked", "worked", "due"]);
    expect(ids(result.late)).toEqual(["late"]);
    expect(ids(result.known.completed)).toEqual(["done"]);
    expect(result.known.focusSessions).toBe(3);
    expect(result.inboxCount).toBe(1);
  });

  it("ignores breaks and cancelled sessions", () => {
    const result = prep({
      tasks: [task("a")],
      sessions: [session("a", { status: "cancelled" }), session("a", { kind: "short_break" })],
    });
    expect(result.unfinished).toEqual([]);
    expect(result.known.focusSessions).toBe(0);
  });

  it("proposes tomorrow's focus from the picks, then what is due, unfinished or late", () => {
    const tasks = [
      task("late", { deadline: "2026-03-01" }),
      task("open"),
      task("next", { bucket: "scheduled", scheduledFor: "2026-03-11" }),
      task("chosen"),
    ];
    const focus = (overrides: Partial<EveningPrepInput>) => {
      const found = prep({ tasks, ...overrides }).defaultFocus;
      return found ? [found.task.id, found.reason] : null;
    };
    expect(focus({ tomorrowPriorities: ["chosen"] })).toEqual(["chosen", "picked"]);
    expect(focus({})).toEqual(["next", "due"]);
    const rest = tasks.filter((item) => item.id !== "next");
    expect(focus({ tasks: rest, todayPriorities: ["open"] })).toEqual(["open", "unfinished"]);
    expect(focus({ tasks: rest })).toEqual(["late", "late"]);
    expect(focus({ tasks: [] })).toBeNull();
  });

  it("does not offer what is waited on or set aside, even due tomorrow", () => {
    const result = prep({
      tasks: [
        task("waiting", { bucket: "waiting_for", deadline: "2026-03-11" }),
        task("someday", { bucket: "someday_maybe", deadline: "2026-03-11" }),
        task("open", { deadline: DATE }),
      ],
    });
    expect(result.defaultFocus).toMatchObject({ reason: "unfinished", task: { id: "open" } });
  });
});
