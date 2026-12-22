/**
 * After a plan limit, calls nobody clicked for wait; a click still calls. Also: a request keeps the
 * provider it started with.
 */
import { defaultAppSettings } from "../../../domain/settings";
import type { AppSettings } from "../../../domain/types";
import { buildWeekDates } from "../../../domain/weekly-review";
import { MemoryRepository } from "../../storage/memory-repository";
import { FinanceCategorizationService } from "../finance-categorization-service";
import { MidWeekSteeringService } from "../mid-week-steering-service";
import { PastorVerseService } from "../pastor-verse-service";
import { GatewayAiProvider } from "../structured-provider";
import { WeeklySynthesisService } from "../weekly-synthesis-service";
import { buildMidWeekInputs } from "../test-support/mid-week-fixtures";
import { runStructuredSurface } from "../structured-generation";
import { pauseAiProvider, resumeAllAiProviders } from "./pause";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}));
vi.mock("../../storage/factory", () => ({ isTauriRuntime: () => true }));

const claude = (): AppSettings => ({
  ...defaultAppSettings(),
  aiEnabled: true,
  aiProvider: "claude",
});

const reply = (text: string) => ({
  text,
  model: "claude-opus-5-6",
  tokensPrompt: 1,
  tokensCompletion: 1,
});

const setup = async () => {
  const repository = new MemoryRepository();
  await repository.initialize();
  return repository;
};

const surface = (
  repository: MemoryRepository,
  overrides: Partial<Parameters<typeof runStructuredSurface<string>>[0]> = {},
) =>
  runStructuredSurface<string>({
    repository,
    provider: new GatewayAiProvider(),
    settings: claude(),
    surface: "goal_pacing",
    scopeKey: "2026",
    kind: "yearly",
    promptVersion: "test",
    inputHash: "hash",
    createdAt: "2026-12-22T10:00:00.000Z",
    localFallback: "local",
    toBodyText: (text) => text,
    parse: (text) => ({ ok: true, value: text }),
    request: () => ({
      surface: "goal_pacing",
      settings: claude(),
      snapshot: { goals: [] } as never,
    }),
    ...overrides,
  });

beforeEach(() => {
  invoke.mockReset();
  invoke.mockResolvedValue(reply('{"ok":true}'));
  resumeAllAiProviders();
});

describe("pause after a plan limit", () => {
  beforeEach(() => pauseAiProvider("claude", null));

  it("shows the local answer for an automatic call, and stores nothing", async () => {
    const repository = await setup();
    const result = await surface(repository, { automatic: true });

    expect(invoke).not.toHaveBeenCalled();
    expect(result).toMatchObject({ source: "local", response: "local" });
    expect(result.warning).toContain("Limite Claude atteinte");
    expect(await repository.listAiMessages("goal_pacing")).toEqual([]);
  });

  it("still marks a scheduled coach slot as done", async () => {
    const repository = await setup();
    await surface(repository, {
      surface: "coach_pulse",
      cachePolicy: "ok-only",
      automatic: true,
    });

    expect(invoke).not.toHaveBeenCalled();
    expect(await repository.listAiMessages("coach_pulse")).toMatchObject([
      { status: "skipped", model: "local" },
    ]);
  });

  it("still calls when the user asked", async () => {
    const result = await surface(await setup());

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(result.source).toBe("ai");
  });

  it("leaves the verse of the day open for later", async () => {
    const repository = await setup();
    const service = new PastorVerseService(new GatewayAiProvider());
    const result = await service.buildVerse(repository, {
      date: "2026-12-22",
      settings: { ...claude(), aiPastorEnabled: true },
      trigger: "auto",
    });

    expect(invoke).not.toHaveBeenCalled();
    expect(result).toMatchObject({ source: "local", message: null });
    expect(result.warning).toContain("Limite Claude atteinte");
    expect(await repository.listAiMessages("pastor_verse")).toEqual([]);
  });

  it("holds back the automatic mid-week reading but not a requested one", async () => {
    const repository = await setup();
    const service = new MidWeekSteeringService(new GatewayAiProvider());
    const base = { settings: claude(), snapshotInputs: buildMidWeekInputs() };

    const held = await service.buildSteering(repository, { ...base, trigger: "auto" });
    expect(invoke).not.toHaveBeenCalled();
    expect(held.source).toBe("local");
    expect(await repository.listAiMessages("mid_week_steering")).toEqual([]);

    await service.buildSteering(repository, { ...base, trigger: "explicit" });
    expect(invoke).toHaveBeenCalled();
  });
});

