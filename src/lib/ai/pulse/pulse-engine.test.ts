import { createEmptyDailyEntry, defaultAppSettings, updateNote } from "../../../domain/daily-entry";
import type { AiMessage } from "../../../domain/types";
import { createEntityId } from "../../gtd/shared";
import { addDays, toLocalDateString } from "../../date";
import { MemoryRepository } from "../../storage/memory-repository";
import { CoachPulseService } from "../coach-pulse-service";
import * as preview from "../context/preview";
import type { AiProvider } from "../provider";
import { runPulseEngine } from "./pulse-engine";

const { notifyCompletion } = vi.hoisted(() => ({ notifyCompletion: vi.fn(async () => true) }));

vi.mock("../../pomodoro/sound", () => ({
  unlockPomodoroSound: vi.fn(async () => undefined),
  playPomodoroChime: vi.fn(async () => undefined),
  notifyPomodoroCompletion: notifyCompletion,
  resolvePomodoroChimeVariant: vi.fn(() => "focus"),
}));

const weekday = "2026-08-28"; // Friday

/** Local (non-Z) wall times so interval clamping stays stable across runner timezones. */
const briefAppOpenInterval = {
  startedAt: `${weekday}T15:50:00.000`,
  endedAt: `${weekday}T16:00:00.000`,
};

const longAppOpenInterval = {
  startedAt: `${weekday}T08:00:00.000`,
  endedAt: `${weekday}T21:00:00.000`,
};

