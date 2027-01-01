import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { resetPastorVerseAutoAttemptsForTesting } from "../app/use-pastor-verse";
import { createEmptyDailyEntry, defaultAppSettings, updateNote } from "../domain/daily-entry";
import type { AiMessage, AiProposal, AppSettings, CoachPulseResult } from "../domain/types";
import type { CoachPulseService } from "../lib/ai/coach-pulse-service";
import { PASTOR_VERSE_PROMPT_VERSION, PastorVerseService } from "../lib/ai/pastor-verse-service";
import { getTodayDate } from "../lib/date";
import * as dateModule from "../lib/date";
import { addDays } from "../lib/date";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { renderWithApp } from "../test/test-utils";
import { TodayPage } from "./TodayPage";

// Suggestions expire, so fixtures shown on today's page must be recent.
const freshIso = new Date().toISOString();

const enabledAiSettings = (): AppSettings => {
  const settings = defaultAppSettings();
  settings.aiEnabled = true;
  settings.aiApiKey = "secret";
  return settings;
};

const buildCoachResult = (proposal: AiProposal): CoachPulseResult => ({
  message: {
    id: "ai-message:test",
    surface: "coach_pulse",
    scopeKey: getTodayDate(),
    stance: "open",
    kind: "open",
    inputHash: "hash",
    promptVersion: "coach_pulse.v1",
    model: "local",
    status: "skipped",
    bodyJson: JSON.stringify({
      stance: "open",
      headline: "Coach",
      read: "Lecture",
      move: null,
    }),
    bodyText: "Coach",
    deltaClass: null,
    notified: false,
    tokensPrompt: null,
    tokensCompletion: null,
    latencyMs: null,
    createdAt: freshIso,
  },
  pulse: {
    stance: "open",
    headline: "Coach",
    read: "Lecture",
    move: null,
  },
  proposals: [proposal],
  source: "local",
});

describe("TodayPage coach proposals", () => {
  it("prefills and saves morning intention on accept", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();

    const proposal: AiProposal = {
      id: "ai-proposal:intention",
      messageId: "ai-message:test",
      type: "intention_draft",
      payloadJson: JSON.stringify({ text: "Focus profond" }),
      status: "pending",
      appliedEntityId: null,
      decidedAt: null,
      createdAt: freshIso,
    };

    const coachService = {
      resultFromMessage: vi.fn(async () => buildCoachResult(proposal)),
      buildPulse: vi.fn(async () => buildCoachResult(proposal)),
    } as unknown as CoachPulseService;

    await repository.saveAiMessage(buildCoachResult(proposal).message);
    await repository.saveAiProposal(proposal);
    const saveDailyEntry = vi.spyOn(repository, "patchDailyEntry");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const originalAccept = repository.acceptAiProposal.bind(repository);
    const acceptAiProposal = vi
      .spyOn(repository, "acceptAiProposal")
      .mockImplementation(async (...args) => {
        await gate;
        return originalAccept(...args);
      });

    await renderWithApp(<TodayPage />, {
      repository,
      contextOverrides: { coachService, settings: defaultAppSettings() },
    });

    await screen.findByText("Focus profond");
    saveDailyEntry.mockClear();

    const acceptButton = screen.getByRole("button", { name: /accepter/i });
    act(() => {
      fireEvent.click(acceptButton);
      fireEvent.click(acceptButton);
    });
    await waitFor(() => expect(acceptAiProposal).toHaveBeenCalledTimes(1));
    expect(acceptButton).toBeDisabled();
    expect(screen.getByRole("button", { name: /ignorer/i })).toBeDisabled();
    await act(async () => {
      release();
    });

    expect(await screen.findByDisplayValue("Focus profond")).toBeInTheDocument();
    expect(acceptAiProposal).toHaveBeenCalledWith(
      "ai-proposal:intention",
      expect.objectContaining({ kind: "dailyEntry" }),
    );
    const stored = await repository.getDailyEntry(getTodayDate());
    expect(stored?.morningIntention).toBe("Focus profond");
    expect((await repository.listAiProposals(proposal.messageId))[0].status).toBe("accepted");
  });

  it("records dismissed proposals without saving the daily entry", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();

    const proposal: AiProposal = {
      id: "ai-proposal:intention",
      messageId: "ai-message:test",
      type: "intention_draft",
      payloadJson: JSON.stringify({ text: "Focus profond" }),
      status: "pending",
      appliedEntityId: null,
      decidedAt: null,
      createdAt: freshIso,
    };

    const coachService = {
      resultFromMessage: vi.fn(async () => buildCoachResult(proposal)),
      buildPulse: vi.fn(async () => buildCoachResult(proposal)),
    } as unknown as CoachPulseService;

    await repository.saveAiMessage(buildCoachResult(proposal).message);
    await repository.saveAiProposal(proposal);
    const saveDailyEntry = vi.spyOn(repository, "patchDailyEntry");
    const decideAiProposal = vi.spyOn(repository, "decideAiProposal");

    const user = userEvent.setup();
    await renderWithApp(<TodayPage />, {
      repository,
      contextOverrides: { coachService, settings: defaultAppSettings() },
    });

    await screen.findByText("Focus profond");
    saveDailyEntry.mockClear();

    await user.click(screen.getByRole("button", { name: /ignorer/i }));

    await waitFor(() => {
      expect(decideAiProposal).toHaveBeenCalledWith("ai-proposal:intention", "dismissed");
    });
    expect(saveDailyEntry).not.toHaveBeenCalled();
  });
});

