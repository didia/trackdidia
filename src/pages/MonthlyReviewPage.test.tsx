import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, vi } from "vitest";
import { createEmptyAnnualGoal } from "../domain/annual-goals";
import { createEmptyDailyEntry, defaultAppSettings } from "../domain/daily-entry";
import { createEmptyMonthlyReview, updateMonthlyReviewNote } from "../domain/monthly-review";
import { loadLatestMonthlySynthesis } from "../lib/ai/monthly-synthesis-loader";
import { MonthlySynthesisService } from "../lib/ai/monthly-synthesis-service";
import type { AiProvider } from "../lib/ai/provider";
import * as dateModule from "../lib/date";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { renderWithApp } from "../test/test-utils";
import { MonthlyReviewPage } from "./MonthlyReviewPage";

const mockBuildSynthesisPreferStored = () => {
  const buildSynthesis = MonthlySynthesisService.prototype.buildSynthesis;
  vi.spyOn(MonthlySynthesisService.prototype, "buildSynthesis").mockImplementation(
    async (repository, request) => {
      const loaderService = new MonthlySynthesisService({
        generateStructured: vi.fn(),
      } as unknown as AiProvider);
      const stored = await loadLatestMonthlySynthesis(repository, loaderService, request.monthKey);
      if (stored) {
        return stored;
      }
      return buildSynthesis.call(
        new MonthlySynthesisService({ generateStructured: vi.fn() } as unknown as AiProvider),
        repository,
        request,
      );
    },
  );
};

