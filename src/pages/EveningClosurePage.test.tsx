import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createEmptyDailyEntry, defaultAppSettings } from "../domain/daily-entry";
import type { AiProposal, AppSettings, CoachPulseResult } from "../domain/types";
import type { CoachPulseService } from "../lib/ai/coach-pulse-service";
import { stringifyCommitmentDetail } from "../lib/ai/memory/detail";
import { getTodayDate } from "../lib/date";
import { createTaskFromInput } from "../lib/gtd/engine";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { renderWithApp } from "../test/test-utils";
import { EveningClosurePage } from "./EveningClosurePage";

// Suggestions expire, so fixtures shown on today's page must be recent.
const freshIso = new Date().toISOString();

const today = getTodayDate();

const enabledAiSettings = (): AppSettings => {
  const settings = defaultAppSettings();
  settings.aiEnabled = true;
  settings.aiApiKey = "secret";
  return settings;
};

const buildCoachResult = (
  proposal: AiProposal,
  status: CoachPulseResult["message"]["status"] = "ok",
): CoachPulseResult => ({
  message: {
    id: "ai-message:close",
    surface: "coach_pulse",
    scopeKey: `${today}#close`,
    stance: "close",
    kind: "close",
    inputHash: "hash-close",
    promptVersion: "coach_pulse.v1",
    model: "local",
    status,
    bodyJson: JSON.stringify({
      stance: "close",
      headline: "Cloture",
      read: "Lecture",
      move: null,
      tomorrowFocusDraft: "Dormir tot",
    }),
    bodyText: "Cloture",
    deltaClass: null,
    notified: false,
    tokensPrompt: null,
    tokensCompletion: null,
    latencyMs: null,
    createdAt: freshIso,
  },
  pulse: {
    stance: "close",
    headline: "Cloture",
    read: "Lecture",
    move: null,
    tomorrowFocusDraft: "Dormir tot",
  },
  proposals: [proposal],
  source: status === "ok" ? "cache" : "local",
});

const tomorrowProposal = (): AiProposal => ({
  id: "ai-proposal:tomorrow",
  messageId: "ai-message:close",
  type: "tomorrow_focus_draft",
  payloadJson: JSON.stringify({ text: "Preparer la presentation" }),
  status: "pending",
  appliedEntityId: null,
  decidedAt: null,
  createdAt: freshIso,
});

