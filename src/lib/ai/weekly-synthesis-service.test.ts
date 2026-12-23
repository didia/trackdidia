import { createEmptyDailyEntry, defaultAppSettings, updateNote } from "../../domain/daily-entry";
import type { Task } from "../../domain/types";
import { buildWeekDates } from "../../domain/weekly-review";
import { MemoryRepository } from "../storage/memory-repository";
import { buildWeeklySnapshot, type WeeklySnapshotInputs } from "./context/weekly-snapshot";
import type { AiProvider } from "./provider";
import { WeeklySynthesisService } from "./weekly-synthesis-service";

const buildWeeklyInputs = (weekStartDate = "2026-08-02"): WeeklySnapshotInputs => {
  const weekDates = [
    "2026-08-02",
    "2026-08-03",
    "2026-08-04",
    "2026-08-05",
    "2026-08-06",
    "2026-08-07",
    "2026-08-08",
  ];
  const weekEntries = weekDates.map((date) => {
    let entry = createEmptyDailyEntry(date);
    entry = updateNote(entry, "morningIntention", `Intention ${date}`);
    return entry;
  });

  return {
    weekStartDate: buildWeekDates(weekStartDate),
    summary: {
      weekStartDate: buildWeekDates(weekStartDate),
      weekEndDate: "2026-08-08",
      sleepAverage: 80,
      sleepQuality: 80,
      trcDaysRespected: 5,
      respectTrc: (5 / 7) * 100,
      screenTimeTotalMinutes: 700,
      phoneScreenTime: 90,
      pomodorisTotal: 20,
      pomodoris: 70,
      disciplineAverage: 0.8,
      discipline: 80,
      tasksAddedTotal: 10,
      tasksCompletedTotal: 8,
      tasksCompletionRate: 80,
      calorieAverage: 3000,
      physicalActivity: 78,
      productivityPulse: null,
      rescueTimeGoalsScore: null,
      weeklyScore: 0.75,
      days: [],
    },
    weekEntries,
    historyEntries: weekEntries,
    review: null,
    tasks: [],
    projects: [],
    pomodoroTaskSummaries: [],
    completedFocusSessionCount: 0,
    productivityPulse: null,
    rescueTimeGoalsScore: null,
    rescueTimeGoalItems: [],
    rescuetimeConfigured: false,
    now: "2026-08-08T12:00:00.000Z",
  };
};

describe("buildWeeklySnapshot redaction", () => {
  it("sends the RescueTime vocabulary only with structure scope", () => {
    const inputs = {
      ...buildWeeklyInputs(),
      rescueTimeVocabulary: { category: ["Writing"], activity: ["texshop"] },
    };

    expect(buildWeeklySnapshot(inputs, "metrics").rescueTimeVocabulary).toBeUndefined();
    expect(buildWeeklySnapshot(inputs, "metrics_and_structure").rescueTimeVocabulary).toEqual({
      category: ["Writing"],
      activity: ["texshop"],
    });
  });

  it("omits review notes below full scope", () => {
    const inputs = buildWeeklyInputs();
    inputs.review = {
      weekStartDate: inputs.weekStartDate,
      weekEndDate: inputs.summary.weekEndDate,
      status: "draft",
      notes: {
        bilan: "Notes libres",
        budget: "",
        tempsEtPlan: "",
        collecte: "",
        calendrier: "",
        gtd: "",
        alignement: "",
        dimanche: "",
      },
      ritualChecklist: {
        bilan: false,
        budget: false,
        tempsEtPlan: false,
        collecte: false,
        calendrier: false,
        gtd: false,
        alignement: false,
        dimanche: false,
      },
      updatedAt: "2026-08-08T12:00:00.000Z",
    };

    const metricsSnapshot = buildWeeklySnapshot(inputs, "metrics");
    const fullSnapshot = buildWeeklySnapshot(inputs, "full");

    expect(metricsSnapshot.notes).toBeUndefined();
    expect(fullSnapshot.notes?.bilan).toBe("Notes libres");
  });
});

