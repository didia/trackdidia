import { describe, expect, it } from "vitest";
import { createTaskFromInput } from "../lib/gtd/engine";
import { normalizeEstimate, suggestEstimateMinutes } from "./task-estimate";
import type { PomodoroSessionDetails, Task } from "./types";

const task = (id: string, overrides: Partial<Task> = {}): Task => ({
  ...createTaskFromInput({ id, title: id, projectId: "project:a" }),
  status: "completed",
  ...overrides,
});

const focus = (taskId: string, minutes: number): PomodoroSessionDetails => {
  const startedAt = "2026-03-02T09:00:00.000Z";
  const endedAt = new Date(Date.parse(startedAt) + minutes * 60_000).toISOString();
  return {
    kind: "focus",
    segments: [{ id: taskId, sessionId: taskId, taskId, title: null, startedAt, endedAt }],
  } as unknown as PomodoroSessionDetails;
};

const done = [10, 20, 33, 40, 200].map((minutes, index) => ({ id: `t${index}`, minutes }));
const tasks = done.map(({ id }) => task(id));
const sessions = done.map(({ id, minutes }) => focus(id, minutes));
const asked = { id: "new", projectId: "project:a" };

describe("suggestEstimateMinutes", () => {
  it("takes the median focus time of the project's finished tasks", () => {
    expect(suggestEstimateMinutes(asked, tasks, sessions)).toBe(35);
  });

  it("needs five finished tasks with focus time in the same project", () => {
    expect(suggestEstimateMinutes(asked, tasks.slice(1), sessions)).toBeNull();
    expect(suggestEstimateMinutes(asked, tasks, sessions.slice(1))).toBeNull();
    const open = [...tasks.slice(1), task("t0", { status: "active" })];
    expect(suggestEstimateMinutes(asked, open, sessions)).toBeNull();
    expect(suggestEstimateMinutes({ ...asked, projectId: null }, tasks, sessions)).toBeNull();
  });

  it("leaves recurring tasks out: a year of occurrences is not one long task", () => {
    const recurring = task("daily", { isRecurringInstance: true });
    const history = Array.from({ length: 40 }, () => focus("daily", 25));
    expect(suggestEstimateMinutes(asked, [...tasks, recurring], [...sessions, ...history])).toBe(
      35,
    );
  });

  it("keeps only whole minutes within a day", () => {
    expect(normalizeEstimate(30)).toBe(30);
    expect(normalizeEstimate(0)).toBeNull();
    expect(normalizeEstimate(12.5)).toBeNull();
    expect(normalizeEstimate(2000)).toBeNull();
    expect(normalizeEstimate(undefined)).toBeNull();
  });
});