describe("TodayPage review prompts", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("opens last week's review from the Sunday prompt", async () => {
    vi.spyOn(dateModule, "getTodayDate").mockReturnValue("2026-09-20");

    const repository = new MemoryRepository();
    await repository.initialize();

    await renderWithApp(<TodayPage />, { repository, route: "/" });

    expect(
      await screen.findByRole("link", { name: /ouvrir la revue hebdomadaire/i }),
    ).toHaveAttribute("href", "/semaine?date=2026-09-13");
  });

  it("keeps the weekly prompt until it is skipped", async () => {
    vi.spyOn(dateModule, "getTodayDate").mockReturnValue("2026-09-22");
    const user = userEvent.setup();

    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveDailyEntry(createEmptyDailyEntry("2026-09-15"));

    await renderWithApp(<TodayPage />, { repository, route: "/" });

    const card = await screen.findByRole("link", { name: /ouvrir la revue hebdomadaire/i });
    expect(card).toHaveAttribute("href", "/semaine?date=2026-09-13");
    await user.click(screen.getByRole("button", { name: "Passer cette fois" }));
    await waitFor(() =>
      expect(screen.queryByRole("link", { name: /ouvrir la revue hebdomadaire/i })).toBeNull(),
    );
  });

  it("opens last month's review from the first-Saturday prompt", async () => {
    vi.spyOn(dateModule, "getTodayDate").mockReturnValue("2026-04-04");

    const repository = new MemoryRepository();
    await repository.initialize();

    await renderWithApp(<TodayPage />, { repository, route: "/" });

    expect(await screen.findByRole("link", { name: /ouvrir la revue mensuelle/i })).toHaveAttribute(
      "href",
      "/mois?month=2026-03",
    );
  });

  it("opens the mid-week page from the Wednesday mid-week prompt", async () => {
    vi.spyOn(dateModule, "getTodayDate").mockReturnValue("2026-09-16");

    const repository = new MemoryRepository();
    await repository.initialize();

    await renderWithApp(<TodayPage />, { repository, route: "/" });

    expect(
      await screen.findByRole("link", { name: /ouvrir le point de mi-semaine/i }),
    ).toHaveAttribute("href", "/mi-semaine");
    expect(
      screen.queryByRole("link", { name: /ouvrir la revue hebdomadaire/i }),
    ).not.toBeInTheDocument();
  });
});