describe("WeeklySynthesisService", () => {
  it("returns local synthesis when AI is disabled", async () => {
    const provider: AiProvider = {
      generateStructured: vi.fn(),
    };
    const repository = new MemoryRepository();
    await repository.initialize();
    const service = new WeeklySynthesisService(provider);
    const settings = defaultAppSettings();

    const result = await service.buildSynthesis(repository, {
      weekStartDate: "2026-08-02",
      settings,
      snapshotInputs: buildWeeklyInputs(),
      trigger: "explicit",
    });

    expect(result.source).toBe("local");
    expect(result.synthesis.weakestAxes).toHaveLength(2);
    expect(provider.generateStructured).not.toHaveBeenCalled();
  });

  it("keeps one set of pending drafts after two failures", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const service = new WeeklySynthesisService({
      generateStructured: vi.fn().mockRejectedValue(new Error("down")),
    });
    const settings = { ...defaultAppSettings(), aiEnabled: true, aiApiKey: "cle-inventee" };
    // The second attempt sees other data, so it has another input hash.
    const build = (aiPayloadScope: "metrics" | "full") =>
      service.buildSynthesis(repository, {
        weekStartDate: "2026-08-02",
        settings: { ...settings, aiPayloadScope },
        snapshotInputs: buildWeeklyInputs(),
        trigger: "explicit",
        bypassCache: true,
      });
    const first = await build("metrics");
    expect(first.proposals.length).toBeGreaterThan(0);
    const second = await build("full");

    expect(second.source).toBe("fallback");
    expect(second.message.inputHash).not.toBe(first.message.inputHash);
    expect(await repository.listAiProposals(first.message.id)).toEqual([]);
    expect(await repository.listAiProposals(second.message.id)).toHaveLength(
      second.proposals.length,
    );
    expect(second.proposals.length).toBeGreaterThan(0);
  });

  it("persists local proposals on auto trigger when AI is disabled", async () => {
    const provider: AiProvider = {
      generateStructured: vi.fn(),
    };
    const repository = new MemoryRepository();
    await repository.initialize();
    const service = new WeeklySynthesisService(provider);
    const settings = defaultAppSettings();
    const snapshotInputs = buildWeeklyInputs();

    const first = await service.buildSynthesis(repository, {
      weekStartDate: "2026-08-02",
      settings,
      snapshotInputs,
      trigger: "auto",
    });

    expect(first.source).toBe("local");
    const persisted = await repository.listAiProposals(first.message.id);
    expect(persisted.length).toBeGreaterThan(0);

    const second = await service.buildSynthesis(repository, {
      weekStartDate: "2026-08-02",
      settings,
      snapshotInputs,
      trigger: "auto",
    });

    expect(second.source).toBe("local");
    expect(provider.generateStructured).not.toHaveBeenCalled();
  });

  it("uses cache on identical input hash", async () => {
    const provider: AiProvider = {
      generateStructured: vi.fn(async () => ({
        text: JSON.stringify({
          headline: "IA",
          scoreExplanation: "Score",
          strongestAxis: "Discipline",
          weakestAxes: ["Sommeil", "Pomodoris"],
          sectionDrafts: {},
          nextWeekObjectives: [],
          gtdActions: [],
        }),
        model: "test-model",
        usage: { tokensPrompt: 10, tokensCompletion: 20, latencyMs: 100 },
      })),
    };
    const repository = new MemoryRepository();
    await repository.initialize();
    const service = new WeeklySynthesisService(provider);
    const settings = defaultAppSettings();
    settings.aiEnabled = true;
    settings.aiApiKey = "secret";
    const snapshotInputs = buildWeeklyInputs();

    const first = await service.buildSynthesis(repository, {
      weekStartDate: "2026-08-02",
      settings,
      snapshotInputs,
      trigger: "explicit",
    });
    const second = await service.buildSynthesis(repository, {
      weekStartDate: "2026-08-02",
      settings,
      snapshotInputs,
      trigger: "explicit",
    });

    expect(first.source).toBe("ai");
    expect(second.source).toBe("cache");
    expect(provider.generateStructured).toHaveBeenCalledOnce();
  });

  it("allocates a fresh message id when bypassing cache after an ok result", async () => {
    const provider: AiProvider = {
      generateStructured: vi.fn(async () => ({
        text: JSON.stringify({
          headline: "IA",
          scoreExplanation: "Score",
          strongestAxis: "Discipline",
          weakestAxes: ["Sommeil", "Pomodoris"],
          sectionDrafts: {},
          nextWeekObjectives: [],
          gtdActions: [],
        }),
        model: "test-model",
        usage: { tokensPrompt: 10, tokensCompletion: 20, latencyMs: 100 },
      })),
    };
    const repository = new MemoryRepository();
    await repository.initialize();
    const service = new WeeklySynthesisService(provider);
    const settings = defaultAppSettings();
    settings.aiEnabled = true;
    settings.aiApiKey = "secret";
    const snapshotInputs = buildWeeklyInputs();

    const first = await service.buildSynthesis(repository, {
      weekStartDate: "2026-08-02",
      settings,
      snapshotInputs,
      trigger: "explicit",
    });
    const regenerated = await service.buildSynthesis(repository, {
      weekStartDate: "2026-08-02",
      settings,
      snapshotInputs,
      trigger: "explicit",
      bypassCache: true,
    });

    expect(regenerated.message.id).not.toBe(first.message.id);
    const episodes = await repository.listAiMessages("weekly_synthesis");
    expect(episodes.some((message) => message.id === first.message.id)).toBe(true);
    expect(episodes.some((message) => message.id === regenerated.message.id)).toBe(true);
  });

  it("retries after a persisted fallback instead of treating it as cache", async () => {
    const provider: AiProvider = {
      generateStructured: vi.fn(async () => ({
        text: JSON.stringify({
          headline: "IA",
          scoreExplanation: "Score",
          strongestAxis: "Discipline",
          weakestAxes: ["Sommeil", "Pomodoris"],
          sectionDrafts: {},
          nextWeekObjectives: [],
          gtdActions: [],
        }),
        model: "test-model",
        usage: { tokensPrompt: 1, tokensCompletion: 2, latencyMs: 3 },
      })),
    };
    const repository = new MemoryRepository();
    await repository.initialize();
    const service = new WeeklySynthesisService(provider);
    const settings = defaultAppSettings();
    settings.aiEnabled = true;
    settings.aiApiKey = "secret";
    const snapshotInputs = buildWeeklyInputs();

    await repository.saveAiMessage({
      id: "ai-message:fallback",
      surface: "weekly_synthesis",
      scopeKey: "2026-08-02",
      stance: null,
      kind: "weekly",
      inputHash: "ignored",
      promptVersion: "weekly_synthesis.v1",
      model: "test-model",
      status: "fallback",
      bodyJson: JSON.stringify({
        headline: "Fallback",
        scoreExplanation: "Local",
        strongestAxis: "Discipline",
        weakestAxes: ["Sommeil", "Pomodoris"],
        sectionDrafts: { bilan: "Old" },
        nextWeekObjectives: [],
        gtdActions: [],
      }),
      bodyText: "Fallback",
      deltaClass: null,
      notified: false,
      tokensPrompt: null,
      tokensCompletion: null,
      latencyMs: null,
      createdAt: "2026-08-08T12:00:00.000Z",
    });

    const result = await service.buildSynthesis(repository, {
      weekStartDate: "2026-08-02",
      settings,
      snapshotInputs,
      trigger: "auto",
    });

    expect(result.source).toBe("ai");
    expect(provider.generateStructured).toHaveBeenCalledOnce();
  });

  it("persists multiple section drafts through saveCoachPulseEpisode", async () => {
    const provider: AiProvider = {
      generateStructured: vi.fn(),
    };
    const repository = new MemoryRepository();
    await repository.initialize();
    const service = new WeeklySynthesisService(provider);
    const settings = defaultAppSettings();
    const snapshotInputs = buildWeeklyInputs();

    const result = await service.buildSynthesis(repository, {
      weekStartDate: "2026-08-02",
      settings,
      snapshotInputs,
      trigger: "auto",
    });

    const sectionDrafts = result.proposals.filter(
      (proposal) => proposal.type === "review_section_draft",
    );
    expect(sectionDrafts.length).toBeGreaterThanOrEqual(2);
  });

  it("cache misses when the local asOfDate changes", async () => {
    const provider: AiProvider = {
      generateStructured: vi.fn(async () => ({
        text: JSON.stringify({
          headline: "IA",
          scoreExplanation: "Score",
          strongestAxis: "Discipline",
          weakestAxes: ["Sommeil", "Pomodoris"],
          sectionDrafts: {},
          nextWeekObjectives: [],
          gtdActions: [],
        }),
        model: "test-model",
        usage: { tokensPrompt: 10, tokensCompletion: 20, latencyMs: 100 },
      })),
    };
    const repository = new MemoryRepository();
    await repository.initialize();
    const service = new WeeklySynthesisService(provider);
    const settings = defaultAppSettings();
    settings.aiEnabled = true;
    settings.aiApiKey = "secret";

    await service.buildSynthesis(repository, {
      weekStartDate: "2026-08-02",
      settings,
      snapshotInputs: { ...buildWeeklyInputs(), now: "2026-08-05T12:00:00" },
      trigger: "auto",
    });
    const nextDay = await service.buildSynthesis(repository, {
      weekStartDate: "2026-08-02",
      settings,
      snapshotInputs: { ...buildWeeklyInputs(), now: "2026-08-06T12:00:00" },
      trigger: "auto",
    });

    expect(nextDay.source).toBe("ai");
    expect(provider.generateStructured).toHaveBeenCalledTimes(2);
  });

  it("cache hits for an ended week when the calendar advances past Saturday", async () => {
    const provider: AiProvider = {
      generateStructured: vi.fn(async () => ({
        text: JSON.stringify({
          headline: "IA",
          scoreExplanation: "Score",
          strongestAxis: "Discipline",
          weakestAxes: ["Sommeil", "Pomodoris"],
          sectionDrafts: {},
          nextWeekObjectives: [],
          gtdActions: [],
        }),
        model: "test-model",
        usage: { tokensPrompt: 10, tokensCompletion: 20, latencyMs: 100 },
      })),
    };
    const repository = new MemoryRepository();
    await repository.initialize();
    const service = new WeeklySynthesisService(provider);
    const settings = defaultAppSettings();
    settings.aiEnabled = true;
    settings.aiApiKey = "secret";

    await service.buildSynthesis(repository, {
      weekStartDate: "2026-08-02",
      settings,
      snapshotInputs: { ...buildWeeklyInputs(), now: "2026-08-08T12:00:00" },
      trigger: "auto",
    });
    const afterWeekEnd = await service.buildSynthesis(repository, {
      weekStartDate: "2026-08-02",
      settings,
      snapshotInputs: { ...buildWeeklyInputs(), now: "2026-08-09T12:00:00" },
      trigger: "auto",
    });

    expect(afterWeekEnd.source).toBe("cache");
    expect(provider.generateStructured).toHaveBeenCalledOnce();
  });

  it("cache misses when RescueTime overlays are included versus omitted", async () => {
    const provider: AiProvider = {
      generateStructured: vi.fn(async () => ({
        text: JSON.stringify({
          headline: "IA",
          scoreExplanation: "Score",
          strongestAxis: "Discipline",
          weakestAxes: ["Sommeil", "Pomodoris"],
          sectionDrafts: {},
          nextWeekObjectives: [],
          gtdActions: [],
        }),
        model: "test-model",
        usage: { tokensPrompt: 10, tokensCompletion: 20, latencyMs: 100 },
      })),
    };
    const repository = new MemoryRepository();
    await repository.initialize();
    const service = new WeeklySynthesisService(provider);
    const settings = defaultAppSettings();
    settings.aiEnabled = true;
    settings.aiApiKey = "secret";
    const withoutRescueTime = buildWeeklyInputs();

    await service.buildSynthesis(repository, {
      weekStartDate: "2026-08-02",
      settings,
      snapshotInputs: withoutRescueTime,
      trigger: "auto",
    });
    const withRescueTime = await service.buildSynthesis(repository, {
      weekStartDate: "2026-08-02",
      settings,
      snapshotInputs: {
        ...withoutRescueTime,
        productivityPulse: 72,
        rescueTimeGoalsScore: 0.8,
        rescuetimeConfigured: true,
      },
      trigger: "explicit",
    });

    expect(withRescueTime.source).toBe("ai");
    expect(provider.generateStructured).toHaveBeenCalledTimes(2);
  });

  const staleTask: Task = {
    id: "task-stale",
    title: "Relancer le fournisseur",
    notes: "",
    status: "active",
    bucket: "next_action",
    contextIds: [],
    projectId: null,
    parentTaskId: null,
    scheduledFor: null,
    deadline: null,
    recurringTemplateId: null,
    recurrenceDueDate: null,
    isRecurringInstance: false,
    completedAt: null,
    recurrenceGroupId: null,
    pendingPastRecurrences: 0,
    plannedOrder: null,
    source: "manual",
    sourceExternalId: null,
    sourceUrl: null,
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
  };

  it("ignores a model-supplied taskTitle and persists the canonical task title instead", async () => {
    const provider: AiProvider = {
      generateStructured: vi.fn(async () => ({
        text: JSON.stringify({
          headline: "IA",
          scoreExplanation: "Score",
          strongestAxis: "Discipline",
          weakestAxes: ["Sommeil", "Pomodoris"],
          sectionDrafts: {},
          nextWeekObjectives: [],
          gtdActions: [
            {
              taskId: staleTask.id,
              taskTitle: "Un tout autre intitule",
              action: "drop",
              reason: "Stale",
            },
          ],
        }),
        model: "test-model",
        usage: { tokensPrompt: 10, tokensCompletion: 20, latencyMs: 100 },
      })),
    };
    const repository = new MemoryRepository();
    await repository.initialize();
    const service = new WeeklySynthesisService(provider);
    const settings = defaultAppSettings();
    settings.aiEnabled = true;
    settings.aiApiKey = "secret";
    const snapshotInputs = { ...buildWeeklyInputs(), tasks: [staleTask] };

    const result = await service.buildSynthesis(repository, {
      weekStartDate: "2026-08-02",
      settings,
      snapshotInputs,
      trigger: "explicit",
    });

    const gtdProposal = result.proposals.find((proposal) => proposal.type === "gtd_action");
    expect(gtdProposal).toBeDefined();
    const payload = JSON.parse(gtdProposal?.payloadJson ?? "{}");
    expect(payload.taskId).toBe(staleTask.id);
    expect(payload.taskTitle).toBe(staleTask.title);
  });

  it("snaps real RescueTime names and turns invented ones into manual objectives", async () => {
    const provider: AiProvider = {
      generateStructured: vi.fn(async () => ({
        text: JSON.stringify({
          headline: "IA",
          scoreExplanation: "Score",
          strongestAxis: "Discipline",
          weakestAxes: ["Sommeil", "Pomodoris"],
          sectionDrafts: {},
          nextWeekObjectives: [
            {
              title: "Ecrire",
              kind: "time",
              targetHours: 4,
              rescuetimeKind: "activity",
              rescuetimeThing: "TeXShop",
            },
            {
              title: "Optimisation Combinatoire - IFT-7020",
              kind: "time",
              targetHours: 5,
              rescuetimeKind: "activity",
              rescuetimeThing: "Optimisation Combinatoire - IFT-7020",
            },
          ],
          gtdActions: [],
        }),
        model: "test-model",
        usage: { tokensPrompt: 10, tokensCompletion: 20, latencyMs: 100 },
      })),
    };
    const repository = new MemoryRepository();
    await repository.initialize();
    const service = new WeeklySynthesisService(provider);
    const settings = defaultAppSettings();
    settings.aiEnabled = true;
    settings.aiApiKey = "secret";

    const result = await service.buildSynthesis(repository, {
      weekStartDate: "2026-08-02",
      settings,
      snapshotInputs: {
        ...buildWeeklyInputs(),
        rescueTimeVocabulary: { category: ["Writing"], activity: ["texshop"] },
      },
      trigger: "explicit",
    });

    const objectives = result.proposals
      .filter((proposal) => proposal.type === "weekly_objective")
      .map((proposal) => JSON.parse(proposal.payloadJson));
    expect(objectives[0]).toMatchObject({ kind: "time", rescuetimeThing: "texshop" });
    expect(objectives[1]).toMatchObject({
      kind: "manual",
      targetHours: null,
      rescuetimeKind: null,
      rescuetimeThing: null,
    });
  });

  it("drops a time objective that duplicates a RescueTime goal", async () => {
    const provider: AiProvider = {
      generateStructured: vi.fn(async () => ({
        text: JSON.stringify({
          headline: "IA",
          scoreExplanation: "Score",
          strongestAxis: "Discipline",
          weakestAxes: ["Sommeil", "Pomodoris"],
          sectionDrafts: {},
          nextWeekObjectives: [
            {
              title: "Relancer MagSelf sur les jours ouvres",
              kind: "time",
              targetHours: 2,
              rescuetimeKind: "activity",
              rescuetimeThing: "MagSelf",
            },
            {
              title: "Ecrire",
              kind: "time",
              targetHours: 4,
              rescuetimeKind: "activity",
              rescuetimeThing: "texshop",
            },
          ],
          gtdActions: [],
        }),
        model: "test-model",
        usage: { tokensPrompt: 10, tokensCompletion: 20, latencyMs: 100 },
      })),
    };
    const repository = new MemoryRepository();
    await repository.initialize();
    const service = new WeeklySynthesisService(provider);
    const settings = defaultAppSettings();
    settings.aiEnabled = true;
    settings.aiApiKey = "secret";

    const result = await service.buildSynthesis(repository, {
      weekStartDate: "2026-08-02",
      settings,
      snapshotInputs: {
        ...buildWeeklyInputs(),
        rescueTimeGoalItems: [
          {
            goalId: 2000470,
            title: "more than 25m on MagSelf (Weekdays)",
            isMore: true,
            actualHours: 2.9,
            weeklyTargetHours: 2.1,
            achievement: 1,
            scheduleLabel: "Weekdays",
          },
        ],
        rescueTimeVocabulary: { category: [], activity: ["texshop"] },
      },
      trigger: "explicit",
    });

    const titles = result.proposals
      .filter((proposal) => proposal.type === "weekly_objective")
      .map((proposal) => JSON.parse(proposal.payloadJson).title);
    expect(titles).toEqual(["Ecrire"]);
  });

  const seedOkWeeklySynthesis = async (
    repository: MemoryRepository,
    weekStartDate: string,
    headline = "IA",
  ) => {
    await repository.saveAiMessage({
      id: "ai-message:ok-prior",
      surface: "weekly_synthesis",
      scopeKey: weekStartDate,
      stance: null,
      kind: "weekly",
      inputHash: "prior-ok-hash",
      promptVersion: "weekly_synthesis.v2",
      model: "test-model",
      status: "ok",
      bodyJson: JSON.stringify({
        headline,
        scoreExplanation: "Score",
        strongestAxis: "Discipline",
        weakestAxes: ["Sommeil", "Pomodoris"],
        sectionDrafts: {},
        nextWeekObjectives: [],
        gtdActions: [],
      }),
      bodyText: headline,
      deltaClass: null,
      notified: false,
      tokensPrompt: 1,
      tokensCompletion: 2,
      latencyMs: 3,
      createdAt: "2026-08-08T12:00:00.000Z",
    });
  };

  it("returns last-good synthesis when the provider throws after a prior ok result", async () => {
    const provider: AiProvider = {
      generateStructured: vi.fn(async () => {
        throw new Error("Provider down");
      }),
    };
    const repository = new MemoryRepository();
    await repository.initialize();
    await seedOkWeeklySynthesis(repository, "2026-08-02", "Prior coach");
    const service = new WeeklySynthesisService(provider);
    const settings = defaultAppSettings();
    settings.aiEnabled = true;
    settings.aiApiKey = "secret";

    const beforeCount = (await repository.listAiMessages("weekly_synthesis")).length;
    const result = await service.buildSynthesis(repository, {
      weekStartDate: "2026-08-02",
      settings,
      snapshotInputs: buildWeeklyInputs(),
      trigger: "explicit",
    });

    expect(result.source).toBe("cache");
    expect(result.warning).toBe("Provider down");
    expect(result.synthesis.headline).toBe("Prior coach");
    expect(result.message.id).toBe("ai-message:ok-prior");

    const messages = await repository.listAiMessages("weekly_synthesis");
    expect(messages).toHaveLength(beforeCount + 1);
    const newFallback = messages.find(
      (message) => message.status === "fallback" && message.id !== "ai-message:fallback",
    );
    expect(newFallback).toBeDefined();
    expect(await repository.listAiProposals(newFallback!.id)).toEqual([]);
  });

  it("returns last-good synthesis when JSON stays unparseable after repair", async () => {
    const provider: AiProvider = {
      generateStructured: vi.fn(async () => ({
        text: "not json",
        model: "test-model",
        usage: { tokensPrompt: 1, tokensCompletion: 2, latencyMs: 3 },
      })),
    };
    const repository = new MemoryRepository();
    await repository.initialize();
    await seedOkWeeklySynthesis(repository, "2026-08-02", "Cached headline");
    const service = new WeeklySynthesisService(provider);
    const settings = defaultAppSettings();
    settings.aiEnabled = true;
    settings.aiApiKey = "secret";

    const result = await service.buildSynthesis(repository, {
      weekStartDate: "2026-08-02",
      settings,
      snapshotInputs: buildWeeklyInputs(),
      trigger: "explicit",
    });

    expect(result.source).toBe("cache");
    expect(result.warning).toBeTruthy();
    expect(result.synthesis.headline).toBe("Cached headline");
    expect(provider.generateStructured).toHaveBeenCalledTimes(2);

    const fallbackRows = (await repository.listAiMessages("weekly_synthesis")).filter(
      (message) => message.status === "fallback",
    );
    expect(fallbackRows).toHaveLength(1);
    expect(await repository.listAiProposals(fallbackRows[0]!.id)).toEqual([]);
  });

  it("still returns last-good synthesis when persisting the failure record is rejected", async () => {
    const provider: AiProvider = {
      generateStructured: vi.fn(async () => {
        throw new Error("Provider down");
      }),
    };
    const repository = new MemoryRepository();
    await repository.initialize();
    await seedOkWeeklySynthesis(repository, "2026-08-02");
    const saveSpy = vi
      .spyOn(repository, "saveAiMessage")
      .mockRejectedValueOnce(new Error("disk full"));
    const service = new WeeklySynthesisService(provider);
    const settings = defaultAppSettings();
    settings.aiEnabled = true;
    settings.aiApiKey = "secret";

    const result = await service.buildSynthesis(repository, {
      weekStartDate: "2026-08-02",
      settings,
      snapshotInputs: buildWeeklyInputs(),
      trigger: "explicit",
    });

    expect(result.source).toBe("cache");
    expect(result.warning).toBe("Provider down");
    expect(result.synthesis.headline).toBe("IA");
    saveSpy.mockRestore();
  });

  it("persists local proposals when generation fails with no prior ok result", async () => {
    const provider: AiProvider = {
      generateStructured: vi.fn(async () => {
        throw new Error("Provider down");
      }),
    };
    const repository = new MemoryRepository();
    await repository.initialize();
    const service = new WeeklySynthesisService(provider);
    const settings = defaultAppSettings();
    settings.aiEnabled = true;
    settings.aiApiKey = "secret";

    const result = await service.buildSynthesis(repository, {
      weekStartDate: "2026-08-02",
      settings,
      snapshotInputs: buildWeeklyInputs(),
      trigger: "auto",
    });

    expect(result.source).toBe("fallback");
    expect(result.warning).toBe("Provider down");
    expect(result.proposals.length).toBeGreaterThan(0);
    const persisted = await repository.listAiProposals(result.message.id);
    expect(persisted.length).toBeGreaterThan(0);
  });

  it("drops a gtdAction whose taskId is not an eligible stale next action", async () => {
    const provider: AiProvider = {
      generateStructured: vi.fn(async () => ({
        text: JSON.stringify({
          headline: "IA",
          scoreExplanation: "Score",
          strongestAxis: "Discipline",
          weakestAxes: ["Sommeil", "Pomodoris"],
          sectionDrafts: {},
          nextWeekObjectives: [],
          gtdActions: [
            {
              taskId: "task-not-eligible",
              taskTitle: "Tache inventee",
              action: "drop",
              reason: "Stale",
            },
          ],
        }),
        model: "test-model",
        usage: { tokensPrompt: 10, tokensCompletion: 20, latencyMs: 100 },
      })),
    };
    const repository = new MemoryRepository();
    await repository.initialize();
    const service = new WeeklySynthesisService(provider);
    const settings = defaultAppSettings();
    settings.aiEnabled = true;
    settings.aiApiKey = "secret";
    const snapshotInputs = { ...buildWeeklyInputs(), tasks: [staleTask] };

    const result = await service.buildSynthesis(repository, {
      weekStartDate: "2026-08-02",
      settings,
      snapshotInputs,
      trigger: "explicit",
    });

    expect(result.proposals.some((proposal) => proposal.type === "gtd_action")).toBe(false);
  });
});
