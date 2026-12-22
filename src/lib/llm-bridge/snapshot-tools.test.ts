import { beforeEach, describe, expect, it, vi } from "vitest";
import { createEmptyDailyEntry } from "../../domain/daily-entry";
import { ASSISTANT_SECTIONS } from "../../domain/assistant/rights";
import type { AssistantAction } from "../../domain/assistant/types";
import { addDays, getTodayDate, getWeekStartSunday } from "../date";
import { MemoryRepository } from "../storage/memory-repository";
import type { AppRepository } from "../storage/repository";
import { capAnswer, MAX_ANSWER_BYTES } from "./snapshots/cap";
import { type BridgeAccess, callBridgeTool } from "./tools";

const access: BridgeAccess = {
  clientId: "assistant-client:test",
  scopes: [],
  sections: [...ASSISTANT_SECTIONS],
  decide: (action) =>
    action === "add_to_inbox" ? { kind: "apply", report: false } : { kind: "propose" },
};

const READS = ["get_day", "get_week", "get_goals", "get_assistant_context"] as const;

const ALLOWED = new Set([
  "getSettings",
  "listTasks",
  "listProjects",
  "listContexts",
  "listTaskEvents",
  "listDailyEntryViews",
  "listDailyEntriesInRange",
  "computeWeeklyReviewSummary",
  "getRescueTimeSnapshotCache",
  "getWeeklyReview",
  "listWeeklyObjectives",
  "getWeeklyObjectiveResults",
  "listAiProposalsSince",
  "listAiMessagesSince",
  "listAssistantActions",
  "listAiMemories",
  "computeAnnualGoalSnapshots",
]);

const text = (outcome: { result: unknown }) =>
  (outcome.result as { content: { text: string }[] }).content[0].text;
const parse = (outcome: { result: unknown }) => JSON.parse(text(outcome));