describe("TodayPage", () => {
  it("shows added and completed tasks when clicking GTD counters", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const today = getTodayDate();
    const yesterday = addDays(today, -1);

    await repository.createTask({
      id: "task-added",
      title: "Nouvelle action du jour",
      bucket: "next_action",
      createdAt: `${today}T09:00:00.000Z`,
    });

    await repository.createTask({
      id: "task-completed",
      title: "Action terminee du jour",
      bucket: "next_action",
      createdAt: `${yesterday}T09:00:00.000Z`,
    });
    await repository.completeTask("task-completed", `${today}T18:00:00.000Z`);

    const coachService = {
      buildPulse: vi.fn(async () => ({
        message: {
          id: "ai-message:local",
          surface: "coach_pulse" as const,
          scopeKey: today,
          stance: "open" as const,
          kind: "open",
          inputHash: "local",
          promptVersion: "coach_pulse.v1",
          model: "local",
          status: "skipped" as const,
          bodyJson: null,
          bodyText: null,
          deltaClass: null,
          notified: false,
          tokensPrompt: null,
          tokensCompletion: null,
          latencyMs: null,
          createdAt: freshIso,
        },
        pulse: {
          stance: "open" as const,
          headline: "Local",
          read: "Brief local",
          move: null,
        },
        proposals: [],
        source: "local" as const,
      })),
    } as unknown as CoachPulseService;

    const user = userEvent.setup();
    await renderWithApp(<TodayPage />, {
      repository,
      route: "/",
      contextOverrides: { coachService },
    });

    await user.click(await screen.findByRole("button", { name: /ajoutées/i }));
    expect(await screen.findByText("Nouvelle action du jour")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /réalisées/i }));
    expect(await screen.findByText("Action terminee du jour")).toBeInTheDocument();
  });

  it("saves night reflection from the daily state section", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const today = getTodayDate();
    const seeded = createEmptyDailyEntry(today);
    seeded.nightReflection = "Reflexion initiale";
    await repository.saveDailyEntry(seeded);
    const saveDailyEntry = vi.spyOn(repository, "patchDailyEntry");

    const coachService = {
      buildPulse: vi.fn(async () => ({
        message: {
          id: "ai-message:local",
          surface: "coach_pulse" as const,
          scopeKey: today,
          stance: "open" as const,
          kind: "open",
          inputHash: "local",
          promptVersion: "coach_pulse.v1",
          model: "local",
          status: "skipped" as const,
          bodyJson: null,
          bodyText: null,
          deltaClass: null,
          notified: false,
          tokensPrompt: null,
          tokensCompletion: null,
          latencyMs: null,
          createdAt: freshIso,
        },
        pulse: {
          stance: "open" as const,
          headline: "Local",
          read: "Brief local",
          move: null,
        },
        proposals: [],
        source: "local" as const,
      })),
    } as unknown as CoachPulseService;

    const user = userEvent.setup();
    await renderWithApp(<TodayPage />, {
      repository,
      route: "/",
      contextOverrides: { coachService },
    });

    const field = await screen.findByRole("textbox", { name: /réflexion/i });
    await user.clear(field);
    await user.type(field, "Reflexion mise a jour");
    await user.tab();

    await waitFor(() => {
      expect(saveDailyEntry).toHaveBeenCalled();
    });
    const saved = await repository.getDailyEntry(today);
    expect(saved?.nightReflection).toBe("Reflexion mise a jour");
  });

  it("keeps both journal fields when the second persist starts before the first save resolves", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const today = getTodayDate();
    const originalPatch = repository.patchDailyEntry.bind(repository);
    const saveDailyEntry = vi
      .spyOn(repository, "patchDailyEntry")
      .mockImplementation(async (...args) => {
        await new Promise((resolve) => {
          window.setTimeout(resolve, 120);
        });
        return originalPatch(...args);
      });

    const coachService = {
      buildPulse: vi.fn(async () => ({
        message: {
          id: "ai-message:local",
          surface: "coach_pulse" as const,
          scopeKey: today,
          stance: "open" as const,
          kind: "open",
          inputHash: "local",
          promptVersion: "coach_pulse.v1",
          model: "local",
          status: "skipped" as const,
          bodyJson: null,
          bodyText: null,
          deltaClass: null,
          notified: false,
          tokensPrompt: null,
          tokensCompletion: null,
          latencyMs: null,
          createdAt: freshIso,
        },
        pulse: {
          stance: "open" as const,
          headline: "Local",
          read: "Brief local",
          move: null,
        },
        proposals: [],
        source: "local" as const,
      })),
    } as unknown as CoachPulseService;

    const user = userEvent.setup();
    await renderWithApp(<TodayPage />, {
      repository,
      route: "/",
      contextOverrides: { coachService },
    });

    const intention = await screen.findByRole("textbox", { name: /intention/i });
    const reflection = screen.getByRole("textbox", { name: /réflexion/i });
    await user.type(intention, "Mon intention");
    await user.click(reflection);
    await user.type(reflection, "Ma reflexion");
    await user.tab();

    await waitFor(() => {
      expect(saveDailyEntry.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
    await waitFor(
      async () => {
        const saved = await repository.getDailyEntry(today);
        expect(saved?.morningIntention).toBe("Mon intention");
        expect(saved?.nightReflection).toBe("Ma reflexion");
      },
      { timeout: 3000 },
    );
  });

  it("does not reload the coach pulse when journal fields are saved", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const proposal: AiProposal = {
      id: "ai-proposal:intention",
      messageId: "ai-message:test",
      type: "intention_draft",
      payloadJson: JSON.stringify({ text: "Focus profond" }),
      status: "pending",
      appliedEntityId: null,
      decidedAt: null,
      createdAt: freshIso,
    };
    const stored = buildCoachResult(proposal);
    stored.message.status = "ok";
    stored.source = "cache";
    await repository.saveAiMessage(stored.message);
    await repository.saveAiProposal(proposal);
    const saveDailyEntry = vi.spyOn(repository, "patchDailyEntry");

    const coachService = {
      resultFromMessage: vi.fn(async () => stored),
      buildPulse: vi.fn(async () => stored),
    } as unknown as CoachPulseService;

    const user = userEvent.setup();
    await renderWithApp(<TodayPage />, {
      repository,
      route: "/",
      contextOverrides: { coachService, settings: enabledAiSettings() },
    });

    expect(await screen.findByText("Coach")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /régénérer/i })).toBeEnabled();
    vi.mocked(coachService.buildPulse).mockClear();
    vi.mocked(coachService.resultFromMessage).mockClear();
    saveDailyEntry.mockClear();

    const field = screen.getByRole("textbox", { name: /réflexion/i });
    await user.type(field, "Reflexion du jour");
    await user.tab();

    await waitFor(() => {
      expect(saveDailyEntry).toHaveBeenCalled();
    });
    expect(coachService.buildPulse).not.toHaveBeenCalled();
    expect(coachService.resultFromMessage).not.toHaveBeenCalled();
  });

  it("reloads the coach pulse when regenerate is clicked after journal edits", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const proposal: AiProposal = {
      id: "ai-proposal:intention",
      messageId: "ai-message:test",
      type: "intention_draft",
      payloadJson: JSON.stringify({ text: "Focus profond" }),
      status: "pending",
      appliedEntityId: null,
      decidedAt: null,
      createdAt: freshIso,
    };
    const stored = buildCoachResult(proposal);
    stored.message.status = "ok";
    stored.source = "cache";
    await repository.saveAiMessage(stored.message);
    await repository.saveAiProposal(proposal);
    const saveDailyEntry = vi.spyOn(repository, "patchDailyEntry");

    const coachService = {
      resultFromMessage: vi.fn(async () => stored),
      buildPulse: vi.fn(async () => stored),
    } as unknown as CoachPulseService;

    const user = userEvent.setup();
    await renderWithApp(<TodayPage />, {
      repository,
      route: "/",
      contextOverrides: { coachService, settings: enabledAiSettings() },
    });

    expect(await screen.findByText("Coach")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /régénérer/i })).toBeEnabled();
    vi.mocked(coachService.buildPulse).mockClear();
    vi.mocked(coachService.resultFromMessage).mockClear();

    const field = screen.getByRole("textbox", { name: /réflexion/i });
    await user.type(field, "Reflexion du jour");
    await user.tab();
    await waitFor(() => {
      expect(saveDailyEntry).toHaveBeenCalled();
    });
    expect(coachService.resultFromMessage).not.toHaveBeenCalled();
    expect(await screen.findByRole("button", { name: /régénérer/i })).toBeEnabled();

    await user.click(screen.getByRole("button", { name: /régénérer/i }));
    await waitFor(() => {
      expect(coachService.buildPulse).toHaveBeenCalledOnce();
    });
    expect(coachService.buildPulse).toHaveBeenCalledWith(
      repository,
      expect.objectContaining({
        trigger: "explicit",
        bypassCache: true,
      }),
    );
  });

  it("passes the carried intention into coach snapshot inputs on auto-load and regenerate", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const today = getTodayDate();
    await repository.saveDailyEntry(
      updateNote(createEmptyDailyEntry(addDays(today, -1)), "tomorrowFocus", "Finish taxes"),
    );

    const localResult = {
      message: {
        id: "ai-message:local",
        surface: "coach_pulse" as const,
        scopeKey: today,
        stance: "open" as const,
        kind: "open",
        inputHash: "local",
        promptVersion: "coach_pulse.v1",
        model: "local",
        status: "skipped" as const,
        bodyJson: null,
        bodyText: null,
        deltaClass: null,
        notified: false,
        tokensPrompt: null,
        tokensCompletion: null,
        latencyMs: null,
        createdAt: freshIso,
      },
      pulse: {
        stance: "open" as const,
        headline: "Local",
        read: "Brief local",
        move: null,
      },
      proposals: [],
      source: "local" as const,
    };

    const coachService = {
      buildPulse: vi.fn(async () => localResult),
    } as unknown as CoachPulseService;

    const user = userEvent.setup();
    await renderWithApp(<TodayPage />, {
      repository,
      route: "/",
      contextOverrides: {
        coachService,
        settings: { ...enabledAiSettings(), aiPulseEnabled: false },
      },
    });

    expect(await screen.findByRole("textbox", { name: /intention/i })).toHaveValue("Finish taxes");
    await waitFor(() => {
      expect(coachService.buildPulse).toHaveBeenCalled();
    });
    expect(coachService.buildPulse).toHaveBeenCalledWith(
      repository,
      expect.objectContaining({
        trigger: "auto",
        snapshotInputs: expect.objectContaining({
          entry: expect.objectContaining({ morningIntention: "Finish taxes" }),
        }),
      }),
    );

    vi.mocked(coachService.buildPulse).mockClear();
    await user.click(await screen.findByRole("button", { name: /régénérer/i }));
    await waitFor(() => {
      expect(coachService.buildPulse).toHaveBeenCalledOnce();
    });
    expect(coachService.buildPulse).toHaveBeenCalledWith(
      repository,
      expect.objectContaining({
        trigger: "explicit",
        bypassCache: true,
        snapshotInputs: expect.objectContaining({
          entry: expect.objectContaining({ morningIntention: "Finish taxes" }),
        }),
      }),
    );
  });

  it("reloads the coach pulse when pulseRevision changes", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const proposal: AiProposal = {
      id: "ai-proposal:intention",
      messageId: "ai-message:test",
      type: "intention_draft",
      payloadJson: JSON.stringify({ text: "Focus profond" }),
      status: "pending",
      appliedEntityId: null,
      decidedAt: null,
      createdAt: freshIso,
    };
    const localResult = buildCoachResult(proposal);
    localResult.source = "local";
    localResult.pulse = {
      stance: "open",
      headline: "Brief instantane",
      read: "En attente",
      move: null,
    };
    const stored = buildCoachResult(proposal);
    stored.message.status = "ok";
    stored.source = "cache";
    stored.pulse = {
      stance: "open",
      headline: "Cap d'hier",
      read: "Focus d'hier",
      move: null,
    };
    stored.message.bodyJson = JSON.stringify(stored.pulse);
    stored.message.bodyText = "Cap d'hier";

    const coachService = {
      resultFromMessage: vi.fn(async () => stored),
      buildPulse: vi.fn(async () => localResult),
    } as unknown as CoachPulseService;

    const view = await renderWithApp(<TodayPage />, {
      repository,
      route: "/",
      contextOverrides: { coachService, settings: enabledAiSettings() },
    });

    expect(await screen.findByRole("heading", { name: "Brief instantane" })).toBeInTheDocument();
    vi.mocked(coachService.buildPulse).mockClear();
    vi.mocked(coachService.resultFromMessage).mockClear();

    await repository.saveAiMessage(stored.message);
    view.setPulseRevision(1);

    expect(await screen.findByRole("heading", { name: "Cap d'hier" })).toBeInTheDocument();
    expect(coachService.buildPulse).not.toHaveBeenCalled();
    expect(coachService.resultFromMessage).toHaveBeenCalled();
  });

  it("keeps an in-flight regenerate when pulseRevision changes", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const proposal: AiProposal = {
      id: "ai-proposal:intention",
      messageId: "ai-message:test",
      type: "intention_draft",
      payloadJson: JSON.stringify({ text: "Focus profond" }),
      status: "pending",
      appliedEntityId: null,
      decidedAt: null,
      createdAt: freshIso,
    };
    const localResult = buildCoachResult(proposal);
    localResult.source = "local";
    localResult.pulse = {
      stance: "open",
      headline: "Brief instantane",
      read: "En attente",
      move: null,
    };
    const stored = buildCoachResult(proposal);
    stored.message.status = "ok";
    stored.source = "cache";
    stored.pulse = {
      stance: "open",
      headline: "Pulse planifie",
      read: "Ancien",
      move: null,
    };
    stored.message.bodyJson = JSON.stringify(stored.pulse);
    stored.message.bodyText = "Pulse planifie";
    const regenerated = buildCoachResult(proposal);
    regenerated.source = "ai";
    regenerated.pulse = {
      stance: "open",
      headline: "Regenere maintenant",
      read: "Explicit",
      move: null,
    };

    let resolveExplicit: ((result: CoachPulseResult) => void) | null = null;
    const coachService = {
      resultFromMessage: vi.fn(async () => stored),
      buildPulse: vi.fn((_repository, request: { trigger?: string }) => {
        if (request.trigger === "explicit") {
          return new Promise<CoachPulseResult>((resolve) => {
            resolveExplicit = resolve;
          });
        }
        return Promise.resolve(localResult);
      }),
    } as unknown as CoachPulseService;

    const user = userEvent.setup();
    const view = await renderWithApp(<TodayPage />, {
      repository,
      route: "/",
      contextOverrides: { coachService, settings: enabledAiSettings() },
    });

    expect(await screen.findByRole("heading", { name: "Brief instantane" })).toBeInTheDocument();
    await repository.saveAiMessage(stored.message);
    await user.click(screen.getByRole("button", { name: /régénérer/i }));
    view.setPulseRevision(1);
    const finishExplicit = resolveExplicit as unknown as
      | ((result: CoachPulseResult) => void)
      | null;
    if (!finishExplicit) {
      throw new Error("Expected regenerate to start a model call");
    }
    finishExplicit(regenerated);

    expect(await screen.findByRole("heading", { name: "Regenere maintenant" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Pulse planifie" })).not.toBeInTheDocument();
  });
});

