import { beforeEach, describe, expect, it } from "vitest";
import { createEmptyAnnualGoal, updateAnnualGoalEvaluation } from "../../domain/annual-goals";
import { createEmptyWeeklyReview } from "../../domain/weekly-review";
import { getTodayDate, addDays, getWeekStartSunday } from "../date";
import { MemoryRepository } from "../storage/memory-repository";
import { seedTestClient, TEST_CLIENT_ID } from "./test-client";
import { type BridgeAccess, callBridgeTool, toolsFor } from "./tools";

const access: BridgeAccess = {
  clientId: TEST_CLIENT_ID,
  scopes: ["capture", "organize", "tasks", "day"],
  sections: ["names", "tasks", "metrics", "principles", "goals"],
  decide: () => ({ kind: "apply", report: false }),
};

const parse = (outcome: { result: unknown }) =>
  JSON.parse((outcome.result as { content: { text: string }[] }).content[0].text);

describe("preparing the day through the bridge", () => {
  let repository: MemoryRepository;
  const today = getTodayDate();
  const call = async (name: string, args: unknown = {}, as: BridgeAccess = access) =>
    parse(await callBridgeTool(repository, name, args, as));
  const outcomes = async (name: string, args: unknown, as: BridgeAccess = access) =>
    (await call(name, args, as)).outcomes;

  const task = (title: string) => repository.createTask({ title, bucket: "next_action" });
  const picked = async () => (await repository.getSettings()).todayPriorities;
  const pending = async () => repository.listAssistantActions({ status: ["proposed"] });

  beforeEach(async () => {
    repository = new MemoryRepository();
    await repository.initialize();
    await seedTestClient(repository);
  });

  it("sets priorities when none were picked, proposes over yours, and undoes", async () => {
    const [first, second] = [await task("Un"), await task("Deux")];

    const [applied] = await outcomes("set_day_priorities", {
      taskIds: [first.id],
      reason: "Demandé",
    });
    expect(applied.status).toBe("applied");
    expect(await picked()).toEqual({ date: today, taskIds: [first.id] });

    // Planning tomorrow leaves today's alone.
    const [ahead] = await outcomes("set_day_priorities", {
      date: addDays(today, 1),
      taskIds: [second.id],
      reason: "Demain",
    });
    expect(ahead.status).toBe("applied");
    expect(await picked()).toEqual({ date: today, taskIds: [first.id] });
    expect((await repository.getSettings()).upcomingPriorities).toEqual({
      date: addDays(today, 1),
      taskIds: [second.id],
    });

    // Another day would take tomorrow's place: you decide.
    const [later] = await outcomes("set_day_priorities", {
      date: addDays(today, 2),
      taskIds: [first.id],
      reason: "Après-demain",
    });
    expect(later.status).toBe("proposed");

    expect(await repository.undoAssistantActions([applied.actionId])).toMatchObject([
      { status: "undone" },
    ]);
    expect((await picked()).taskIds).toEqual([]);

    // Asked again after the undo, it is a new change, not a repeat of the undone one.
    const [again] = await outcomes("set_day_priorities", {
      taskIds: [first.id],
      reason: "Demandé",
    });
    expect(again.status).toBe("applied");
    expect((await picked()).taskIds).toEqual([first.id]);
  });

  it("records a value again once it was cleared", async () => {
    const record = () => outcomes("record_metrics", { values: [{ metric: "pushups", value: 5 }] });
    await record();
    await repository.patchDailyEntry(today, { metrics: { pushups: null } });

    const [again] = await record();

    expect(again.status).toBe("applied");
    expect((await repository.getDailyEntry(today))?.metrics.pushups).toBe(5);
  });

  it("keeps what an evaluation does not give, and puts it back on undo", async () => {
    const goal = await repository.saveAnnualGoal(createEmptyAnnualGoal({ title: "Lire" }));
    const month = today.slice(0, 7);
    await repository.saveAnnualGoal(
      updateAnnualGoalEvaluation(goal, month, { score: 80, notes: "Les miennes" }),
    );
    const held = async () => (await repository.listAnnualGoals())[0].evaluations[month];

    const [result] = await outcomes("propose_review_items", {
      items: [{ type: "goal_evaluation", goalId: goal.id, month, blockers: "Nouveau" }],
    });
    await repository.decideAssistantAction(result.actionId, "accept");
    expect(await held()).toMatchObject({ score: 80, notes: "Les miennes", blockers: "Nouveau" });

    expect(await repository.undoAssistantActions([result.actionId])).toMatchObject([
      { status: "undone" },
    ]);
    expect(await held()).toMatchObject({ score: 80, notes: "Les miennes", blockers: "" });
  });

  it("never overwrites a value entered since the question was asked", async () => {
    const [asked] = await outcomes("ask_user", {
      questions: [{ metric: "pushups", question: "Combien de pompes ?" }],
    });
    await repository.patchDailyEntry(today, { metrics: { pushups: 3 } });

    expect(await repository.answerAssistantQuestion(asked.actionId, 9)).toMatchObject({
      status: "invalid",
      reason: "already answered",
    });
    expect((await repository.getDailyEntry(today))?.metrics.pushups).toBe(3);
  });

  it("asks nothing about a day to come, and keeps one draft per note", async () => {
    const [future] = await outcomes("ask_user", {
      questions: [{ date: addDays(today, 3), metric: "pushups", question: "Combien ?" }],
    });
    expect(future.status).toBe("invalid");

    const draft = (text: string) =>
      outcomes("propose_notes", { notes: [{ review: "daily", field: "tomorrowFocus", text }] });
    await draft("Première");
    await draft("Seconde");

    const waiting = await repository.listAssistantActions({ status: ["proposed"] });
    expect(waiting.map((action) => action.request)).toMatchObject([{ text: "Seconde" }]);
  });

  it("answers get_day with your questions without the tasks section", async () => {
    await outcomes("ask_user", { questions: [{ metric: "pushups", question: "Combien ?" }] });

    const day = await call("get_day", {}, { ...access, sections: ["metrics"] });

    expect(day.questions).toMatchObject([{ question: "Combien ?", status: "proposed" }]);
  });

  it("refuses priorities that are unknown, too many or in the past", async () => {
    const one = await task("Un");
    const [unknown] = await outcomes("set_day_priorities", { taskIds: ["nope"], reason: "x" });
    const [past] = await outcomes("set_day_priorities", {
      date: addDays(today, -1),
      taskIds: [one.id],
      reason: "x",
    });

    expect([unknown.status, past.status]).toEqual(["invalid", "invalid"]);
    expect(
      await call("set_day_priorities", { taskIds: ["a", "b", "c", "d"], reason: "x" }),
    ).toHaveProperty("error");
  });

  it("records values you gave, never one the app calculates, and undoes them", async () => {
    const results = await outcomes("record_metrics", {
      values: [
        { metric: "pushups", value: 40 },
        { metric: "pomodoris", value: 5 },
        { metric: "qualiteSommeil", value: 400 },
      ],
    });

    expect(results.map((result: { status: string }) => result.status)).toEqual([
      "applied",
      "invalid",
      "invalid",
    ]);
    expect((await repository.getDailyEntry(today))?.metrics.pushups).toBe(40);
    await repository.undoAssistantActions([results[0].actionId]);
    expect((await repository.getDailyEntry(today))?.metrics.pushups).toBeNull();
  });

  it("gives a scheduled client no way to record a value", async () => {
    await seedTestClient(repository, "loop");
    await repository.updateSettings((current) => ({ ...current, assistantLoopsEnabled: true }));
    const loop: BridgeAccess = { ...access, requiresRun: true };
    const { runId } = await call("start_run", { kind: "evening" }, loop);

    expect(toolsFor(loop).map((tool) => tool.name)).not.toContain("record_metrics");
    const [refused] = await outcomes(
      "record_metrics",
      { runId, values: [{ metric: "pushups", value: 1 }] },
      loop,
    );
    expect(refused.status).toBe("denied");
  });

  it("only proposes notes, applies the one you accept and never the night reflection", async () => {
    const results = await outcomes("propose_notes", {
      notes: [
        { review: "daily", field: "tomorrowFocus", text: "Finir le dossier" },
        { review: "weekly", weekStart: today, field: "bilan", text: "Semaine calme" },
        { review: "daily", field: "nightReflection", text: "Non" },
      ],
    });
    expect(results.map((result: { status: string }) => result.status)).toEqual([
      "proposed",
      "proposed",
      "invalid",
    ]);
    expect(await repository.getDailyEntry(today)).toBeNull();

    await repository.decideAssistantAction(results[0].actionId, "accept");
    await repository.decideAssistantAction(results[1].actionId, "accept");
    expect((await repository.getDailyEntry(today))?.tomorrowFocus).toBe("Finir le dossier");
    const week = await repository.getWeeklyReview(getWeekStartSunday(today));
    expect(week?.notes.bilan).toBe("Semaine calme");

    await repository.undoAssistantActions([results[0].actionId]);
    expect((await repository.getDailyEntry(today))?.tomorrowFocus).toBe("");
  });

  it("leaves a section you wrote alone in a scheduled run", async () => {
    const week = getWeekStartSunday(today);
    const review = createEmptyWeeklyReview(week);
    review.notes.bilan = "Déjà écrit";
    await repository.saveWeeklyReview(review);
    const note = { review: "weekly", weekStart: week, field: "bilan", text: "Brouillon" };

    const run = await repository.startAssistantRun({
      clientId: TEST_CLIENT_ID,
      kind: "weekly",
      scopeKey: week,
    });
    const [scheduled] = await outcomes(
      "propose_notes",
      { notes: [note], runId: run.id },
      { ...access, requiresRun: true },
    );
    expect(scheduled).toMatchObject({
      status: "invalid",
      reason: "The user already wrote this section.",
    });
    expect(await pending()).toHaveLength(0);

    // Asked in a conversation, a rewrite is still offered.
    const [asked] = await outcomes("propose_notes", { notes: [note] });
    expect(asked.status).toBe("proposed");
  });

  it("proposes review items and creates them once accepted", async () => {
    const goal = await repository.saveAnnualGoal(createEmptyAnnualGoal({ title: "Lire" }));
    const month = today.slice(0, 7);
    const results = await outcomes("propose_review_items", {
      items: [
        { type: "weekly_objective", weekStart: today, title: "Trois séances" },
        { type: "goal_evaluation", goalId: goal.id, month, score: 60, notes: "En route" },
        { type: "memory", kind: "preference", statement: "Préfère le matin" },
      ],
    });
    expect(results.map((result: { status: string }) => result.status)).toEqual([
      "proposed",
      "proposed",
      "proposed",
    ]);
    expect(await repository.listWeeklyObjectives()).toEqual([]);

    for (const result of results) {
      await repository.decideAssistantAction(result.actionId, "accept");
    }

    expect(await repository.listWeeklyObjectives()).toMatchObject([
      { title: "Trois séances", startsOnWeekStartDate: getWeekStartSunday(today) },
    ]);
    const [saved] = await repository.listAnnualGoals();
    expect(saved.evaluations[month]).toMatchObject({ score: 60, notes: "En route" });
    expect(await repository.listAiMemories()).toMatchObject([{ statement: "Préfère le matin" }]);
  });

  it("asks, saves your answers as your own entries, and reports them to the asker", async () => {
    const stuck = await task("Bloquée");
    const asked = await outcomes("ask_user", {
      questions: [
        { metric: "pushups", question: "Combien de pompes ?" },
        { principle: "ecriture", question: "As-tu écrit ?" },
        { taskId: stuck.id, question: "Qu'est-ce qui bloque ?" },
      ],
    });
    expect(asked.map((result: { status: string }) => result.status)).toEqual([
      "proposed",
      "proposed",
      "proposed",
    ]);
    const [metric, principle, about] = asked.map((result: { actionId: string }) => result.actionId);

    expect(await repository.answerAssistantQuestion(metric, "beaucoup")).toMatchObject({
      status: "invalid",
    });
    await repository.answerAssistantQuestion(metric, 12);
    await repository.answerAssistantQuestion(principle, true);
    await repository.answerAssistantQuestion(about, "Une réponse attendue");

    const entry = await repository.getDailyEntry(today);
    expect(entry?.metrics.pushups).toBe(12);
    expect(entry?.principleChecks.ecriture).toBe(true);
    const [updated] = await repository.listTasks();
    expect(updated.notes).toBe("Qu'est-ce qui bloque ?\n→ Une réponse attendue");
    const day = await call("get_day", {});
    expect(day.questions.map((question: { answer: unknown }) => question.answer)).toEqual(
      expect.arrayContaining([12, true, "Une réponse attendue"]),
    );
    expect(await pending()).toEqual([]);
  });

  it("does not ask twice or about what is answered, and holds three open questions", async () => {
    await repository.patchDailyEntry(today, { metrics: { course: 3 } });
    const { runId } = await call("start_run", { kind: "evening" });
    const first = await outcomes("ask_user", {
      runId,
      questions: [
        { metric: "course", question: "Course ?" },
        { metric: "pushups", question: "Pompes ?" },
        { metric: "pushups", question: "Encore les pompes ?" },
      ],
    });
    expect(first.map((result: { status: string }) => result.status)).toEqual([
      "invalid",
      "proposed",
      "invalid",
    ]);
    const more = await outcomes("ask_user", {
      runId,
      questions: ["marche", "tempsEcranTelephone", "depenseCalorique"].map((metric) => ({
        metric,
        question: "?",
      })),
    });
    expect(more.map((result: { status: string }) => result.status)).toEqual([
      "proposed",
      "proposed",
      "suppressed",
    ]);
  });

  it("asks only about what the client may read and see", async () => {
    const [blind] = await outcomes(
      "ask_user",
      { questions: [{ principle: "ecriture", question: "?" }] },
      { ...access, sections: ["names", "tasks"] },
    );
    await repository.saveContext({
      id: "context:personal",
      name: "Personal",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    const hidden = await repository.createTask({
      title: "SENTINEL",
      bucket: "next_action",
      contextIds: ["context:personal"],
    });
    await repository.updateSettings((current) => ({
      ...current,
      llmBridgeExcludedContextIds: ["context:personal"],
    }));
    const asked = await outcomes("ask_user", { questions: [{ taskId: hidden.id, question: "?" }] });
    const set = await outcomes("set_day_priorities", { taskIds: [hidden.id], reason: "x" });

    expect(blind.status).toBe("invalid");
    expect(asked[0]).toMatchObject({ status: "invalid", reason: "task not found" });
    expect(set[0]).toMatchObject({ status: "invalid", reason: "task not found" });
    expect(await pending()).toEqual([]);
  });

  it("takes an order that fits the work day and refuses one that does not", async () => {
    const monday = addDays(getWeekStartSunday(today), 8);
    const long = async (title: string) =>
      repository.saveTask({ ...(await task(title)), estimateMinutes: 240 });
    const [first, second] = [await long("Un"), await long("Deux")];
    // A day to come has its own slot: today's plan is not replaced.
    const stored = async () => (await repository.getSettings()).upcomingDayPlan;

    const refused = await call("propose_day_plan", {
      date: monday,
      taskIds: [first.id, second.id],
      reason: "Ordre",
    });
    expect(refused).toMatchObject({ status: "refused", leftOver: [second.id] });
    // No clock time and no free minutes: the calendar is not the client's to read.
    expect(Object.keys(refused).sort()).toEqual(["leftOver", "reason", "status"]);
    expect((await stored()).date).toBe("");

    // A Saturday is not worked.
    const saturday = await call("propose_day_plan", {
      date: addDays(monday, 5),
      taskIds: [first.id],
      reason: "Ordre",
    });
    expect(saturday).toMatchObject({ status: "refused", reason: "not a work day" });

    const [taken] = await outcomes("propose_day_plan", {
      date: monday,
      taskIds: [first.id],
      reason: "Ordre",
    });
    expect(taken.status).toBe("applied");
    expect(await stored()).toEqual({ date: monday, taskIds: [first.id], note: "Ordre" });

    expect(taken).not.toHaveProperty("blocks");

    await repository.undoAssistantActions([taken.actionId]);
    expect((await stored()).taskIds).toEqual([]);
  });

  it("refuses every day tool to a client without the day scope", () => {
    const names = toolsFor({ ...access, scopes: ["capture"] }).map((tool) => tool.name);
    for (const name of [
      "set_day_priorities",
      "propose_day_plan",
      "record_metrics",
      "propose_notes",
      "ask_user",
    ]) {
      expect(names).not.toContain(name);
    }
  });
});