describe("pause and the finance categorization", () => {
  it("sends no merchant after an import, stores nothing, and says why", async () => {
    pauseAiProvider("claude", null);
    const repository = await setup();
    await repository.seedFinanceDefaultCategories();
    vi.spyOn(repository, "listFinanceUnknownMerchants").mockResolvedValue([
      {
        merchantKey: "MARCHAND INVENTE",
        merchantDisplay: "Marchand inventé",
        transactionCount: 1,
        totalAmountMinor: -100,
        currency: "CAD",
        sampleDescriptions: ["MARCHAND INVENTE"],
        transactionIds: ["t1"],
      } as never,
    ]);

    const result = await new FinanceCategorizationService(new GatewayAiProvider()).classifyPending(
      repository,
      { ...claude(), financeEnabled: true, financeAiCategorizationEnabled: true },
      { automatic: true },
    );

    expect(invoke).not.toHaveBeenCalled();
    expect(result.merchantsSent).toBe(0);
    expect(result.reason).toContain("Limite Claude atteinte");
    expect(await repository.listAiMessages("finance_categorization")).toEqual([]);
  });
});

/** An invented, empty week. */
const weeklyInputs = () => {
  const weekStartDate = buildWeekDates("2026-12-13");
  return {
    weekStartDate,
    summary: {
      weekStartDate,
      weekEndDate: "2026-12-19",
      sleepAverage: 80,
      sleepQuality: 80,
      trcDaysRespected: 5,
      respectTrc: 70,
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
    weekEntries: [],
    historyEntries: [],
    review: null,
    tasks: [],
    projects: [],
    pomodoroTaskSummaries: [],
    completedFocusSessionCount: 0,
    productivityPulse: null,
    rescueTimeGoalsScore: null,
    rescueTimeGoalItems: [],
    rescuetimeConfigured: false,
    now: "2026-12-19T12:00:00.000Z",
  };
};

describe("the weekly review", () => {
  it("names the subscription on a failed reading, and keeps the last good one during a pause", async () => {
    const repository = await setup();
    const service = new WeeklySynthesisService(new GatewayAiProvider());
    const base = { weekStartDate: "2026-12-13", settings: claude() };
    const inputs = weeklyInputs();

    invoke.mockRejectedValueOnce("ai_cli_limit_reached");
    const failed = await service.buildSynthesis(repository, {
      ...base,
      snapshotInputs: inputs,
      trigger: "explicit",
    });
    expect(failed.warning).toContain("limite de l'abonnement Claude");
    expect((await repository.listAiMessages("weekly_synthesis")).map((row) => row.model)).toEqual([
      "claude:claude-opus-5-6",
    ]);

    invoke.mockClear();
    const held = await service.buildSynthesis(repository, {
      ...base,
      snapshotInputs: inputs,
      trigger: "auto",
    });
    expect(invoke).not.toHaveBeenCalled();
    expect(held.warning).toContain("Limite Claude atteinte");
  });
});

describe("switching during a request", () => {
  it("repairs an unreadable answer with the provider that started", async () => {
    const repository = await setup();
    const settings = claude();
    await repository.saveSettings(settings);
    invoke.mockImplementationOnce(async () => {
      await repository.updateSettings((current) => ({ ...current, aiProvider: "openrouter" }));
      return reply("not json");
    });

    await new MidWeekSteeringService(new GatewayAiProvider()).buildSteering(repository, {
      settings,
      snapshotInputs: buildMidWeekInputs(),
      trigger: "explicit",
    });

    expect(invoke.mock.calls.map((call) => call[1].request.provider)).toEqual(["claude", "claude"]);
  });
});