describe("TodayPage pastor verse card", () => {
  const today = getTodayDate();

  const pastorSettings = (overrides: Partial<AppSettings> = {}): AppSettings => ({
    ...defaultAppSettings(),
    aiPastorEnabled: true,
    ...overrides,
  });

  const storedPastorMessage = (
    overrides: Partial<AiMessage> & { bodyJson?: string } = {},
  ): AiMessage => ({
    id: "ai-message:pastor-stored",
    surface: "pastor_verse",
    scopeKey: `pastor:${today}`,
    stance: null,
    kind: "daily",
    inputHash: "hash",
    promptVersion: PASTOR_VERSE_PROMPT_VERSION,
    model: "local",
    status: "ok",
    bodyJson: JSON.stringify({
      pick: "list",
      verseId: "php-4-6-7",
      reference: { book: "PHP", chapter: 4, verseStart: 6, verseEnd: 7 },
      principleKey: null,
      intent: "reinforcement",
      title: "Philippiens 4, 6-7",
      explanation: "Explication stockee",
      practice: null,
    }),
    bodyText: "Philippiens 4, 6-7 — Titre",
    deltaClass: null,
    notified: false,
    tokensPrompt: null,
    tokensCompletion: null,
    latencyMs: null,
    createdAt: `${today}T08:00:00.000Z`,
    ...overrides,
  });

  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    resetPastorVerseAutoAttemptsForTesting();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  /** Stubs the network so a real (non-`localOnly`) `buildVerse` call never reaches OpenRouter. */
  const mockOpenRouterFetch = (verseId = "rom-8-28") => {
    globalThis.fetch = vi.fn(async () =>
      Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                pick: "list",
                verseId,
                principleKey: null,
                intent: "reinforcement",
                title: "Titre IA",
                explanation: "Explication IA",
              }),
            },
          },
        ],
        usage: { prompt_tokens: 5, completion_tokens: 10 },
      }),
    ) as typeof fetch;
  };

  it("renders no card and makes no calls when the flag is off", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const buildVerseSpy = vi.spyOn(PastorVerseService.prototype, "buildVerse");

    await renderWithApp(<TodayPage />, {
      repository,
      contextOverrides: { settings: defaultAppSettings() },
    });

    await screen.findByText(/coach du jour|coach/i);
    expect(screen.queryByText("Verset du jour")).not.toBeInTheDocument();
    expect(buildVerseSpy).not.toHaveBeenCalled();
  });

  it("shows a local verse with a disabled regenerate button when AI is off", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();

    await renderWithApp(<TodayPage />, {
      repository,
      contextOverrides: { settings: pastorSettings({ aiEnabled: false }) },
    });

    const title = await screen.findByText("Verset du jour");
    const pastorSection = title.closest("section") as HTMLElement;
    await waitFor(() => {
      expect(within(pastorSection).getByRole("button", { name: /nouveau verset/i })).toBeDisabled();
    });
    expect(within(pastorSection).getByText("Active l'IA dans les paramètres")).toBeInTheDocument();
  });

  it("renders a stored ok verse without calling buildVerse", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveAiMessage(storedPastorMessage());
    const buildVerseSpy = vi.spyOn(PastorVerseService.prototype, "buildVerse");

    await renderWithApp(<TodayPage />, {
      repository,
      contextOverrides: { settings: pastorSettings({ aiEnabled: true, aiApiKey: "secret" }) },
    });

    expect(await screen.findByText("Explication stockee")).toBeInTheDocument();
    expect(screen.getAllByText("Philippiens 4, 6-7")).toHaveLength(1);
    expect(screen.getByText("À partir de la liste des versets")).toBeInTheDocument();
    expect(
      screen.queryByText(/à lire et prier avec discernement, pas un message divin/),
    ).not.toBeInTheDocument();
    expect(buildVerseSpy).not.toHaveBeenCalled();
  });

  it("calls buildVerse once for the auto AI attempt when nothing is stored", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    mockOpenRouterFetch();
    const buildVerseSpy = vi.spyOn(PastorVerseService.prototype, "buildVerse");

    await renderWithApp(<TodayPage />, {
      repository,
      contextOverrides: { settings: pastorSettings({ aiEnabled: true, aiApiKey: "secret" }) },
    });

    await screen.findByText("Verset du jour");
    await waitFor(() => {
      const autoCalls = buildVerseSpy.mock.calls.filter(
        ([, request]) => request.trigger === "auto" && !request.localOnly,
      );
      expect(autoCalls).toHaveLength(1);
    });
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it("renders inside StrictMode with exactly one AI call and one saved row", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    mockOpenRouterFetch();
    const buildVerseSpy = vi.spyOn(PastorVerseService.prototype, "buildVerse");

    await renderWithApp(<TodayPage />, {
      repository,
      strictMode: true,
      contextOverrides: { settings: pastorSettings({ aiEnabled: true, aiApiKey: "secret" }) },
    });

    await screen.findByText("Verset du jour");
    await waitFor(() => {
      const autoCalls = buildVerseSpy.mock.calls.filter(
        ([, request]) => request.trigger === "auto" && !request.localOnly,
      );
      expect(autoCalls).toHaveLength(1);
    });

    await waitFor(async () => {
      const messages = await repository.listAiMessages("pastor_verse");
      const okRows = messages.filter((message) => message.status === "ok");
      expect(okRows).toHaveLength(1);
    });
  });

  it("renders inside StrictMode with AI off with exactly one persisting call and one local row", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const buildVerseSpy = vi.spyOn(PastorVerseService.prototype, "buildVerse");

    await renderWithApp(<TodayPage />, {
      repository,
      strictMode: true,
      contextOverrides: { settings: pastorSettings({ aiEnabled: false }) },
    });

    await screen.findByText("Verset du jour");
    await waitFor(() => {
      // The no-AI path's persisting call (no `localOnly` flag) must be deduped across
      // StrictMode's double effect invocation exactly like the AI-configured auto attempt above
      // — otherwise two concurrent calls would race to insert two `ai_messages` rows for the same
      // deterministic `(surface, scopeKey, inputHash)`.
      const persistingCalls = buildVerseSpy.mock.calls.filter(
        ([, request]) => request.trigger === "auto" && !request.localOnly,
      );
      expect(persistingCalls).toHaveLength(1);
    });

    await waitFor(async () => {
      const messages = await repository.listAiMessages("pastor_verse");
      const localRows = messages.filter((message) => message.status === "local");
      expect(localRows).toHaveLength(1);
    });
  });

  it("still shows a verse with a visible warning when the initial repository read rejects (no prior result)", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    // Fails before anything has ever been shown for today — `run()`'s catch has no `latestResult`
    // yet, so it must fall back to `buildOfflineFallbackResult` rather than leaving the card null.
    vi.spyOn(repository, "getLatestAiMessage").mockRejectedValueOnce(new Error("SQLITE_BUSY"));

    await renderWithApp(<TodayPage />, {
      repository,
      contextOverrides: { settings: pastorSettings({ aiEnabled: false }) },
    });

    const title = await screen.findByText("Verset du jour");
    const pastorSection = title.closest("section") as HTMLElement;
    // A verse still renders (the card never returns null just because a repository read failed).
    await waitFor(() => {
      expect(pastorSection.querySelector(".pastor-verse__reference")).not.toBeNull();
    });
    expect(within(pastorSection).getByText(/Le verset n'a pas pu être chargé/)).toBeInTheDocument();
  });

  it("keeps the already-shown verse with a visible warning when a later repository call rejects", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    mockOpenRouterFetch();
    // The first two calls are the `loadLatestPastorVerse` "ok"/"local" cache checks (nothing
    // stored yet); the third is the auto-attempt's `latestPastorFallbackAt` cooldown check, which
    // runs only after the ephemeral local paint already set a result via `applyResult`. Failing
    // it there exercises the catch's "has a prior `latestResult`" branch.
    vi.spyOn(repository, "getLatestAiMessage")
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error("SQLITE_BUSY"));

    await renderWithApp(<TodayPage />, {
      repository,
      contextOverrides: { settings: pastorSettings({ aiEnabled: true, aiApiKey: "secret" }) },
    });

    const title = await screen.findByText("Verset du jour");
    const pastorSection = title.closest("section") as HTMLElement;
    await waitFor(() => {
      expect(
        within(pastorSection).getByText(/Le verset n'a pas pu être chargé/),
      ).toBeInTheDocument();
    });
    // The verse shown is still the one already painted before the failure — the card must not
    // clear it in favor of an empty/null state.
    expect(pastorSection.querySelector(".pastor-verse__reference")).not.toBeNull();
  });

  it("keeps the current verse with a visible warning when regenerate rejects", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveAiMessage(storedPastorMessage());
    vi.spyOn(PastorVerseService.prototype, "buildVerse").mockRejectedValueOnce(
      new Error("network down"),
    );

    const user = userEvent.setup();
    await renderWithApp(<TodayPage />, {
      repository,
      contextOverrides: { settings: pastorSettings({ aiEnabled: true, aiApiKey: "secret" }) },
    });

    await screen.findByText("Explication stockee");
    await user.click(screen.getByRole("button", { name: /nouveau verset/i }));

    await waitFor(() => {
      expect(screen.getByText(/Le verset n'a pas pu être chargé/)).toBeInTheDocument();
    });
    // The verse on screen is unchanged — a failed regenerate must never blank the card.
    expect(screen.getByText("Explication stockee")).toBeInTheDocument();
  });

  it("does not attempt AI again when a fallback row is less than 60 minutes old", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveAiMessage(
      storedPastorMessage({
        id: "ai-message:pastor-fallback",
        status: "fallback",
        createdAt: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
      }),
    );
    const buildVerseSpy = vi.spyOn(PastorVerseService.prototype, "buildVerse");

    await renderWithApp(<TodayPage />, {
      repository,
      contextOverrides: { settings: pastorSettings({ aiEnabled: true, aiApiKey: "secret" }) },
    });

    await screen.findByText("Verset du jour");
    await waitFor(() => {
      expect(buildVerseSpy).toHaveBeenCalledTimes(1);
    });
    expect(buildVerseSpy).toHaveBeenCalledWith(
      repository,
      expect.objectContaining({ localOnly: true }),
    );
  });

  it("does not retrigger the pastor verse effect when journal fields are saved", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveAiMessage(storedPastorMessage());
    const buildVerseSpy = vi.spyOn(PastorVerseService.prototype, "buildVerse");

    const user = userEvent.setup();
    await renderWithApp(<TodayPage />, {
      repository,
      route: "/",
      contextOverrides: { settings: pastorSettings({ aiEnabled: true, aiApiKey: "secret" }) },
    });

    await screen.findByText("Explication stockee");
    buildVerseSpy.mockClear();

    const field = screen.getByRole("textbox", { name: /réflexion/i });
    await user.type(field, "Reflexion du jour");
    await user.tab();

    await waitFor(async () => {
      const saved = await repository.getDailyEntry(today);
      expect(saved?.nightReflection).toBe("Reflexion du jour");
    });
    expect(buildVerseSpy).not.toHaveBeenCalled();
  });

  it("calls buildVerse with explicit trigger and excluded ids on Nouveau verset", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveAiMessage(storedPastorMessage());
    mockOpenRouterFetch();

    const user = userEvent.setup();
    await renderWithApp(<TodayPage />, {
      repository,
      contextOverrides: { settings: pastorSettings({ aiEnabled: true, aiApiKey: "secret" }) },
    });

    await screen.findByText("Explication stockee");
    const buildVerseSpy = vi.spyOn(PastorVerseService.prototype, "buildVerse");

    await user.click(screen.getByRole("button", { name: /nouveau verset/i }));

    await waitFor(() => {
      expect(buildVerseSpy).toHaveBeenCalledWith(
        repository,
        expect.objectContaining({
          trigger: "explicit",
          excludeVerseIds: ["php-4-6-7"],
        }),
      );
    });
  });

  it("shows Suggestion IA and the reflection for an off-list pick, never model-authored verse text", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveAiMessage(
      storedPastorMessage({
        bodyJson: JSON.stringify({
          pick: "outside",
          verseId: null,
          reference: { book: "GEN", chapter: 1, verseStart: 1, verseEnd: 1 },
          principleKey: null,
          intent: "new_teaching",
          title: "Genèse 1, 1",
          explanation: "Explication hors catalogue",
          practice: null,
        }),
      }),
    );

    await renderWithApp(<TodayPage />, {
      repository,
      contextOverrides: { settings: pastorSettings({ aiEnabled: true, aiApiKey: "secret" }) },
    });

    expect(await screen.findByText("Explication hors catalogue")).toBeInTheDocument();
    expect(screen.getAllByText("Genèse 1, 1")).toHaveLength(1);
    expect(screen.getByText("Suggestion IA")).toBeInTheDocument();
    expect(screen.queryByText("Lis le passage dans ta Bible.")).not.toBeInTheDocument();
    expect(screen.queryByText("À partir de la liste des versets")).not.toBeInTheDocument();
  });

  it("hides the add-to-list button for an off-list pick with no principle key", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveAiMessage(
      storedPastorMessage({
        bodyJson: JSON.stringify({
          pick: "outside",
          verseId: null,
          reference: { book: "GEN", chapter: 1, verseStart: 1, verseEnd: 1 },
          principleKey: null,
          intent: "new_teaching",
          title: "Genèse 1, 1",
          explanation: "Explication hors catalogue",
          practice: null,
        }),
      }),
    );

    await renderWithApp(<TodayPage />, {
      repository,
      contextOverrides: { settings: pastorSettings({ aiEnabled: true, aiApiKey: "secret" }) },
    });

    await screen.findByText("Explication hors catalogue");
    expect(screen.queryByRole("button", { name: /ajouter à ma liste/i })).not.toBeInTheDocument();
  });

  it("adds an off-list pick to the preferred list and disables the button after", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveAiMessage(
      storedPastorMessage({
        bodyJson: JSON.stringify({
          pick: "outside",
          verseId: null,
          reference: { book: "JOB", chapter: 42, verseStart: 10, verseEnd: 10 },
          principleKey: "managedSolitude",
          intent: "new_teaching",
          title: "Job 42, 10",
          explanation: "Apres l'epreuve, une restauration est possible.",
          practice: null,
        }),
      }),
    );

    const user = userEvent.setup();
    await renderWithApp(<TodayPage />, {
      repository,
      contextOverrides: { settings: pastorSettings({ aiEnabled: true, aiApiKey: "secret" }) },
    });

    const addButton = await screen.findByRole("button", { name: /ajouter à ma liste/i });
    await user.click(addButton);

    // Persisted through the same atomic updater used by other settings writers.
    await waitFor(async () => {
      const settings = await repository.getSettings();
      expect(settings.aiPastorCustomVerses).toEqual([
        expect.objectContaining({
          id: "custom-job-42-10",
          reference: { book: "JOB", chapter: 42, verseStart: 10, verseEnd: 10 },
          principleKeys: ["managedSolitude"],
        }),
      ]);
    });
    expect(await screen.findByRole("button", { name: /ajoutée à ma liste/i })).toBeDisabled();
  });

  it("surfaces a visible, retryable warning when adding to the catalog fails", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveAiMessage(
      storedPastorMessage({
        bodyJson: JSON.stringify({
          pick: "outside",
          verseId: null,
          reference: { book: "JOB", chapter: 42, verseStart: 10, verseEnd: 10 },
          principleKey: "managedSolitude",
          intent: "new_teaching",
          title: "Job 42, 10",
          explanation: "Apres l'epreuve, une restauration est possible.",
          practice: null,
        }),
      }),
    );

    const user = userEvent.setup();
    await renderWithApp(<TodayPage />, {
      repository,
      contextOverrides: { settings: pastorSettings({ aiEnabled: true, aiApiKey: "secret" }) },
    });

    const addButton = await screen.findByRole("button", { name: /ajouter à ma liste/i });
    vi.spyOn(repository, "updateSettings").mockRejectedValueOnce(
      // The raw technical message (e.g. a SQLite `UNIQUE constraint failed: ...`) must never
      // reach the French UI — only a translated warning does (see `pastor.addToListError`).
      new Error("UNIQUE constraint failed: app_settings.id"),
    );
    await user.click(addButton);

    expect(await screen.findByText("L'ajout à ta liste a échoué. Réessaie.")).toBeInTheDocument();
    expect(screen.queryByText(/UNIQUE constraint failed/i)).not.toBeInTheDocument();
    // Failure must leave the action retryable, never optimistically marked as done.
    expect(screen.getByRole("button", { name: /ajouter à ma liste/i })).toBeEnabled();
  });
});

