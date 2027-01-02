import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { Route, Routes } from "react-router-dom";
import { AppContext, useAppContext } from "../app/app-context";
import { createEmptyAnnualGoal } from "../domain/annual-goals";
import { defaultAppSettings } from "../domain/daily-entry";
import { emptyHealthDailyRecord } from "../domain/health";
import { GOAL_PACING_PROMPT_VERSION, GoalPacingService } from "../lib/ai/goal-pacing-service";
import { getTodayDate } from "../lib/date";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { renderWithApp } from "../test/test-utils";
import { ToastProvider, UNDO_WINDOW_MS } from "../app/toast";
import { AnnualGoalsPage } from "./AnnualGoalsPage";

/** The goal pacing panel also renders the goal title, so scope lookups to the `.goal-card`. */
const findGoalCard = async (title: string): Promise<HTMLElement> => {
  const matches = await screen.findAllByText(title);
  const card = matches
    .map((element) => element.closest("article.goal-card"))
    .find((element): element is HTMLElement => element !== null);
  if (!card) {
    throw new Error(`No .goal-card found for "${title}"`);
  }
  return card;
};

const page = (
  <Routes>
    <Route path="/objectifs-annuels/:goalId?" element={<AnnualGoalsPage />} />
  </Routes>
);

describe("AnnualGoalsPage", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("creates an annual goal and saves a monthly evaluation", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const user = userEvent.setup();

    await renderWithApp(page, { repository, route: "/objectifs-annuels" });

    await user.type(await screen.findByLabelText(/^titre$/i), "Discipline annuelle");
    await user.clear(screen.getByLabelText(/cible/i));
    await user.type(screen.getByLabelText(/cible/i), "80");
    await user.type(screen.getByLabelText(/unité/i), "%");
    await user.selectOptions(screen.getByLabelText(/^source$/i), "weekly_discipline");
    await user.click(screen.getByRole("button", { name: /ajouter l'objectif/i }));

    expect((await screen.findAllByText("Discipline annuelle")).length).toBeGreaterThanOrEqual(1);

    // Creating opens the goal's page, a moment after the title shows up in the list.
    const scoreInput = await screen.findByLabelText(/score \d{4}-\d{2}/i);
    const evaluationMonthInput = screen.getByLabelText(/mois d'évaluation/i) as HTMLInputElement;
    const evaluationMonthKey = evaluationMonthInput.value;
    await user.clear(scoreInput);
    await user.type(scoreInput, "72");
    await user.tab();

    await waitFor(async () => {
      const goals = await repository.listAnnualGoals();
      expect(goals[0].evaluations[evaluationMonthKey]).toMatchObject({
        score: 72,
      });
    });
  });

  it("does not remount the page while autosaving a monthly evaluation", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveAnnualGoal(
      createEmptyAnnualGoal({
        id: "goal-autosave",
        title: "Discipline autosave",
        targetValue: 100,
        manualCurrentValue: 80,
        unit: "%",
      }),
    );
    const user = userEvent.setup();

    await renderWithApp(page, {
      repository,
      route: "/objectifs-annuels/goal-autosave",
      contextOverrides: { settings: { ...defaultAppSettings(), aiEnabled: false } },
    });

    const notesField = await screen.findByLabelText(/notes/i);
    await user.click(notesField);
    await user.type(notesField, "Semaine correcte");

    await waitFor(async () => {
      const goals = await repository.listAnnualGoals();
      const evaluationMonthKey = Object.keys(goals[0].evaluations)[0];
      expect(goals[0].evaluations[evaluationMonthKey]?.notes).toBe("Semaine correcte");
    });

    expect(screen.queryByText(/^chargement/i)).not.toBeInTheDocument();
    expect(notesField).toHaveValue("Semaine correcte");
  });

  it("does not reload goal pacing when evaluation notes are saved", async () => {
    const buildPacingSpy = vi.spyOn(GoalPacingService.prototype, "buildPacing");
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveAnnualGoal(
      createEmptyAnnualGoal({
        id: "goal-autosave",
        title: "Discipline autosave",
        targetValue: 100,
        manualCurrentValue: 80,
        unit: "%",
      }),
    );
    const user = userEvent.setup();

    await renderWithApp(page, {
      repository,
      route: "/objectifs-annuels/goal-autosave",
      contextOverrides: { settings: { ...defaultAppSettings(), aiEnabled: false } },
    });

    const notesField = await screen.findByLabelText(/notes/i);
    await waitFor(() => {
      expect(buildPacingSpy).toHaveBeenCalled();
    });
    const callsAfterLoad = buildPacingSpy.mock.calls.length;

    await user.click(notesField);
    await user.type(notesField, "Semaine correcte");
    await user.tab();

    await waitFor(async () => {
      const goals = await repository.listAnnualGoals();
      const evaluationMonthKey = Object.keys(goals[0].evaluations)[0];
      expect(goals[0].evaluations[evaluationMonthKey]?.notes).toBe("Semaine correcte");
    });
    expect(buildPacingSpy.mock.calls.length).toBe(callsAfterLoad);
    buildPacingSpy.mockRestore();
  });

  it("does not run pacing while the year field is an incomplete value", async () => {
    const buildPacingSpy = vi.spyOn(GoalPacingService.prototype, "buildPacing");
    const repository = new MemoryRepository();
    await repository.initialize();

    await renderWithApp(page, {
      repository,
      route: "/objectifs-annuels",
      contextOverrides: {
        settings: {
          ...defaultAppSettings(),
          aiEnabled: false,
        },
      },
    });

    await screen.findByLabelText(/^année$/i);
    await waitFor(() => {
      expect(buildPacingSpy).toHaveBeenCalledTimes(1);
    });
    const initialCalls = buildPacingSpy.mock.calls.length;

    const yearInput = screen.getByLabelText(/^année$/i);
    fireEvent.change(yearInput, { target: { value: "202" } });

    await waitFor(() => {
      expect(buildPacingSpy.mock.calls.length).toBe(initialCalls);
    });

    buildPacingSpy.mockRestore();
  });

  it("clears pacing from the previous year when the year changes", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveAnnualGoal(
      createEmptyAnnualGoal({
        id: "goal-2026",
        title: "Objectif 2026",
        targetValue: 100,
        manualCurrentValue: 80,
        unit: "%",
      }),
    );

    await renderWithApp(page, {
      repository,
      route: "/objectifs-annuels",
      contextOverrides: { settings: { ...defaultAppSettings(), aiEnabled: false } },
    });

    await waitFor(() => {
      expect(screen.getAllByText(/dans les clous|hors rythme/i).length).toBeGreaterThan(0);
    });

    const yearInput = screen.getByLabelText(/^année$/i);
    fireEvent.change(yearInput, { target: { value: "2025" } });

    await waitFor(() => {
      expect(screen.queryByText(/dans les clous|hors rythme/i)).not.toBeInTheDocument();
    });
  });

  it("shows stored ok pacing on auto-load without calling the model again", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveAnnualGoal(
      createEmptyAnnualGoal({
        id: "goal-1",
        title: "Discipline",
        targetValue: 100,
        manualCurrentValue: 80,
        unit: "%",
      }),
    );

    const year = new Date().getFullYear();
    const message = {
      id: "ai-message-pacing-ok",
      surface: "goal_pacing" as const,
      scopeKey: String(year),
      stance: null,
      kind: "annual",
      inputHash: "hash-ok",
      promptVersion: GOAL_PACING_PROMPT_VERSION,
      model: "test-model",
      status: "ok" as const,
      bodyJson: JSON.stringify({
        goals: [
          {
            goalId: "goal-1",
            onPace: true,
            gap: "Ecart cache",
            requiredWeeklyBehaviour: "Focus",
            riskLevel: "low",
            recommendation: "Continuer",
          },
        ],
      }),
      bodyText: "Ecart cache",
      deltaClass: null,
      notified: false,
      tokensPrompt: 1,
      tokensCompletion: 2,
      latencyMs: 3,
      createdAt: "2026-08-29T12:00:00.000Z",
    };
    await repository.saveAiMessage(message);

    const buildSpy = vi.spyOn(GoalPacingService.prototype, "buildPacing");

    await renderWithApp(page, {
      repository,
      route: "/objectifs-annuels",
      contextOverrides: {
        settings: { ...defaultAppSettings(), aiEnabled: true, aiApiKey: "secret" },
      },
    });

    expect(await screen.findByText("Ecart cache")).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(buildSpy).not.toHaveBeenCalled();
    buildSpy.mockRestore();
  });

  it("logs a cumulative increment and shows a running monthly total", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveAnnualGoal(
      createEmptyAnnualGoal({
        id: "goal-books",
        title: "Lire des livres",
        measurementType: "cumulative",
        targetValue: 24,
        unit: "livres",
      }),
    );

    await renderWithApp(page, {
      repository,
      route: "/objectifs-annuels/goal-books",
      contextOverrides: { settings: { ...defaultAppSettings(), aiEnabled: false } },
    });

    // Pin the pilot year so the 12-month log editor is deterministic regardless of the real date.
    const yearInput = await screen.findByLabelText(/^année$/i);
    fireEvent.change(yearInput, { target: { value: "2026" } });

    const card = await findGoalCard("Lire des livres");

    const januaryInput = within(card).getByLabelText("Incrément 2026-01");
    fireEvent.change(januaryInput, { target: { value: "2" } });
    fireEvent.blur(januaryInput);

    await waitFor(async () => {
      const goals = await repository.listAnnualGoals();
      expect(goals[0].progressLog["2026-01"]).toBe(2);
    });

    const updatedCard = await findGoalCard("Lire des livres");
    const februaryInput = within(updatedCard).getByLabelText("Incrément 2026-02");
    fireEvent.change(februaryInput, { target: { value: "3" } });
    fireEvent.blur(februaryInput);

    await waitFor(async () => {
      const goals = await repository.listAnnualGoals();
      expect(goals[0].progressLog["2026-02"]).toBe(3);
    });

    const finalCard = await findGoalCard("Lire des livres");
    const finalFebruaryInput = within(finalCard).getByLabelText("Incrément 2026-02");
    const februaryPill = finalFebruaryInput.closest("article.goal-progress-pill") as HTMLElement;
    // The running total for February should reflect January + February (2 + 3 = 5).
    expect(within(februaryPill).getByText("5")).toBeInTheDocument();
  });

  it("adds and completes a milestone, and hides an achieved goal from the default list", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveAnnualGoal(
      createEmptyAnnualGoal({
        id: "goal-binary",
        title: "Lancer le produit",
        measurementType: "binary",
      }),
    );

    await renderWithApp(page, {
      repository,
      route: "/objectifs-annuels/goal-binary",
      contextOverrides: { settings: { ...defaultAppSettings(), aiEnabled: false } },
    });

    const user = userEvent.setup();
    const card = await findGoalCard("Lancer le produit");

    await user.type(within(card).getByPlaceholderText("Nouveau jalon"), "MVP livré");
    await user.click(within(card).getByRole("button", { name: /^ajouter$/i }));

    await waitFor(async () => {
      const goals = await repository.listAnnualGoals();
      expect(goals[0].milestones).toHaveLength(1);
      expect(goals[0].milestones[0]).toMatchObject({ title: "MVP livré", completedAt: null });
    });

    const cardWithMilestone = await findGoalCard("Lancer le produit");
    await user.click(within(cardWithMilestone).getByRole("checkbox", { name: "MVP livré" }));

    await waitFor(async () => {
      const goals = await repository.listAnnualGoals();
      expect(goals[0].milestones[0].completedAt).not.toBeNull();
    });

    const cardBeforeStatusChange = await findGoalCard("Lancer le produit");
    const statusSelect = within(cardBeforeStatusChange).getByLabelText(/^statut$/i);
    fireEvent.change(statusSelect, { target: { value: "achieved" } });
    await user.click(
      within(cardBeforeStatusChange).getByRole("button", { name: /^enregistrer$/i }),
    );

    await waitFor(async () => {
      const goals = await repository.listAnnualGoals();
      expect(goals[0].status).toBe("achieved");
    });

    await user.click(screen.getByRole("link", { name: "← Tous les objectifs" }));

    // Only the active-goals list should hide it — the pacing panel keeps its own snapshot.
    await waitFor(() => {
      const goalList = document.querySelector(".goal-rows") as HTMLElement | null;
      expect(screen.getByText("Afficher tous les statuts")).toBeInTheDocument();
      expect(
        goalList ? within(goalList).queryByText("Lancer le produit") : null,
      ).not.toBeInTheDocument();
    });
  });

  it("keeps an unsaved field edit when adding a milestone on the same card", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveAnnualGoal(
      createEmptyAnnualGoal({
        id: "goal-binary-draft",
        title: "Titre original",
        measurementType: "binary",
      }),
    );

    const user = userEvent.setup();
    await renderWithApp(page, {
      repository,
      route: "/objectifs-annuels/goal-binary-draft",
      contextOverrides: { settings: { ...defaultAppSettings(), aiEnabled: false } },
    });

    const card = await findGoalCard("Titre original");

    // Edit the title but do not click "Enregistrer" — this pending edit must not be lost.
    const titleInput = within(card).getByLabelText(/^titre$/i);
    await user.clear(titleInput);
    await user.type(titleInput, "Titre modifie sans sauvegarde");

    await user.type(within(card).getByPlaceholderText("Nouveau jalon"), "Premier jalon");
    await user.click(within(card).getByRole("button", { name: /^ajouter$/i }));

    await waitFor(async () => {
      const goals = await repository.listAnnualGoals();
      const goal = goals.find((item) => item.id === "goal-binary-draft");
      expect(goal?.milestones).toHaveLength(1);
      expect(goal?.milestones[0]).toMatchObject({ title: "Premier jalon" });
      expect(goal?.title).toBe("Titre modifie sans sauvegarde");
    });
  });

  it("lists one line per goal and opens a goal on its own page", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveAnnualGoal(
      createEmptyAnnualGoal({ id: "goal-a", title: "Objectif A", measurementType: "binary" }),
    );
    await repository.saveAnnualGoal(
      createEmptyAnnualGoal({ id: "goal-b", title: "Objectif B", measurementType: "binary" }),
    );

    const user = userEvent.setup();
    await renderWithApp(page, {
      repository,
      route: "/objectifs-annuels",
      contextOverrides: { settings: { ...defaultAppSettings(), aiEnabled: false } },
    });

    await screen.findByRole("link", { name: "Objectif A" });
    expect(screen.queryByLabelText(/^titre$/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole("link", { name: "Objectif B" }));
    const card = await findGoalCard("Objectif B");
    expect(within(card).getByLabelText(/^titre$/i)).toHaveValue("Objectif B");
    expect(screen.queryByText("Objectif A")).not.toBeInTheDocument();
  });

  describe("deleting a goal", () => {
    beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
    afterEach(() => vi.useRealTimers());

    const setup = async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      await repository.saveAnnualGoal(
        createEmptyAnnualGoal({ id: "goal-del", title: "À supprimer", measurementType: "binary" }),
      );
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await renderWithApp(<ToastProvider>{page}</ToastProvider>, {
        repository,
        route: "/objectifs-annuels/goal-del",
        contextOverrides: { settings: { ...defaultAppSettings(), aiEnabled: false } },
      });
      const card = await findGoalCard("À supprimer");
      await user.click(within(card).getByRole("button", { name: /^supprimer$/i }));
      return { repository, user };
    };

    it("hides the goal, offers undo and deletes only after the window", async () => {
      const { repository } = await setup();

      expect(screen.queryByRole("article", { name: /à supprimer/i })).not.toBeInTheDocument();
      expect(screen.getByRole("status")).toHaveTextContent("Objectif supprimé : À supprimer");
      expect(await repository.listAnnualGoals()).toHaveLength(1);

      await act(async () => {
        vi.advanceTimersByTime(UNDO_WINDOW_MS + 10);
      });
      await waitFor(async () => expect(await repository.listAnnualGoals()).toHaveLength(0));
    });

    it("keeps the goal, history included, when undone", async () => {
      const { repository, user } = await setup();

      await user.click(screen.getByRole("button", { name: "Annuler" }));
      await act(async () => {
        vi.advanceTimersByTime(UNDO_WINDOW_MS + 10);
      });

      expect(await screen.findByRole("link", { name: "À supprimer" })).toBeInTheDocument();
      expect(await repository.listAnnualGoals()).toHaveLength(1);
    });
  });

  it("opens the new goal form on request once goals exist", async () => {
    const user = userEvent.setup();
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveAnnualGoal(
      createEmptyAnnualGoal({ id: "goal-x", title: "Déjà là", measurementType: "binary" }),
    );

    await renderWithApp(page, { repository, route: "/objectifs-annuels" });

    await user.click(await screen.findByRole("button", { name: "Nouvel objectif" }));
    expect(screen.getByRole("button", { name: /ajouter l'objectif/i })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Annuler" }));
    expect(screen.queryByRole("button", { name: /ajouter l'objectif/i })).not.toBeInTheDocument();
  });

  it("creates a recurring goal, logs adherence with the +1 action, and shows the readout", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveAnnualGoal(
      createEmptyAnnualGoal({
        id: "goal-recurring",
        title: "Sport hebdomadaire",
        measurementType: "recurring",
        cadencePeriod: "week",
        cadenceTarget: 3,
      }),
    );

    await renderWithApp(page, {
      repository,
      route: "/objectifs-annuels/goal-recurring",
      contextOverrides: { settings: { ...defaultAppSettings(), aiEnabled: false } },
    });

    const card = await findGoalCard("Sport hebdomadaire");

    const addOneButton = within(card).getByRole("button", { name: /^\+1$/i });
    fireEvent.click(addOneButton);

    await waitFor(async () => {
      const goals = await repository.listAnnualGoals();
      const goal = goals.find((item) => item.id === "goal-recurring");
      const loggedValues = Object.values(goal?.progressLog ?? {});
      expect(loggedValues).toContain(1);
    });

    const updatedCard = await findGoalCard("Sport hebdomadaire");
    expect(within(updatedCard).getByText(/cette période/i)).toBeInTheDocument();
    expect(within(updatedCard).getByText(/1\/3/)).toBeInTheDocument();
  });

  it("clears numeric-only fields when switching a numeric goal's measurement type to binary", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveAnnualGoal(
      createEmptyAnnualGoal({
        id: "goal-switch-type",
        title: "Perdre du poids",
        measurementType: "numeric",
        sourceId: null,
        startingValue: 90,
        direction: "decrease",
        manualCurrentValue: 85,
        targetValue: 75,
        unit: "kg",
      }),
    );

    await renderWithApp(page, {
      repository,
      route: "/objectifs-annuels/goal-switch-type",
      contextOverrides: { settings: { ...defaultAppSettings(), aiEnabled: false } },
    });

    const card = await findGoalCard("Perdre du poids");
    const measurementSelect = within(card).getByLabelText(/type de mesure/i);
    fireEvent.change(measurementSelect, { target: { value: "binary" } });

    fireEvent.click(within(card).getByRole("button", { name: /^enregistrer$/i }));

    await waitFor(async () => {
      const goals = await repository.listAnnualGoals();
      const goal = goals.find((item) => item.id === "goal-switch-type");
      expect(goal?.measurementType).toBe("binary");
      expect(goal?.targetValue).toBeNull();
      expect(goal?.unit).toBe("");
      expect(goal?.startingValue).toBeNull();
      expect(goal?.direction).toBeNull();
      expect(goal?.manualCurrentValue).toBeNull();
    });
  });
});

describe("AnnualGoalsPage and health data", () => {
  /** The page under a health revision the test moves, as a sync does once the page is open. */
  const renderWeightGoal = async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveAnnualGoal(
      createEmptyAnnualGoal({
        id: "goal-weight",
        title: "Poids",
        sourceId: "health_weight_trend",
        startingValue: 90,
        targetValue: 70,
      }),
    );
    let bump = () => {};
    const Synced = () => {
      const context = useAppContext();
      const [healthRevision, setHealthRevision] = useState(0);
      bump = () => setHealthRevision((current) => current + 1);
      return (
        <AppContext.Provider value={{ ...context, healthRevision }}>{page}</AppContext.Provider>
      );
    };
    const weigh = (weightKg: number, fetchedAt: string) =>
      repository.upsertHealthDailyRecords([
        { ...emptyHealthDailyRecord("renpho", getTodayDate(), fetchedAt), weightKg },
      ]);
    const open = () =>
      renderWithApp(<Synced />, {
        repository,
        route: "/objectifs-annuels/goal-weight",
        contextOverrides: { settings: { ...defaultAppSettings(), aiEnabled: false } },
      });
    const sync = async () => {
      await act(async () => bump());
    };
    const current = async () => {
      const card = await findGoalCard("Poids");
      return within(card).getByText("État actuel").closest("article")?.querySelector("strong")
        ?.textContent;
    };
    return { repository, weigh, open, sync, current };
  };

  it("reads the weight again after a sync that ends once the page is open", async () => {
    const { weigh, open, sync, current } = await renderWeightGoal();
    await open();
    expect(await current()).toBe("—");

    await weigh(80, "2026-01-01T00:00:00.000Z");
    await sync();
    await waitFor(async () => expect(await current()).toMatch(/^80/));
    expect(screen.getAllByText("50%").length).toBeGreaterThan(0);
  });

  it("ignores a slower load that started before the sync", async () => {
    const { repository, weigh, open, sync, current } = await renderWeightGoal();
    await weigh(85, "2026-01-01T00:00:00.000Z");
    const compute = repository.computeAnnualGoalSnapshots.bind(repository);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(repository, "computeAnnualGoalSnapshots").mockImplementationOnce(async (year) => {
      const stale = await compute(year);
      await held;
      return stale;
    });
    await open();

    await weigh(80, "2026-01-02T00:00:00.000Z");
    await sync();
    await waitFor(async () => expect(await current()).toMatch(/^80/));

    await act(async () => release());
    expect(await current()).toMatch(/^80/);
  });

  it("keeps a new goal's page open when a sync overtakes the load that follows its creation", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    let bump = () => {};
    const Synced = () => {
      const context = useAppContext();
      const [healthRevision, setHealthRevision] = useState(0);
      bump = () => setHealthRevision((current) => current + 1);
      return (
        <AppContext.Provider value={{ ...context, healthRevision }}>{page}</AppContext.Provider>
      );
    };
    const user = userEvent.setup();
    await renderWithApp(<Synced />, {
      repository,
      route: "/objectifs-annuels",
      contextOverrides: { settings: { ...defaultAppSettings(), aiEnabled: false } },
    });
    await user.type(await screen.findByLabelText(/^titre$/i), "Poids");

    const list = repository.listAnnualGoals.bind(repository);
    let releaseSave = () => {};
    let releaseSync = () => {};
    vi.spyOn(repository, "listAnnualGoals")
      .mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => {
          releaseSave = resolve;
        });
        return list();
      })
      .mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => {
          releaseSync = resolve;
        });
        return list();
      });
    await user.click(screen.getByRole("button", { name: /ajouter l'objectif/i }));
    await act(async () => bump());
    await act(async () => releaseSave());
    await act(async () => releaseSync());

    expect(await findGoalCard("Poids")).toBeInTheDocument();
  });
});