describe("day, week, goals and context reads", () => {
  let repository: MemoryRepository;
  const today = getTodayDate();
  const call = (name: string, args: unknown = {}, as: BridgeAccess = access) =>
    callBridgeTool(repository, name, args, as);

  beforeEach(async () => {
    repository = new MemoryRepository();
    await repository.initialize();
    const entry = createEmptyDailyEntry(today);
    await repository.saveDailyEntry({
      ...entry,
      metrics: { ...entry.metrics, course: 3 },
      morningIntention: "SENTINEL-intention",
    });
  });

  it("gives each metric its value and source, and null rather than zero", async () => {
    const day = parse(await call("get_day"));

    const metric = (key: string) =>
      day.metrics.find((candidate: { key: string }) => candidate.key === key);
    expect(metric("course")).toMatchObject({ value: 3, source: "explicit" });
    expect(metric("pomodoris")).toMatchObject({ value: 0, source: "pomodoro" });
    expect(metric("marche")).toMatchObject({ value: null, source: "missing" });
    expect(day.principles.disciplineScore).toBeNull();
    expect(day.notes.morningIntention).toBe("SENTINEL-intention");
    expect(day.withheld).toBeUndefined();
  });

  it("leaves an unticked section out and names it", async () => {
    const day = await call("get_day", {}, { ...access, sections: ["names", "tasks", "metrics"] });

    expect(text(day)).not.toContain("SENTINEL");
    expect(parse(day).principles).toBeUndefined();
    expect(parse(day).withheld).toEqual(["principles", "recent_notes"]);
  });

  it("treats a day before yesterday as the journal", async () => {
    const old = addDays(today, -2);
    await repository.saveDailyEntry({
      ...createEmptyDailyEntry(old),
      nightReflection: "SENTINEL-old",
    });

    const day = await call(
      "get_day",
      { date: old },
      { ...access, sections: ["metrics", "recent_notes"] },
    );

    expect(text(day)).not.toContain("SENTINEL");
    expect(parse(day).withheld).toContain("journal");
  });

  it("lists what is due, late and done, without hidden tasks", async () => {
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
    await repository.createTask({ title: "due", bucket: "next_action", deadline: today });
    await repository.createTask({
      title: "late",
      bucket: "next_action",
      deadline: addDays(today, -1),
    });
    const done = await repository.createTask({ title: "done", bucket: "next_action" });
    await repository.completeTask(done.id);
    await repository.createTask({
      title: "SENTINEL-hidden",
      bucket: "next_action",
      deadline: today,
      contextIds: ["context:personal"],
    });

    const day = await call("get_day");
    const titles = (list: { title: string }[]) => list.map((task) => task.title);

    expect(titles(parse(day).tasks.due)).toEqual(["due"]);
    expect(titles(parse(day).tasks.late)).toEqual(["late"]);
    expect(titles(parse(day).tasks.done)).toEqual(["done"]);
    expect(text(day)).not.toContain("SENTINEL-hidden");
    expect(text(await call("get_week"))).not.toContain("SENTINEL-hidden");
  });

  it("gives the week the same score as the review, and null for what was never recorded", async () => {
    const entry = createEmptyDailyEntry(today);
    await repository.saveDailyEntry({
      ...entry,
      principleChecks: { ...entry.principleChecks, respectTrc: true },
    });
    const week = parse(await call("get_week"));
    const summary = await repository.computeWeeklyReviewSummary(getWeekStartSunday(today));

    expect(week.days).toHaveLength(7);
    expect(week.scores.weeklyScorePercent).toBe(Math.round(summary.weeklyScore * 100));
    expect(week.scores.sleepQualityPercent).toBeNull();
    expect(week.review.status).toBeNull();
  });

  it("tells the client what it may do, without personal memories it may not read", async () => {
    const context = parse(
      await call("get_assistant_context", {}, { ...access, sections: ["names"] }),
    );

    expect(context.autonomy).toMatchObject({ add_to_inbox: "apply", complete_task: "propose" });
    expect(context.profile).toBe("personal");
    expect(context.limitsPerRun.applied).toBe(40);
    expect(context.memories).toBeUndefined();
    expect(context.withheld).toEqual(["memories"]);
  });

  it("reads no health record, finance or secret method", async () => {
    const guarded = new Proxy(repository, {
      get(target, key) {
        const value = Reflect.get(target, key, target);
        if (typeof value !== "function") return value;
        if (!ALLOWED.has(String(key))) {
          return () => {
            throw new Error(`forbidden read: ${String(key)}`);
          };
        }
        return value.bind(target);
      },
    }) as AppRepository;

    for (const name of READS) {
      const outcome = await callBridgeTool(guarded, name, {}, access);
      expect(text(outcome), name).not.toContain("forbidden read");
      expect(outcome.mutated, name).toBe(false);
    }
  });

  it("cuts the longest lists past the size cap, and says which", () => {
    const answer = capAnswer({
      short: [1, 2],
      tasks: { late: Array.from({ length: 5_000 }, (_, index) => ({ id: `task-${index}` })) },
    });

    expect(JSON.stringify(answer, null, 2).length).toBeLessThanOrEqual(MAX_ANSWER_BYTES);
    expect(answer.cut).toEqual(["tasks.late"]);
    expect(answer.short).toEqual([1, 2]);
  });

  it("says nothing about principles without their section", async () => {
    const entry = createEmptyDailyEntry(today);
    await repository.saveDailyEntry({
      ...entry,
      principleChecks: { ...entry.principleChecks, respectTrc: true },
    });

    const week = await call("get_week", {}, { ...access, sections: ["metrics"] });

    expect(text(week)).not.toMatch(/trc|principleDays|discipline|weeklyScore|localAxes/i);
    expect(parse(week).withheld).toContain("principles");
  });

  it("leaves a day to come blank, with no version for a day never stored", async () => {
    const tomorrow = addDays(today, 1);

    const day = parse(await call("get_day", { date: tomorrow }));

    expect(day.metrics.every((metric: { value: unknown }) => metric.value === null)).toBe(true);
    expect(day.taskCompletionPercent).toBeNull();
    expect(day.updatedAt).toBeNull();
    expect(parse(await call("get_day")).updatedAt).not.toBeNull();
  });

  it("gives a reason only to its author, and nothing about a hidden task", async () => {
    await repository.saveContext({
      id: "context:personal",
      name: "Personal",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    const task = await repository.createTask({ title: "shown", bucket: "next_action" });
    const hidden = await repository.createTask({
      title: "kept",
      bucket: "next_action",
      contextIds: ["context:personal"],
    });
    const propose = (id: string, clientId: string, taskId: string, reason: string) =>
      ({
        id,
        idempotencyKey: id,
        runId: null,
        clientId,
        actionType: "complete_task" as const,
        request: { type: "complete_task" as const, taskId, expectedUpdatedAt: task.updatedAt },
        reason,
        status: "proposed" as const,
        decisionReason: null,
        targetTable: null,
        targetId: null,
        before: null,
        after: null,
        createdAt: new Date().toISOString(),
        decidedAt: null,
        appliedAt: null,
        expiresAt: null,
      }) as unknown as AssistantAction;
    vi.spyOn(repository, "listAssistantActions").mockImplementation(async (filter) =>
      filter?.status?.includes("dismissed")
        ? [propose("refused", access.clientId as string, hidden.id, "SENTINEL-refused")]
        : [
            propose("other", "assistant-client:other", task.id, "SENTINEL-other"),
            propose("own", access.clientId as string, task.id, "mine"),
            propose("hidden", access.clientId as string, hidden.id, "SENTINEL-hidden"),
          ],
    );
    await repository.updateSettings((current) => ({
      ...current,
      llmBridgeExcludedContextIds: ["context:personal"],
    }));

    const day = await call("get_day");
    const context = await call("get_assistant_context");

    expect(parse(day).openProposals.map((proposal: { id: string }) => proposal.id)).toEqual([
      "other",
      "own",
    ]);
    expect(parse(day).openProposals[1].reason).toBe("mine");
    expect(text(day)).not.toMatch(/SENTINEL-(other|hidden|refused)/);
    expect(text(context)).not.toContain("SENTINEL");
  });

  it("ends and stays under the cap when what is large is text", () => {
    const answer = capAnswer({
      a: [1, 2, 3],
      b: [1, 2, 3],
      notes: { morning: "x".repeat(70_000) },
      withheld: ["journal", "tasks"],
    });

    expect(JSON.stringify(answer, null, 2).length).toBeLessThanOrEqual(MAX_ANSWER_BYTES);
    expect(answer.cut).toEqual(["notes.morning"]);
    expect(answer.a).toEqual([1, 2, 3]);
    expect(answer.withheld).toEqual(["journal", "tasks"]);

    const many = capAnswer({ notes: Array.from({ length: 2 }, () => "y".repeat(100_000)) });
    expect(JSON.stringify(many, null, 2).length).toBeLessThanOrEqual(MAX_ANSWER_BYTES);
  });
});