const buildFinanceAccount = (overrides: Record<string, unknown> = {}) => {
  const timestamp = new Date().toISOString();
  return {
    id: "",
    name: "Compte chèques",
    institution: null,
    type: "checking" as const,
    currency: "CAD",
    ownerPersonId: null,
    ownership: "individual" as const,
    onBudget: true,
    closed: false,
    openingBalanceMinor: 0,
    currentBalanceMinor: null,
    balanceAsOf: null,
    externalKey: null,
    notes: null,
    sortOrder: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
    ...overrides,
  };
};

describe("TodayPage finance alerts card", () => {
  const seedExhaustedEnvelope = async (repository: MemoryRepository) => {
    const account = await repository.saveFinanceAccount(buildFinanceAccount());
    await repository.seedFinanceDefaultCategories();
    const monthKey = getTodayDate().slice(0, 7);
    await repository.setFinanceBudgetAssignment(monthKey, "fincat:alimentation.epicerie", 5_000);
    await repository.saveFinanceTransaction({
      id: "",
      accountId: account.id,
      postedDate: getTodayDate(),
      // Overspent, not just emptied: on the month's last day an emptied envelope is settled.
      amountMinor: -5_001,
      currency: "CAD",
      descriptionRaw: "IGA",
      descriptionOriginal: null,
      merchantKey: "IGA",
      merchantDisplay: null,
      categoryId: "fincat:alimentation.epicerie",
      categorySource: "default",
      categoryConfidence: null,
      categorizedAt: null,
      personId: null,
      notes: null,
      labelsJson: null,
      pending: false,
      isTransfer: false,
      transferGroupId: null,
      excludedFromBudget: false,
      excludedFromReports: false,
      hasSplits: false,
      importBatchId: null,
      dedupeHash: "dedupe-1",
      sourceRowJson: null,
      createdAt: "",
      updatedAt: "",
    });
  };

  it("is absent when financeEnabled is false", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await seedExhaustedEnvelope(repository);

    await renderWithApp(<TodayPage />, {
      repository,
      contextOverrides: {
        settings: { ...defaultAppSettings(), financeEnabled: false, financeAlertsOnToday: true },
      },
    });

    expect(screen.queryByText("Alertes finances")).not.toBeInTheDocument();
  });

  it("is absent when financeAlertsOnToday is false", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await seedExhaustedEnvelope(repository);

    await renderWithApp(<TodayPage />, {
      repository,
      contextOverrides: {
        settings: { ...defaultAppSettings(), financeEnabled: true, financeAlertsOnToday: false },
      },
    });

    expect(screen.queryByText("Alertes finances")).not.toBeInTheDocument();
  });

  it("shows the exhausted envelope alert when financeEnabled and financeAlertsOnToday are on", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await seedExhaustedEnvelope(repository);

    await renderWithApp(<TodayPage />, {
      repository,
      contextOverrides: {
        settings: { ...defaultAppSettings(), financeEnabled: true, financeAlertsOnToday: true },
      },
    });

    expect(await screen.findByText("Alertes finances")).toBeInTheDocument();
    expect(await screen.findByText(/enveloppe épuisée/i)).toBeInTheDocument();
  });
});