describe("pulse-engine integration", () => {
  afterEach(() => {
    notifyCompletion.mockClear();
    vi.restoreAllMocks();
  });

  it("persists idle/unknown pulses without calling the provider", async () => {
    const provider: AiProvider = {
      generateStructured: vi.fn(),
    };
    const repository = new MemoryRepository();
    await repository.initialize();
    const coachService = new CoachPulseService(provider);
    const settings = defaultAppSettings();
    settings.aiEnabled = true;
    settings.aiApiKey = "secret";

    await repository.saveSettings(settings);
    const result = await runPulseEngine({
      repository,
      coachService,
      settings,
      updateSettings: (updater) => repository.updateSettings(updater),
      nowIso: `${weekday}T16:00:00`,
      appOpenIntervals: [briefAppOpenInterval],
      focusSessionActive: false,
    });

    expect(result.ranSlot?.stance).toBe("steer");
    expect(result.result?.source).toBe("local");
    expect(provider.generateStructured).not.toHaveBeenCalled();

    const messages = await repository.listAiMessagesForDate(weekday);
    expect(
      messages.some((message) => message.scopeKey === weekday && message.deltaClass === "idle"),
    ).toBe(true);
    expect(
      messages.some(
        (message) => message.scopeKey === `${weekday}#13` && message.deltaClass === "unknown",
      ),
    ).toBe(true);
  });

  it("does not fetch daily snapshot inputs on idle/unknown paths", async () => {
    const resolveSpy = vi.spyOn(preview, "resolveDailySnapshotInputs");
    const provider: AiProvider = {
      generateStructured: vi.fn(),
    };
    const repository = new MemoryRepository();
    await repository.initialize();
    const coachService = new CoachPulseService(provider);
    const settings = defaultAppSettings();
    settings.aiEnabled = true;
    settings.aiApiKey = "secret";
    settings.rescuetimeApiKey = "rt-key";

    await runPulseEngine({
      repository,
      coachService,
      settings,
      updateSettings: (updater) => repository.updateSettings(updater),
      nowIso: `${weekday}T16:00:00`,
      appOpenIntervals: [briefAppOpenInterval],
      focusSessionActive: false,
    });

    expect(resolveSpy).not.toHaveBeenCalled();
  });

  it("calls the provider for a weekday open pulse with no movement", async () => {
    const provider: AiProvider = {
      generateStructured: vi.fn(async () => ({
        text: JSON.stringify({
          stance: "open",
          headline: "Cap",
          read: "Hier",
          move: null,
        }),
        model: "test-model",
        usage: { tokensPrompt: 1, tokensCompletion: 1, latencyMs: 1 },
      })),
    };
    const repository = new MemoryRepository();
    await repository.initialize();
    const yesterday = addDays(weekday, -1);
    await repository.saveDailyEntry(
      updateNote(createEmptyDailyEntry(yesterday), "tomorrowFocus", "Finir le module"),
    );
    const coachService = new CoachPulseService(provider);
    const settings = defaultAppSettings();
    settings.aiEnabled = true;
    settings.aiApiKey = "secret";

    await repository.saveSettings(settings);
    const result = await runPulseEngine({
      repository,
      coachService,
      settings,
      updateSettings: (updater) => repository.updateSettings(updater),
      nowIso: `${weekday}T08:00:00`,
      appOpenIntervals: [
        {
          startedAt: `${weekday}T07:55:00.000`,
          endedAt: `${weekday}T08:00:00.000`,
        },
      ],
      focusSessionActive: false,
    });

    expect(result.ranSlot?.stance).toBe("open");
    expect(result.result?.source).toBe("ai");
    expect(result.result?.message.deltaClass).toBe("unknown");
    expect(provider.generateStructured).toHaveBeenCalledOnce();
    const request = vi.mocked(provider.generateStructured).mock.calls[0]?.[0];
    expect(request?.snapshot).toMatchObject({
      previousDay: {
        date: yesterday,
        notes: { tomorrowFocus: "Finir le module" },
      },
    });
  });

  it("calls the provider for a weekend open pulse with no movement", async () => {
    const sunday = "2026-08-30";
    const provider: AiProvider = {
      generateStructured: vi.fn(async () => ({
        text: JSON.stringify({
          stance: "open",
          headline: "Cap",
          read: "Hier",
          move: null,
        }),
        model: "test-model",
        usage: { tokensPrompt: 1, tokensCompletion: 1, latencyMs: 1 },
      })),
    };
    const repository = new MemoryRepository();
    await repository.initialize();
    const coachService = new CoachPulseService(provider);
    const settings = defaultAppSettings();
    settings.aiEnabled = true;
    settings.aiApiKey = "secret";

    await repository.saveSettings(settings);
    const result = await runPulseEngine({
      repository,
      coachService,
      settings,
      updateSettings: (updater) => repository.updateSettings(updater),
      nowIso: `${sunday}T08:00:00`,
      appOpenIntervals: [
        {
          startedAt: `${sunday}T07:55:00.000`,
          endedAt: `${sunday}T08:00:00.000`,
        },
      ],
      focusSessionActive: false,
    });

    expect(result.ranSlot?.stance).toBe("open");
    expect(result.result?.source).toBe("ai");
    expect(result.result?.message.deltaClass).toBe("idle");
    expect(provider.generateStructured).toHaveBeenCalledOnce();
  });

  it("classifies a completed task as progress even when listTasks excludes completed by default", async () => {
    const provider: AiProvider = {
      generateStructured: vi.fn(async () => ({
        text: JSON.stringify({
          stance: "steer",
          headline: "Relance",
          read: "Signal",
          move: null,
        }),
        model: "test-model",
        usage: { tokensPrompt: 1, tokensCompletion: 1, latencyMs: 1 },
      })),
    };
    const repository = new MemoryRepository();
    await repository.initialize();
    const coachService = new CoachPulseService(provider);

    const task = await repository.createTask({
      title: "Terminer le rapport",
      bucket: "next_action",
    });
    await repository.completeTask(task.id, `${weekday}T15:30:00.000`);

    const settings = defaultAppSettings();
    settings.aiEnabled = true;
    settings.aiApiKey = "secret";

    await repository.saveSettings(settings);
    const result = await runPulseEngine({
      repository,
      coachService,
      settings: {
        ...settings,
        aiPulseFirstOpenAt: { [weekday]: `${weekday}T08:00:00.000` },
      },
      updateSettings: (updater) => repository.updateSettings(updater),
      nowIso: `${weekday}T16:00:00`,
      appOpenIntervals: [longAppOpenInterval],
      focusSessionActive: false,
    });

    expect(result.ranSlot?.stance).toBe("steer");
    expect(provider.generateStructured).toHaveBeenCalled();
    expect(result.result?.message.deltaClass).toBe("progress");
  });

  it("calls the provider on auto progress/stall when AI is configured", async () => {
    const provider: AiProvider = {
      generateStructured: vi.fn(async () => ({
        text: JSON.stringify({
          stance: "steer",
          headline: "Relance",
          read: "Signal",
          move: null,
        }),
        model: "test-model",
        usage: { tokensPrompt: 1, tokensCompletion: 1, latencyMs: 1 },
      })),
    };
    const repository = new MemoryRepository();
    await repository.initialize();
    const coachService = new CoachPulseService(provider);

    const settings = defaultAppSettings();
    settings.aiEnabled = true;
    settings.aiApiKey = "secret";

    await repository.saveSettings(settings);
    const result = await runPulseEngine({
      repository,
      coachService,
      settings: {
        ...settings,
        aiPulseFirstOpenAt: { [weekday]: `${weekday}T16:00:00.000` },
      },
      updateSettings: (updater) => repository.updateSettings(updater),
      nowIso: `${weekday}T16:00:00`,
      appOpenIntervals: [
        {
          startedAt: `${weekday}T08:00:00.000`,
          endedAt: `${weekday}T16:00:00.000`,
        },
      ],
      focusSessionActive: false,
    });

    expect(result.ranSlot?.stance).toBe("steer");
    expect(provider.generateStructured).toHaveBeenCalled();
  });

  it("says nothing in the evening slot once the routine prepared the evening", async () => {
    const provider: AiProvider = { generateStructured: vi.fn() };
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveAssistantClient({
      id: "assistant-client:loop",
      name: "Routine",
      preset: "loop",
      tokenHash: "hash",
      scopes: ["tasks"],
      readSections: ["tasks"],
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
      revokedAt: null,
    });
    const settings = defaultAppSettings();
    settings.aiEnabled = true;
    settings.aiApiKey = "secret";
    settings.assistantLoopsEnabled = true;
    await repository.saveSettings(settings);
    const evening = await repository.startAssistantRun({
      clientId: "assistant-client:loop",
      kind: "evening",
      scopeKey: weekday,
    });
    await repository.finishAssistantRun(evening.id, "completed", "");

    const result = await runPulseEngine({
      repository,
      coachService: new CoachPulseService(provider),
      settings: {
        ...settings,
        aiPulseFirstOpenAt: { [weekday]: `${weekday}T08:00:00.000` },
      },
      updateSettings: (updater) => repository.updateSettings(updater),
      nowIso: `${weekday}T21:00:00`,
      appOpenIntervals: [longAppOpenInterval],
      focusSessionActive: false,
    });

    expect(result.ranSlot).toBeNull();
    expect(provider.generateStructured).not.toHaveBeenCalled();
    expect(notifyCompletion).not.toHaveBeenCalled();
  });

  it("does not notify on wind-down stall when an intervening slot was missed as idle", async () => {
    const provider: AiProvider = {
      generateStructured: vi.fn(async () => ({
        text: JSON.stringify({
          stance: "wind_down",
          headline: "Pause",
          read: "Signal",
          move: null,
        }),
        model: "test-model",
        usage: { tokensPrompt: 1, tokensCompletion: 1, latencyMs: 1 },
      })),
    };
    const repository = new MemoryRepository();
    await repository.initialize();
    const coachService = new CoachPulseService(provider);

    const openStall: AiMessage = {
      id: createEntityId("ai-message"),
      surface: "coach_pulse",
      scopeKey: weekday,
      stance: "open",
      kind: "open",
      inputHash: "seed:open",
      promptVersion: "coach_pulse.v1",
      model: "test-model",
      status: "ok",
      bodyJson: null,
      bodyText: "Stall matinal",
      deltaClass: "stall",
      notified: false,
      tokensPrompt: null,
      tokensCompletion: null,
      latencyMs: null,
      createdAt: `${weekday}T08:30:00.000`,
    };
    await repository.saveAiMessage(openStall);

    const settings = defaultAppSettings();
    settings.aiEnabled = true;
    settings.aiApiKey = "secret";
    settings.aiPulseNotifyEnabled = true;

    await repository.saveSettings(settings);
    const result = await runPulseEngine({
      repository,
      coachService,
      settings: {
        ...settings,
        aiPulseFirstOpenAt: { [weekday]: `${weekday}T08:00:00.000` },
      },
      updateSettings: (updater) => repository.updateSettings(updater),
      nowIso: `${weekday}T21:00:00`,
      appOpenIntervals: [longAppOpenInterval],
      focusSessionActive: false,
    });

    expect(result.ranSlot?.stance).toBe("wind_down");
    expect(result.result?.message.deltaClass).toBe("stall");

    const messages = await repository.listAiMessagesForDate(weekday);
    expect(
      messages.some(
        (message) => message.scopeKey === `${weekday}#13` && message.deltaClass === "idle",
      ),
    ).toBe(true);
    expect(notifyCompletion).not.toHaveBeenCalled();
    expect(result.result?.message.notified).toBe(false);
  });

  it("uses the local calendar day when UTC date prefix differs", async () => {
    const atIso = new Date(2026, 7, 29, 20, 30).toISOString();
    const localDate = toLocalDateString(atIso);

    expect(localDate).toBe("2026-08-29");
    if (atIso.slice(0, 10) !== localDate) {
      expect(atIso.slice(0, 10)).toBe("2026-08-30");
    }

    const provider: AiProvider = {
      generateStructured: vi.fn(),
    };
    const repository = new MemoryRepository();
    await repository.initialize();
    const coachService = new CoachPulseService(provider);
    const settings = defaultAppSettings();
    let savedSettings = settings;

    await runPulseEngine({
      repository,
      coachService,
      settings,
      updateSettings: async (updater) => {
        savedSettings = updater(settings);
        return savedSettings;
      },
      nowIso: atIso,
      appOpenIntervals: [{ startedAt: atIso, endedAt: atIso }],
      focusSessionActive: false,
    });

    expect(savedSettings.aiPulseFirstOpenAt[localDate]).toBe(atIso);
    expect(savedSettings.aiPulseFirstOpenAt["2026-08-30"]).toBeUndefined();
    await expect(repository.listAiMessagesForDate(localDate)).resolves.not.toHaveLength(0);
    await expect(repository.listAiMessagesForDate("2026-08-30")).resolves.toHaveLength(0);
  });
});