describe("MonthlyReviewPage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("loads a month and saves ritual notes", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();

    for (const date of ["2026-04-01", "2026-04-02"]) {
      const entry = createEmptyDailyEntry(date);
      entry.metrics.qualiteSommeil = 80;
      entry.metrics.tempsEcranTelephone = 100;
      entry.metrics.pomodoris = 4;
      entry.metrics.tachesAjoutes = 4;
      entry.metrics.tachesRealises = 3;
      entry.principleChecks.priereDuMatin = true;
      entry.principleChecks.respectTrc = true;
      await repository.saveDailyEntry(entry);
    }

    const user = userEvent.setup();
    await renderWithApp(<MonthlyReviewPage />, { repository, route: "/mois" });

    const monthInput = await screen.findByLabelText(/mois à relire/i);
    await user.clear(monthInput);
    await user.type(monthInput, "2026-04");
    await user.click(screen.getByRole("button", { name: /charger le mois/i }));

    const notesField = await screen.findByLabelText(/notes bilan/i);
    await user.type(notesField, "Mois intense.");

    await waitFor(async () => {
      await expect(repository.getMonthlyReview("2026-04")).resolves.toMatchObject({
        notes: expect.objectContaining({
          bilan: "Mois intense.",
        }),
      });
    });
  });

  it.each(["before returning", "while loading"])(
    "restores a failed month's draft when the save rejects %s and allows retry",
    async (failureTiming) => {
      const repository = new MemoryRepository();
      await repository.initialize();
      await repository.saveMonthlyReview(
        updateMonthlyReviewNote(createEmptyMonthlyReview("2026-03"), "bilan", "Stored notes"),
      );
      const originalSave = repository.saveMonthlyReview.bind(repository);
      let releaseSave!: () => void;
      const gate = new Promise<void>((resolve) => {
        releaseSave = resolve;
      });
      let failWrites = true;
      let failedWrites = 0;
      const saveSpy = vi
        .spyOn(repository, "saveMonthlyReview")
        .mockImplementation(async (review) => {
          if (failWrites) {
            await gate;
            failedWrites += 1;
            throw new Error("disk full");
          }
          return originalSave(review);
        });
      await renderWithApp(<MonthlyReviewPage />, { repository, route: "/mois?month=2026-03" });
      const notes = await screen.findByLabelText(/notes bilan/i);
      fireEvent.change(notes, { target: { value: "Unsaved notes" } });
      await waitFor(() => expect(saveSpy).toHaveBeenCalled());
      if (failureTiming === "before returning") {
        await act(async () => releaseSave());
        await waitFor(() => expect(failedWrites).toBeGreaterThan(0));
      }
      fireEvent.change(screen.getByLabelText(/mois à relire/i), { target: { value: "2026-04" } });
      fireEvent.click(screen.getByRole("button", { name: /charger le mois/i }));
      await waitFor(() => expect(screen.getByLabelText(/notes bilan/i)).toHaveValue(""));
      fireEvent.change(screen.getByLabelText(/mois à relire/i), { target: { value: "2026-03" } });
      fireEvent.click(screen.getByRole("button", { name: /charger le mois/i }));
      if (failureTiming === "while loading") {
        expect(screen.getByText("Chargement de la revue mensuelle...")).toBeInTheDocument();
        await act(async () => releaseSave());
      }
      await waitFor(() =>
        expect(screen.getByLabelText(/notes bilan/i)).toHaveValue("Unsaved notes"),
      );
      expect(screen.getByLabelText(/mois à relire/i)).toHaveValue("2026-03");
      expect((await repository.getMonthlyReview("2026-03"))?.notes.bilan).toBe("Stored notes");
      failWrites = false;
      fireEvent.change(screen.getByLabelText(/notes bilan/i), {
        target: { value: "Unsaved notes retry" },
      });
      await waitFor(async () => {
        expect((await repository.getMonthlyReview("2026-03"))?.notes.bilan).toBe(
          "Unsaved notes retry",
        );
      });
      fireEvent.click(screen.getByRole("button", { name: /charger le mois/i }));
      await waitFor(() =>
        expect(screen.getByLabelText(/notes bilan/i)).toHaveValue("Unsaved notes retry"),
      );
    },
  );

  it("defaults to the previous month on the first Saturday", async () => {
    vi.spyOn(dateModule, "getTodayDate").mockReturnValue("2026-04-04");

    const repository = new MemoryRepository();
    await repository.initialize();
    let previous = createEmptyMonthlyReview("2026-03");
    previous = updateMonthlyReviewNote(previous, "bilan", "Mois a cloturer");
    await repository.saveMonthlyReview(previous);
    let current = createEmptyMonthlyReview("2026-04");
    current = updateMonthlyReviewNote(current, "bilan", "Mois en cours");
    await repository.saveMonthlyReview(current);

    await renderWithApp(<MonthlyReviewPage />, { repository, route: "/mois" });

    expect(await screen.findByLabelText(/mois à relire/i)).toHaveValue("2026-03");
    expect(await screen.findByDisplayValue("Mois a cloturer")).toBeInTheDocument();
    expect(screen.queryByDisplayValue("Mois en cours")).not.toBeInTheDocument();
  });

  it("opens the month from the query string", async () => {
    vi.spyOn(dateModule, "getTodayDate").mockReturnValue("2026-09-08");

    const repository = new MemoryRepository();
    await repository.initialize();
    let review = createEmptyMonthlyReview("2026-04");
    review = updateMonthlyReviewNote(review, "bilan", "Note mensuelle via lien");
    await repository.saveMonthlyReview(review);

    await renderWithApp(<MonthlyReviewPage />, {
      repository,
      route: "/mois?month=2026-04",
    });

    expect(await screen.findByLabelText(/mois à relire/i)).toHaveValue("2026-04");
    expect(await screen.findByDisplayValue("Note mensuelle via lien")).toBeInTheDocument();
  });

  it("loads the neighbouring month at once from the previous and next buttons", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    let review = createEmptyMonthlyReview("2026-04");
    review = updateMonthlyReviewNote(review, "bilan", "Note d'avril");
    await repository.saveMonthlyReview(review);

    const user = userEvent.setup();
    await renderWithApp(<MonthlyReviewPage />, { repository, route: "/mois?month=2026-03" });
    expect(await screen.findByLabelText(/mois à relire/i)).toHaveValue("2026-03");

    await user.click(screen.getByRole("button", { name: "Mois suivant" }));

    expect(await screen.findByDisplayValue("Note d'avril")).toBeInTheDocument();
    expect(screen.getByLabelText(/mois à relire/i)).toHaveValue("2026-04");
  });

  it("accepts a goal evaluation proposal from the monthly coach", async () => {
    // The April evaluation is only offered for two weeks after April.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 4, 2, 12, 0, 0));
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveAnnualGoal(
      createEmptyAnnualGoal({
        id: "goal-monthly",
        title: "Discipline",
        targetValue: 100,
        manualCurrentValue: 75,
        unit: "%",
      }),
    );

    for (const date of ["2026-04-01", "2026-04-02"]) {
      const entry = createEmptyDailyEntry(date);
      entry.metrics.pomodoris = 4;
      await repository.saveDailyEntry(entry);
    }

    const user = userEvent.setup();
    await renderWithApp(<MonthlyReviewPage />, {
      repository,
      route: "/mois",
      contextOverrides: { settings: { ...defaultAppSettings(), aiEnabled: false } },
    });

    const monthInput = await screen.findByLabelText(/mois à relire/i);
    await user.clear(monthInput);
    await user.type(monthInput, "2026-04");
    await user.click(screen.getByRole("button", { name: /charger le mois/i }));

    // Only three suggestions show at once.
    await user.click(await screen.findByRole("button", { name: /voir plus/i }));
    await waitFor(() => {
      expect(screen.getByText(/discipline : \d+\/100/i)).toBeInTheDocument();
    });

    const proposalText = screen.getByText(/discipline : \d+\/100/i);
    const proposal = proposalText.closest("article");
    expect(proposal).not.toBeNull();
    await user.click(within(proposal!).getByRole("button", { name: /accepter/i }));

    await waitFor(async () => {
      const goal = (await repository.listAnnualGoals()).find((item) => item.id === "goal-monthly");
      expect(goal?.evaluations["2026-04"]?.score).toBe(75);
      expect(Object.keys(goal?.evaluations ?? {})).toEqual(["2026-04"]);
    });
  });

  it("dismisses a goal evaluation proposal when the goal no longer exists", async () => {
    // The April evaluation is only offered for two weeks after April.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 4, 2, 12, 0, 0));
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveAnnualGoal(
      createEmptyAnnualGoal({
        id: "goal-monthly",
        title: "Discipline",
        targetValue: 100,
        manualCurrentValue: 75,
        unit: "%",
      }),
    );

    for (const date of ["2026-04-01", "2026-04-02"]) {
      const entry = createEmptyDailyEntry(date);
      entry.metrics.pomodoris = 4;
      await repository.saveDailyEntry(entry);
    }

    const user = userEvent.setup();
    await renderWithApp(<MonthlyReviewPage />, {
      repository,
      route: "/mois",
      contextOverrides: { settings: { ...defaultAppSettings(), aiEnabled: false } },
    });

    const monthInput = await screen.findByLabelText(/mois à relire/i);
    await user.clear(monthInput);
    await user.type(monthInput, "2026-04");
    await user.click(screen.getByRole("button", { name: /charger le mois/i }));

    await user.click(await screen.findByRole("button", { name: /voir plus/i }));
    await waitFor(() => {
      expect(screen.getByText(/discipline : \d+\/100/i)).toBeInTheDocument();
    });

    await repository.deleteAnnualGoal("goal-monthly");

    const proposalText = screen.getByText(/discipline : \d+\/100/i);
    const proposal = proposalText.closest("article");
    expect(proposal).not.toBeNull();
    await user.click(within(proposal!).getByRole("button", { name: /accepter/i }));

    await waitFor(() => {
      expect(screen.getByText(/objectif introuvable, suggestion ignorée/i)).toBeInTheDocument();
    });

    const messages = await repository.listAiMessages("monthly_synthesis");
    const proposals = await repository.listAiProposals(messages[0].id);
    expect(proposals.find((item) => item.type === "goal_evaluation")?.status).toBe("dismissed");
  });

  it.each([false, true])("preserves monthly notes on accept (repeat: %s)", async (repeat) => {
    const repository = new MemoryRepository();
    await repository.initialize();

    for (const date of ["2026-04-01", "2026-04-02"]) {
      const entry = createEmptyDailyEntry(date);
      entry.metrics.pomodoris = 4;
      await repository.saveDailyEntry(entry);
    }

    const message = {
      id: "ai-message-monthly",
      surface: "monthly_synthesis" as const,
      scopeKey: "2026-04",
      stance: null,
      kind: "monthly",
      inputHash: "hash",
      promptVersion: "monthly_synthesis.v1",
      model: "local",
      status: "ok" as const,
      bodyJson: JSON.stringify({
        headline: "Mois solide",
        weekPattern: "Rythme stable",
        sectionDrafts: { bilan: "Brouillon coach mensuel" },
        goalEvaluationDrafts: [],
      }),
      bodyText: "Local",
      deltaClass: null,
      notified: false,
      tokensPrompt: null,
      tokensCompletion: null,
      latencyMs: null,
      createdAt: new Date().toISOString(),
    };
    const proposal = {
      id: "proposal-section-monthly",
      messageId: message.id,
      type: "review_section_draft" as const,
      payloadJson: JSON.stringify({ sectionKey: "bilan", text: "Brouillon coach mensuel" }),
      status: "pending" as const,
      appliedEntityId: null,
      decidedAt: null,
      createdAt: new Date().toISOString(),
    };
    await repository.saveAiMessage(message);
    await repository.saveAiProposal(proposal);
    mockBuildSynthesisPreferStored();

    const user = userEvent.setup();
    await renderWithApp(<MonthlyReviewPage />, { repository, route: "/mois" });

    const monthInput = await screen.findByLabelText(/mois à relire/i);
    await user.clear(monthInput);
    await user.type(monthInput, "2026-04");
    await user.click(screen.getByRole("button", { name: /charger le mois/i }));

    expect(await screen.findByRole("heading", { name: /coach mensuel/i })).toBeInTheDocument();
    const acceptButtons = await screen.findAllByRole("button", { name: /^accepter$/i });
    const expectedText = repeat ? "Manual edit" : "Brouillon coach mensuel";
    if (repeat) {
      // The displayed pending proposal can be stale by the time its accept runs.
      await repository.acceptAiProposal(proposal.id, {
        kind: "monthlyReview",
        review: updateMonthlyReviewNote(
          createEmptyMonthlyReview("2026-04"),
          "bilan",
          "Brouillon coach mensuel",
        ),
      });
      const notes = screen.getByLabelText(/notes bilan/i);
      fireEvent.change(notes, { target: { value: expectedText } });
      fireEvent.blur(notes);
      await waitFor(async () => {
        expect((await repository.getMonthlyReview("2026-04"))?.notes.bilan).toBe(expectedText);
      });
    }
    await user.click(acceptButtons[0]);

    await waitFor(() => {
      expect(screen.getByLabelText(/notes bilan/i)).toHaveValue(expectedText);
    });

    await waitFor(async () => {
      await expect(repository.getMonthlyReview("2026-04")).resolves.toMatchObject({
        notes: expect.objectContaining({
          bilan: expectedText,
        }),
      });
    });
    if (repeat) {
      const finances = screen.getByLabelText(/notes finances/i);
      fireEvent.change(finances, { target: { value: "Other field" } });
      fireEvent.blur(finances);
      await waitFor(async () => {
        expect((await repository.getMonthlyReview("2026-04"))?.notes).toMatchObject({
          bilan: expectedText,
          finances: "Other field",
        });
      });
    }
  });

  it("persists and accepts a local section draft when AI is off", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();

    for (const date of ["2026-04-01", "2026-04-02"]) {
      await repository.saveDailyEntry(createEmptyDailyEntry(date));
    }

    const user = userEvent.setup();
    await renderWithApp(<MonthlyReviewPage />, {
      repository,
      route: "/mois",
      contextOverrides: { settings: { ...defaultAppSettings(), aiEnabled: false } },
    });

    const monthInput = await screen.findByLabelText(/mois à relire/i);
    await user.clear(monthInput);
    await user.type(monthInput, "2026-04");
    await user.click(screen.getByRole("button", { name: /charger le mois/i }));

    await waitFor(() => {
      expect(screen.getAllByRole("button", { name: /^accepter$/i }).length).toBeGreaterThan(0);
    });

    const acceptButtons = screen.getAllByRole("button", { name: /^accepter$/i });
    await user.click(acceptButtons[0]);

    await waitFor(async () => {
      const messages = await repository.listAiMessages("monthly_synthesis");
      expect(messages.length).toBeGreaterThan(0);
      const proposals = await repository.listAiProposals(messages[0].id);
      expect(
        proposals.some(
          (item) => item.type === "review_section_draft" && item.status === "accepted",
        ),
      ).toBe(true);
      await expect(repository.getMonthlyReview("2026-04")).resolves.toMatchObject({
        notes: expect.objectContaining({
          bilan: expect.any(String),
        }),
      });
    });
  });

  it("clears synthesis from the previous month when the month changes", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();

    for (const date of ["2026-04-01", "2026-05-01"]) {
      await repository.saveDailyEntry(createEmptyDailyEntry(date));
    }

    let releaseApril: () => void = () => undefined;
    const aprilBlocked = new Promise<void>((resolve) => {
      releaseApril = resolve;
    });

    const buildSynthesis = MonthlySynthesisService.prototype.buildSynthesis;
    vi.spyOn(MonthlySynthesisService.prototype, "buildSynthesis").mockImplementation(
      async (repository, request) => {
        if (request.monthKey === "2026-04") {
          await aprilBlocked;
          return {
            message: {
              id: "ai-message-april-delayed",
              surface: "monthly_synthesis",
              scopeKey: "2026-04",
              stance: null,
              kind: "monthly",
              inputHash: "hash-april",
              promptVersion: "monthly_synthesis.v1",
              model: "local",
              status: "skipped",
              bodyJson: JSON.stringify({
                headline: "Headline Avril Unique",
                weekPattern: "Avril",
                sectionDrafts: {},
                goalEvaluationDrafts: [],
              }),
              bodyText: "Avril",
              deltaClass: null,
              notified: false,
              tokensPrompt: null,
              tokensCompletion: null,
              latencyMs: null,
              createdAt: "2026-04-01T08:00:00.000Z",
            },
            synthesis: {
              headline: "Headline Avril Unique",
              weekPattern: "Avril",
              sectionDrafts: {},
              goalEvaluationDrafts: [],
            },
            proposals: [],
            source: "local",
          };
        }

        return buildSynthesis.call(
          new MonthlySynthesisService({ generateStructured: vi.fn() } as unknown as AiProvider),
          repository,
          request,
        );
      },
    );

    const user = userEvent.setup();
    await renderWithApp(<MonthlyReviewPage />, {
      repository,
      route: "/mois",
      contextOverrides: { settings: { ...defaultAppSettings(), aiEnabled: false } },
    });

    const monthInput = await screen.findByLabelText(/mois à relire/i);
    await user.clear(monthInput);
    await user.type(monthInput, "2026-04");
    await user.click(screen.getByRole("button", { name: /charger le mois/i }));

    expect(await screen.findByText("Préparation de la synthèse...")).toBeInTheDocument();

    const mayInput = screen.getByLabelText(/mois à relire/i);
    fireEvent.change(mayInput, { target: { value: "2026-05" } });
    await waitFor(() => {
      expect(mayInput).toHaveValue("2026-05");
    });
    await user.click(screen.getByRole("button", { name: /charger le mois/i }));

    releaseApril();

    await waitFor(() => {
      expect(screen.queryByText("Headline Avril Unique")).not.toBeInTheDocument();
    });
  });

  it("shows a stored ok monthly synthesis on auto-load without calling the model again", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    for (const date of ["2026-04-01", "2026-04-02"]) {
      await repository.saveDailyEntry(createEmptyDailyEntry(date));
    }

    const message = {
      id: "ai-message-monthly-ok",
      surface: "monthly_synthesis" as const,
      scopeKey: "2026-04",
      stance: null,
      kind: "monthly",
      inputHash: "hash-ok",
      promptVersion: "monthly_synthesis.v1",
      model: "test-model",
      status: "ok" as const,
      bodyJson: JSON.stringify({
        headline: "Coach cache mois",
        weekPattern: "Stable",
        sectionDrafts: {},
        goalEvaluationDrafts: [],
      }),
      bodyText: "Coach cache mois",
      deltaClass: null,
      notified: false,
      tokensPrompt: 1,
      tokensCompletion: 2,
      latencyMs: 3,
      createdAt: "2026-04-30T12:00:00.000Z",
    };
    await repository.saveAiMessage(message);

    const buildSpy = vi.spyOn(MonthlySynthesisService.prototype, "buildSynthesis");

    const user = userEvent.setup();
    await renderWithApp(<MonthlyReviewPage />, {
      repository,
      route: "/mois",
      contextOverrides: {
        settings: { ...defaultAppSettings(), aiEnabled: true, aiApiKey: "secret" },
      },
    });

    const monthInput = await screen.findByLabelText(/mois à relire/i);
    await user.clear(monthInput);
    await user.type(monthInput, "2026-04");
    await user.click(screen.getByRole("button", { name: /charger le mois/i }));

    expect(await screen.findByText("Coach cache mois")).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(buildSpy).not.toHaveBeenCalledWith(
      repository,
      expect.objectContaining({ monthKey: "2026-04" }),
    );
  });

  it("does not reload monthly synthesis when ritual notes are saved", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    for (const date of ["2026-04-01", "2026-04-02"]) {
      await repository.saveDailyEntry(createEmptyDailyEntry(date));
    }

    const stored = {
      message: {
        id: "ai-message-monthly-ok",
        surface: "monthly_synthesis" as const,
        scopeKey: "2026-04",
        stance: null,
        kind: "monthly",
        inputHash: "hash-ok",
        promptVersion: "monthly_synthesis.v1",
        model: "test-model",
        status: "ok" as const,
        bodyJson: JSON.stringify({
          headline: "Coach cache mois",
          weekPattern: "Stable",
          sectionDrafts: {},
          goalEvaluationDrafts: [],
        }),
        bodyText: "Coach cache mois",
        deltaClass: null,
        notified: false,
        tokensPrompt: 1,
        tokensCompletion: 2,
        latencyMs: 3,
        createdAt: "2026-04-30T12:00:00.000Z",
      },
      synthesis: {
        headline: "Coach cache mois",
        weekPattern: "Stable",
        sectionDrafts: {},
        goalEvaluationDrafts: [],
      },
      proposals: [],
      source: "cache" as const,
    };
    await repository.saveAiMessage(stored.message);
    const buildSpy = vi
      .spyOn(MonthlySynthesisService.prototype, "buildSynthesis")
      .mockResolvedValue(stored);

    const user = userEvent.setup();
    await renderWithApp(<MonthlyReviewPage />, {
      repository,
      route: "/mois",
      contextOverrides: {
        settings: { ...defaultAppSettings(), aiEnabled: true, aiApiKey: "secret" },
      },
    });

    const monthInput = await screen.findByLabelText(/mois à relire/i);
    await user.clear(monthInput);
    await user.type(monthInput, "2026-04");
    await user.click(screen.getByRole("button", { name: /charger le mois/i }));

    expect(await screen.findByText("Coach cache mois")).toBeInTheDocument();
    await waitFor(() => {
      expect(buildSpy).toHaveBeenCalled();
    });
    expect(await screen.findByRole("button", { name: /régénérer/i })).toBeEnabled();
    buildSpy.mockClear();

    const notesField = screen.getByLabelText(/notes bilan/i);
    await user.type(notesField, "Mois intense.");
    await waitFor(async () => {
      await expect(repository.getMonthlyReview("2026-04")).resolves.toMatchObject({
        notes: expect.objectContaining({
          bilan: "Mois intense.",
        }),
      });
    });
    expect(buildSpy).not.toHaveBeenCalled();
  });

  it("renders a distinct metrics summary for each of the four goal measurement types", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 3, 15, 12, 0, 0));

    const repository = new MemoryRepository();
    await repository.initialize();

    await repository.saveAnnualGoal(
      createEmptyAnnualGoal({
        id: "goal-binary",
        title: "Lancer le produit",
        measurementType: "binary",
        status: "active",
        milestones: [
          { id: "m1", title: "MVP livré", completedAt: "2026-01-01", sortOrder: 0 },
          { id: "m2", title: "Lancement public", completedAt: null, sortOrder: 1 },
        ],
      }),
    );
    await repository.saveAnnualGoal(
      createEmptyAnnualGoal({
        id: "goal-numeric",
        title: "Poids",
        measurementType: "numeric",
        targetValue: 70,
        unit: "kg",
        manualCurrentValue: 75,
      }),
    );
    await repository.saveAnnualGoal(
      createEmptyAnnualGoal({
        id: "goal-cumulative",
        title: "Lire des livres",
        measurementType: "cumulative",
        targetValue: 24,
        unit: "livres",
        progressLog: { "2026-04": 3 },
      }),
    );
    await repository.saveAnnualGoal(
      createEmptyAnnualGoal({
        id: "goal-recurring",
        title: "Sport",
        measurementType: "recurring",
        cadencePeriod: "month",
        cadenceTarget: 3,
        progressLog: { "2026-03": 3 },
      }),
    );

    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await renderWithApp(<MonthlyReviewPage />, {
      repository,
      route: "/mois",
      contextOverrides: { settings: { ...defaultAppSettings(), aiEnabled: false } },
    });

    const monthInput = await screen.findByLabelText(/mois à relire/i);
    await user.clear(monthInput);
    await user.type(monthInput, "2026-04");
    await user.click(screen.getByRole("button", { name: /charger le mois/i }));

    const binaryArticle = (await screen.findByText("Lancer le produit")).closest("article");
    expect(binaryArticle).not.toBeNull();
    expect(
      within(binaryArticle as HTMLElement).getByText(/statut :\s*non atteint/i),
    ).toBeInTheDocument();
    expect(within(binaryArticle as HTMLElement).getByText(/jalons :\s*1\/2/i)).toBeInTheDocument();

    const numericArticle = (await screen.findByText("Poids")).closest("article");
    expect(numericArticle).not.toBeNull();
    expect(
      within(numericArticle as HTMLElement).getByText(/actuel :\s*75 kg/i),
    ).toBeInTheDocument();
    expect(within(numericArticle as HTMLElement).getByText(/cible :\s*70 kg/i)).toBeInTheDocument();

    const cumulativeArticle = (await screen.findByText("Lire des livres")).closest("article");
    expect(cumulativeArticle).not.toBeNull();
    expect(
      within(cumulativeArticle as HTMLElement).getByText(/progression :\s*3\/24 livres/i),
    ).toBeInTheDocument();

    const recurringArticle = (await screen.findByText("Sport")).closest("article");
    expect(recurringArticle).not.toBeNull();
    expect(
      within(recurringArticle as HTMLElement).getByText(/cette période :\s*0\/3/i),
    ).toBeInTheDocument();
    expect(
      within(recurringArticle as HTMLElement).getByText(/adhérence ytd :\s*33%/i),
    ).toBeInTheDocument();
    expect(within(recurringArticle as HTMLElement).getByText(/série :\s*1/i)).toBeInTheDocument();
  });
});