describe("TodayPage time allocation", () => {
  it("offers to fill today", async () => {
    await renderWithApp(<TodayPage />);

    expect(await screen.findByRole("link", { name: "Remplir ma journée" })).toHaveAttribute(
      "href",
      `/temps?date=${getTodayDate()}&run=1`,
    );
  });

  it("marks the quote of the day as a favourite", async () => {
    const user = userEvent.setup();
    const repository = new MemoryRepository();

    await renderWithApp(<TodayPage />, { repository });
    await user.click(await screen.findByRole("button", { name: "Citation favorite" }));

    await waitFor(async () => {
      expect((await repository.getSettings()).favoriteQuotes).toHaveLength(1);
    });
  });

  it("shows the quote of the day as one quiet line under the date", async () => {
    await renderWithApp(<TodayPage />);

    const line = await screen.findByText(/«.+»/, { selector: ".quote-line" });
    expect(line).toBeInTheDocument();
    expect(line.closest(".page")).not.toBeNull();
  });

  it("lists overdue and due-today work first, and counts answers until the day closes", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const today = getTodayDate();
    await repository.createTask({
      title: "Facture en retard",
      bucket: "next_action",
      deadline: "2020-01-01",
    });
    await repository.createTask({
      title: "Due aujourd'hui",
      bucket: "next_action",
      deadline: today,
    });
    await repository.createTask({ title: "Sans date", bucket: "next_action" });

    await renderWithApp(<TodayPage />, { repository });

    const card = await screen.findByRole("region", { name: "À faire aujourd'hui" });
    expect(await within(card).findByText("Facture en retard")).toBeInTheDocument();
    expect(within(card).getByText("Due aujourd'hui")).toBeInTheDocument();
    expect(within(card).queryByText("Sans date")).not.toBeInTheDocument();
    expect(screen.getByText("0 / 14 répondus")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ouvrir le matin" })).toHaveClass("button--primary");
  });

  it("refreshes the day's counts when a task is completed from the Today card", async () => {
    const user = userEvent.setup();
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.createTask({
      title: "À finir",
      bucket: "next_action",
      deadline: getTodayDate(),
    });

    await renderWithApp(<TodayPage />, { repository });

    const done = () => screen.getByRole("button", { name: /^Réalisées/ });
    await waitFor(() => expect(done()).toHaveTextContent("0"));
    const card = screen.getByRole("region", { name: "À faire aujourd'hui" });
    await user.click(await within(card).findByRole("button", { name: "Terminée" }));

    await waitFor(() => expect(done()).toHaveTextContent("1"));
  });

  it("keeps up to three chosen priorities at the top of the day", async () => {
    const user = userEvent.setup();
    const repository = new MemoryRepository();
    await repository.initialize();
    for (const title of ["Un", "Deux", "Trois", "Quatre"]) {
      await repository.createTask({ title, bucket: "next_action" });
    }
    let settings = await repository.getSettings();
    const context = {
      get settings() {
        return settings;
      },
      updateSettings: async (updater: Parameters<typeof repository.updateSettings>[0]) => {
        settings = await repository.updateSettings(updater);
        return settings;
      },
    };

    await renderWithApp(<TodayPage />, { repository, contextOverrides: context });

    await user.click(
      await screen.findByRole("button", { name: "Choisir mes priorités (0 sur 3)" }),
    );
    await user.click(screen.getByRole("checkbox", { name: "Deux" }));

    await waitFor(async () =>
      expect((await repository.getSettings()).todayPriorities.taskIds).toHaveLength(1),
    );
    expect((await repository.getSettings()).todayPriorities.date).toBe(getTodayDate());
  });
});