describe("work profile cancellation", () => {
  it("does not persist a model response after switching to work", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const settings = {
      ...defaultAppSettings(),
      aiPulseEnabled: true,
      aiEnabled: true,
      aiApiKey: "test",
    };
    await repository.saveSettings(settings);
    let release!: () => void;
    let entered!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const provider: AiProvider = {
      generateStructured: async () => {
        entered();
        await blocked;
        return {
          text: JSON.stringify({ stance: "open", headline: "test", read: "test", move: null }),
          model: "test",
          usage: { tokensPrompt: 0, tokensCompletion: 0, latencyMs: 0 },
        };
      },
    };
    const run = runPulseEngine({
      repository,
      coachService: new CoachPulseService(provider),
      settings,
      updateSettings: (updater) => repository.updateSettings(updater),
      nowIso: `${weekday}T08:00:00`,
      appOpenIntervals: [],
      focusSessionActive: false,
      isAuthorized: async () => (await repository.getSettings()).syncProfile === "personal",
    });
    await started;
    await repository.updateSettings((current) => ({ ...current, syncProfile: "work" }));
    release();
    await expect(run).rejects.toThrow("Pulse evaluation cancelled");
    expect(await repository.listAiMessagesForDate(weekday)).toEqual([]);
  });

  it("does not call the coach after a suspended snapshot resolves in work mode", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const settings = {
      ...defaultAppSettings(),
      aiPulseEnabled: true,
      aiEnabled: true,
      aiApiKey: "test",
    };
    await repository.saveSettings(settings);
    let release!: () => void;
    let entered!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const original = preview.resolveDailySnapshotInputs;
    vi.spyOn(preview, "resolveDailySnapshotInputs").mockImplementation(async (...args) => {
      entered();
      await blocked;
      return original(...args);
    });
    const coach = new CoachPulseService({ generateStructured: vi.fn() });
    const build = vi.spyOn(coach, "buildPulse");
    const run = runPulseEngine({
      repository,
      coachService: coach,
      settings,
      updateSettings: (updater) => repository.updateSettings(updater),
      nowIso: `${weekday}T08:00:00`,
      appOpenIntervals: [],
      focusSessionActive: false,
      isAuthorized: async () => (await repository.getSettings()).syncProfile === "personal",
    });
    await started;
    await repository.updateSettings((current) => ({ ...current, syncProfile: "work" }));
    release();
    await expect(run).rejects.toThrow("Pulse evaluation cancelled");
    expect(build).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