describe("EveningClosurePage coach proposals", () => {
  it("prefills and saves tomorrow focus on accept", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const proposal = tomorrowProposal();
    const coachService = {
      buildPulse: vi.fn(async () => buildCoachResult(proposal)),
    } as unknown as CoachPulseService;

    await repository.saveAiProposal(proposal);
    const saveDailyEntry = vi.spyOn(repository, "patchDailyEntry");
    const acceptAiProposal = vi.spyOn(repository, "acceptAiProposal");

    const user = userEvent.setup();
    await renderWithApp(<EveningClosurePage />, {
      repository,
      route: "/fermeture-soir",
      contextOverrides: { coachService, settings: defaultAppSettings() },
    });

    await screen.findByText("Preparer la presentation");
    saveDailyEntry.mockClear();

    await user.click(screen.getByRole("button", { name: /accepter/i }));

    expect(await screen.findByDisplayValue("Preparer la presentation")).toBeInTheDocument();
    expect(acceptAiProposal).toHaveBeenCalledWith(
      "ai-proposal:tomorrow",
      expect.objectContaining({ kind: "dailyEntry" }),
    );
    const stored = await repository.getDailyEntry(today);
    expect(stored?.tomorrowFocus).toBe("Preparer la presentation");
    expect((await repository.listAiProposals(proposal.messageId))[0].status).toBe("accepted");
  });

  it("records dismissed proposals without saving the daily entry", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const proposal = tomorrowProposal();
    const coachService = {
      buildPulse: vi.fn(async () => buildCoachResult(proposal)),
    } as unknown as CoachPulseService;

    await repository.saveAiProposal(proposal);
    const saveDailyEntry = vi.spyOn(repository, "patchDailyEntry");
    const decideAiProposal = vi.spyOn(repository, "decideAiProposal");

    const user = userEvent.setup();
    await renderWithApp(<EveningClosurePage />, {
      repository,
      route: "/fermeture-soir",
      contextOverrides: { coachService, settings: defaultAppSettings() },
    });

    await screen.findByText("Preparer la presentation");
    saveDailyEntry.mockClear();

    await user.click(screen.getByRole("button", { name: /ignorer/i }));

    await waitFor(() => {
      expect(decideAiProposal).toHaveBeenCalledWith("ai-proposal:tomorrow", "dismissed");
    });
    expect(saveDailyEntry).not.toHaveBeenCalled();
  });

  it("shows a stored ok close pulse when AI is off without calling the model", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const proposal = tomorrowProposal();
    const stored = buildCoachResult(proposal);
    await repository.saveAiMessage(stored.message);
    await repository.saveAiProposal(proposal);

    const coachService = {
      resultFromMessage: vi.fn(async () => stored),
      buildPulse: vi.fn(async () => stored),
    } as unknown as CoachPulseService;

    await renderWithApp(<EveningClosurePage />, {
      repository,
      route: "/fermeture-soir",
      contextOverrides: { coachService, settings: defaultAppSettings() },
    });

    expect(await screen.findByText("Cloture")).toBeInTheDocument();
    expect(await screen.findByText("Preparer la presentation")).toBeInTheDocument();
    expect(coachService.buildPulse).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /demander au coach/i })).not.toBeInTheDocument();
    expect(screen.getByText("Active l'IA dans les paramètres")).toBeInTheDocument();
  });

  it("shows a stored ok close pulse when AI is configured without calling the model again", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const proposal = tomorrowProposal();
    const stored = buildCoachResult(proposal);
    await repository.saveAiMessage(stored.message);
    await repository.saveAiProposal(proposal);

    const coachService = {
      resultFromMessage: vi.fn(async () => stored),
      buildPulse: vi.fn(async () => stored),
    } as unknown as CoachPulseService;

    await renderWithApp(<EveningClosurePage />, {
      repository,
      route: "/fermeture-soir",
      contextOverrides: { coachService, settings: enabledAiSettings() },
    });

    expect(await screen.findByText("Cloture")).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(coachService.buildPulse).not.toHaveBeenCalled();
  });

  it("retries after a persisted fallback close pulse", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const proposal = tomorrowProposal();
    const fallback = buildCoachResult(proposal, "fallback");
    await repository.saveAiMessage(fallback.message);
    await repository.saveAiProposal(proposal);

    const coachService = {
      resultFromMessage: vi.fn(async () => fallback),
      buildPulse: vi.fn(async () => buildCoachResult(proposal)),
    } as unknown as CoachPulseService;

    await renderWithApp(<EveningClosurePage />, {
      repository,
      route: "/fermeture-soir",
      contextOverrides: { coachService, settings: enabledAiSettings() },
    });

    await waitFor(() => {
      expect(coachService.buildPulse).toHaveBeenCalledOnce();
    });
    expect(coachService.resultFromMessage).not.toHaveBeenCalled();
  });

  it("does not reload the close pulse when evening fields are saved", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const proposal = tomorrowProposal();
    const stored = buildCoachResult(proposal);
    await repository.saveAiMessage(stored.message);
    await repository.saveAiProposal(proposal);
    const saveDailyEntry = vi.spyOn(repository, "patchDailyEntry");

    const coachService = {
      resultFromMessage: vi.fn(async () => stored),
      buildPulse: vi.fn(async () => stored),
    } as unknown as CoachPulseService;

    const user = userEvent.setup();
    await renderWithApp(<EveningClosurePage />, {
      repository,
      route: "/fermeture-soir",
      contextOverrides: { coachService, settings: enabledAiSettings() },
    });

    expect(await screen.findByText("Cloture")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /régénérer/i })).toBeEnabled();
    vi.mocked(coachService.buildPulse).mockClear();
    saveDailyEntry.mockClear();

    await user.type(screen.getByRole("spinbutton", { name: /course/i }), "30");

    await waitFor(() => {
      expect(saveDailyEntry).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(screen.getByRole("spinbutton", { name: /course/i })).toHaveValue(30);
    });
    expect(coachService.buildPulse).not.toHaveBeenCalled();
  });

  it("reloads the close pulse when regenerate is clicked after evening edits", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const proposal = tomorrowProposal();
    const stored = buildCoachResult(proposal);
    await repository.saveAiMessage(stored.message);
    await repository.saveAiProposal(proposal);
    const saveDailyEntry = vi.spyOn(repository, "patchDailyEntry");

    const coachService = {
      resultFromMessage: vi.fn(async () => stored),
      buildPulse: vi.fn(async () => stored),
    } as unknown as CoachPulseService;

    const user = userEvent.setup();
    await renderWithApp(<EveningClosurePage />, {
      repository,
      route: "/fermeture-soir",
      contextOverrides: { coachService, settings: enabledAiSettings() },
    });

    expect(await screen.findByText("Cloture")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /régénérer/i })).toBeEnabled();
    vi.mocked(coachService.buildPulse).mockClear();

    await user.type(screen.getByRole("spinbutton", { name: /course/i }), "30");
    await waitFor(() => {
      expect(saveDailyEntry).toHaveBeenCalled();
    });
    expect(await screen.findByRole("button", { name: /régénérer/i })).toBeEnabled();

    await user.click(screen.getByRole("button", { name: /régénérer/i }));

    await waitFor(() => {
      expect(coachService.buildPulse).toHaveBeenCalledOnce();
    });
    expect(coachService.buildPulse).toHaveBeenCalledWith(
      repository,
      expect.objectContaining({
        stance: "close",
        trigger: "explicit",
        bypassCache: true,
      }),
    );
  });

  it("resolves due commitments on open when AI is disabled", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const proposal = tomorrowProposal();
    await repository.saveAiMemory({
      id: "ai-memory:commitment",
      kind: "commitment",
      statement: "8 pomodoros",
      detail: stringifyCommitmentDetail({ metricKey: "pomodoris", target: 8 }),
      confidence: 1,
      source: "ai_extracted",
      status: "active",
      evidenceFrom: null,
      evidenceTo: null,
      createdAt: "2026-08-28T20:00:00.000Z",
      lastConfirmedAt: "2026-08-28T20:00:00.000Z",
      expiresAt: today,
      pinned: false,
    });
    await repository.saveDailyEntry(createEmptyDailyEntry(today));

    const coachService = {
      buildPulse: vi.fn(async () => buildCoachResult(proposal)),
    } as unknown as CoachPulseService;

    await renderWithApp(<EveningClosurePage />, {
      repository,
      route: "/fermeture-soir",
      contextOverrides: { coachService, settings: defaultAppSettings() },
    });

    await screen.findByText("Preparer la presentation");

    const archived = await repository.listAiMemories({ status: "archived", kind: "commitment" });
    expect(archived).toHaveLength(1);
    expect(archived[0]?.detail.match(/\[resolved:/g)).toHaveLength(1);
    await expect(
      repository.listAiMemories({ status: "active", kind: "commitment" }),
    ).resolves.toHaveLength(0);
  });

  it("folds what was answered before the page opened and counts progress", async () => {
    const user = userEvent.setup();
    const repository = new MemoryRepository();
    await repository.initialize();
    const entry = createEmptyDailyEntry(getTodayDate());
    entry.principleChecks.priereDuMatin = true;
    await repository.saveDailyEntry(entry);

    await renderWithApp(<EveningClosurePage />, { repository });

    const summary = await screen.findByText("Déjà répondu (1)");
    expect(summary.closest("details")).not.toHaveAttribute("open");
    expect(screen.getByText("1 sur 14 principes répondus")).toBeInTheDocument();

    // An answer given now stays where it is.
    const group = screen.getByRole("group", { name: "Écriture" });
    await user.click(within(group).getByRole("button", { name: "Oui" }));
    expect(await screen.findByText("2 sur 14 principes répondus")).toBeInTheDocument();
    expect(screen.getByText("Déjà répondu (1)")).toBeInTheDocument();
    expect(group).toBeInTheDocument();
  });

  it("ends the day on a recap instead of jumping away", async () => {
    const user = userEvent.setup();
    const repository = new MemoryRepository();
    await repository.initialize();

    await renderWithApp(<EveningClosurePage />, { repository });

    await user.type(await screen.findByLabelText(/réflexion du soir/i), "Belle marche.");
    await user.click(screen.getByRole("button", { name: /clôturer|fermer la journée/i }));

    const recap = await screen.findByTestId("day-recap");
    expect(recap).toHaveTextContent("Principes tenus");
    expect(screen.getByText("« Belle marche. »")).toBeInTheDocument();
    expect((await repository.getDailyEntry(getTodayDate()))?.status).toBe("closed");

    await user.click(screen.getByRole("button", { name: "Revoir la soirée" }));
    expect(screen.queryByTestId("day-recap")).not.toBeInTheDocument();
  });

  it("recalls in the recap whether the day's priorities were done", async () => {
    const user = userEvent.setup();
    const repository = new MemoryRepository();
    await repository.initialize();
    const task = await repository.saveTask(
      createTaskFromInput({ title: "Appeler la banque", bucket: "next_action" }),
    );
    const settings = {
      ...defaultAppSettings(),
      todayPriorities: { date: getTodayDate(), taskIds: [task.id] },
    };

    await renderWithApp(<EveningClosurePage />, { repository, contextOverrides: { settings } });
    await user.click(await screen.findByRole("button", { name: /clôturer|fermer la journée/i }));

    const list = await screen.findByRole("list", { name: "Priorités du jour" });
    expect(list).toHaveTextContent("Appeler la banque");
    expect(list).toHaveTextContent("Pas encore");
  });
});
