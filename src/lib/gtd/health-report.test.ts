import { describe, expect, it } from "vitest";
import { activitySwitches } from "../../domain/insights/focus-quality";
import type { PomodoroSessionDetails, Project, Task, TaskEvent } from "../../domain/types";
import { buildIsoFromLocalDateAndTime } from "../date";
import { buildGtdHealthReport } from "./health-report";

const TODAY = "2026-03-10";
const at = (date: string, time = "12:00") => buildIsoFromLocalDateAndTime(date, time) as string;
const NOW = at(TODAY);

const task = (id: string, overrides: Partial<Task> = {}): Task =>
  ({
    id,
    title: id,
    notes: "",
    status: "active",
    bucket: "next_action",
    projectId: null,
    contextIds: [],
    deadline: null,
    scheduledFor: null,
    completedAt: null,
    createdAt: at(TODAY, "08:00"),
    updatedAt: at(TODAY, "08:00"),
    ...overrides,
  }) as Task;

const project = (id: string): Project =>
  ({ id, title: id, status: "active", contextIds: [] }) as unknown as Project;

const report = (
  tasks: Task[],
  extra: { projects?: Project[]; events?: TaskEvent[]; sessions?: PomodoroSessionDetails[] } = {},
) =>
  buildGtdHealthReport({
    tasks,
    projects: extra.projects ?? [],
    contexts: [],
    events: extra.events,
    sessions: extra.sessions,
    now: NOW,
  });

const find = (built: ReturnType<typeof report>, kind: string) => {
  const finding = built.findings.find((candidate) => candidate.kind === kind);
  if (!finding) throw new Error(`no ${kind}`);
  return finding;
};

const segment = (
  id: string,
  taskId: string | null,
  title: string | null,
  from: string,
  to: string,
) => ({
  id,
  sessionId: "s",
  taskId,
  title,
  startedAt: at(TODAY, from),
  endedAt: at(TODAY, to),
});

const session = (
  id: string,
  segments: ReturnType<typeof segment>[],
  status: "completed" | "cancelled" = "completed",
): PomodoroSessionDetails =>
  ({ id, kind: "focus", status, date: TODAY, segments }) as unknown as PomodoroSessionDetails;

describe("buildGtdHealthReport", () => {
  it("watches the Inbox only above its threshold", () => {
    const inbox = (count: number) =>
      Array.from({ length: count }, (_, index) => task(`i${index}`, { bucket: "inbox" }));

    expect(find(report(inbox(10)), "inbox_backlog").severity).toBe("info");
    expect(find(report(inbox(11)), "inbox_backlog").severity).toBe("watch");
  });

  it("ages the Inbox by local calendar days", () => {
    const built = report([
      task("late-evening", { bucket: "inbox", createdAt: at("2026-03-07", "23:30") }),
      task("two-days", { bucket: "inbox", createdAt: at("2026-03-08", "00:10") }),
      task("old", { bucket: "inbox", createdAt: at("2026-03-01") }),
    ]);
    const aging = find(built, "inbox_aging");

    expect(
      aging.items.map((item) => (item.type === "task" ? [item.id, item.ageDays] : null)),
    ).toEqual([
      ["old", 9],
      ["late-evening", 3],
    ]);
    expect(aging.severity).toBe("watch");
  });

  it("does not call a project with a Planned queue stalled", () => {
    const built = report([task("queued", { bucket: "planned", projectId: "p1" })], {
      projects: [project("p1"), project("p2")],
    });

    expect(find(built, "projects_without_next_action").items.map((item) => item.type)).toEqual([
      "project",
    ]);
    expect(find(built, "projects_without_next_action").value).toBe(1);
  });

  it("ages next actions from the ledger when it has one, from the last edit otherwise", () => {
    const tasks = [task("a", { createdAt: at("2026-02-01"), updatedAt: at(TODAY) })];
    const entered: TaskEvent = {
      id: "e",
      taskId: "a",
      type: "task_moved_to_next_action",
      eventAt: at("2026-03-01"),
      eventDate: "2026-03-01",
    } as TaskEvent;

    expect(find(report(tasks, { events: [entered] }), "stale_next_actions").value).toBe(1);
    expect(find(report(tasks), "stale_next_actions").value).toBe(0);
  });

  it("reports the densest deadline window and overloaded days", () => {
    const deadlines = ["2026-03-14", "2026-03-15", "2026-03-15", "2026-03-16"].map((date, index) =>
      task(`d${index}`, { deadline: date }),
    );
    const scheduled = Array.from({ length: 6 }, (_, index) =>
      task(`s${index}`, { bucket: "scheduled", scheduledFor: at("2026-03-12") }),
    );
    const planned = task("planned", { bucket: "planned", scheduledFor: at("2026-03-12") });
    const built = report([...deadlines, ...scheduled, planned]);

    expect(find(built, "deadline_cluster")).toMatchObject({ severity: "watch", value: 4 });
    expect(find(built, "scheduled_overload").items).toEqual([
      { type: "day", date: "2026-03-12", count: 6, taskIds: scheduled.map((row) => row.id) },
    ]);
  });

  it("puts what to watch first and picks a top with evidence", () => {
    const built = report([task("o", { deadline: "2026-03-01" })]);

    expect(built.top?.kind).toBe("overdue_deadlines");
    const severities = built.findings.map((finding) => finding.severity);
    expect(severities).toEqual(
      [...severities].sort((a, b) => (a === "watch" ? -1 : b === "watch" ? 1 : 0)),
    );
    expect(built.counts).toMatchObject({ nextAction: 1, inbox: 0, activeProjects: 0 });
  });

  it("counts changes of activity, not of segment", () => {
    const resumed = session("a", [
      segment("1", "t1", null, "09:00", "09:10"),
      segment("2", "t1", null, "09:15", "09:30"),
    ]);
    const backAndForth = session("b", [
      segment("1", "t1", null, "09:00", "09:05"),
      segment("2", "t2", null, "09:05", "09:10"),
      segment("3", "t1", null, "09:10", "09:15"),
    ]);
    const manual = session("c", [
      segment("1", null, "Email", "09:00", "09:05"),
      segment("2", null, " email", "09:05", "09:10"),
      segment("3", "t9", null, "09:10", "09:10"),
    ]);

    expect(activitySwitches(resumed, NOW)).toBe(0);
    expect(activitySwitches(backAndForth, NOW)).toBe(2);
    expect(activitySwitches(manual, NOW)).toBe(0);
  });

  it("judges focus only with enough sessions", () => {
    const fragmented = (index: number) =>
      session(`s${index}`, [
        segment("1", "t1", null, "09:00", "09:10"),
        segment("2", "t2", null, "09:10", "09:20"),
      ]);
    const few = report([], { sessions: [0, 1, 2].map(fragmented) });
    const enough = report([], { sessions: [0, 1, 2, 3, 4, 5, 6, 7].map(fragmented) });

    expect(find(few, "focus_fragmentation")).toMatchObject({
      severity: "info",
      meaningful: false,
    });
    expect(find(enough, "focus_fragmentation")).toMatchObject({ severity: "watch", value: 1 });
  });
});
