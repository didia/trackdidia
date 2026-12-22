import { act, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { AppContext, type AppContextValue, useAppContext } from "../app/app-context";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearFailedMidWeekDraft, getFailedMidWeekDraft } from "../app/mid-week-decision-saves";
import { createEmptyDailyEntry, defaultAppSettings } from "../domain/daily-entry";
import type { MidWeekLaggingSnapshot } from "../domain/mid-week-review";
import type { AppSettings } from "../domain/types";
import { MidWeekSteeringService } from "../lib/ai/mid-week-steering-service";
import { GatewayAiProvider } from "../lib/ai/structured-provider";
import { RescueTimeGoalsService } from "../lib/rescuetime/rescuetime-goals-service";
import { WeeklyObjectivesService } from "../lib/rescuetime/weekly-objectives-service";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { renderWithApp } from "../test/test-utils";
import { MID_WEEK_SNAPSHOT_WAIT_MS, MidWeekReviewPage } from "./MidWeekReviewPage";

const WEEK = "2026-08-02";
const WEDNESDAY = "2026-08-05";
const FRIDAY = "2026-08-07";
const SUNDAY = "2026-08-09";
const NEXT_WEEK = "2026-08-09";

const seedPomodoros = async (repository: MemoryRepository, values: number[]) => {
  for (const [index, value] of values.entries()) {
    const entry = createEmptyDailyEntry(`2026-08-0${2 + index}`);
    entry.metrics.pomodoris = value;
    await repository.saveDailyEntry(entry);
  }
};

const keyedSettings = (): AppSettings => ({ ...defaultAppSettings(), rescuetimeApiKey: "rt-key" });

const renderPage = async (
  repository: MemoryRepository,
  calendarDay: string,
  settings: AppSettings = defaultAppSettings(),
) => {
  await repository.saveSettings(settings);
  return renderWithApp(<MidWeekReviewPage />, {
    repository,
    route: "/mi-semaine",
    contextOverrides: { calendarDay, settings },
  });
};

const region = (name: string) => screen.getByRole("region", { name });
const editor = () => screen.getByRole("textbox", { name: "Décisions de mi-semaine" });

const snapshotSignal = (asOfDate: string): MidWeekLaggingSnapshot => ({
  version: 1,
  asOfDate,
  completedDays: 3,
  signals: [
    {
      key: "metric:pomodoris",
      category: "metric",
      label: "Pomodoris",
      direction: "more",
      status: "lagging",
      actual: 8,
      expected: 24,
      weekTarget: 56,
      unit: "sessions",
      daysApplicable: 3,
      daysWithData: 3,
      hasFullCoverage: true,
    },
  ],
});

const seedRow = (
  repository: MemoryRepository,
  overrides: Partial<Parameters<MemoryRepository["saveMidWeekDecisions"]>[0]> = {},
) =>
  repository.saveMidWeekDecisions({
    weekStartDate: WEEK,
    decisions: "Avant",
    decidedOnDate: WEDNESDAY,
    updatedAt: "2026-08-05T10:00:00.000Z",
    laggingSnapshot: snapshotSignal(WEDNESDAY),
    ...overrides,
  });

describe("MidWeekReviewPage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    clearFailedMidWeekDraft(WEEK);
    clearFailedMidWeekDraft(NEXT_WEEK);
  });

  describe("pace sections", () => {
    it("lists a lagging signal with its recovery line, not under Dans le vert", async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      await seedPomodoros(repository, [8, 0, 0]);
      await renderPage(repository, WEDNESDAY);

      const lagging = await waitFor(() => {
        const section = region("À rattraper");
        expect(within(section).getByText("Pomodoris")).toBeInTheDocument();
        return section;
      });
      expect(
        within(lagging).getByText(/Reste 48 sessions sur 4 jours ≈ 12 sessions\/jour/),
      ).toBeInTheDocument();
      expect(within(region("Dans le vert")).queryByText("Pomodoris")).not.toBeInTheDocument();
    });

    it("caps the lagging list at 5 and expands it", async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      for (const date of ["2026-08-02", "2026-08-03", "2026-08-04"]) {
        const entry = createEmptyDailyEntry(date);
        for (const key of Object.keys(entry.principleChecks)) {
          entry.principleChecks[key as keyof typeof entry.principleChecks] = false;
        }
        await repository.saveDailyEntry(entry);
      }
      const user = userEvent.setup();
      await renderPage(repository, WEDNESDAY);

      const section = await waitFor(() => {
        const found = region("À rattraper");
        expect(within(found).getAllByRole("listitem")).toHaveLength(5);
        return found;
      });
      await user.click(within(section).getByRole("button", { name: /tout afficher/i }));
      expect(within(section).getAllByRole("listitem").length).toBeGreaterThan(5);
    });

    it("counts real pomodoro sessions and GTD events instead of listing them as unknown", async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(2026, 7, 3, 9, 0, 0)); // Monday
      const task = await repository.createTask({ title: "Rédiger", bucket: "next_action" });
      await repository.completeTask(task.id);
      const started = await repository.startPomodoro({ taskId: null, title: "Focus" });
      const session = started.activeSession;
      if (!session) {
        throw new Error("Session Pomodoro manquante");
      }
      await repository.stopPomodoroSession(
        session.id,
        "completed",
        new Date(new Date(session.startedAt).getTime() + 25 * 60 * 1000).toISOString(),
      );
      vi.useRealTimers();
      for (const date of ["2026-08-02", "2026-08-03", "2026-08-04"]) {
        await repository.saveDailyEntry(createEmptyDailyEntry(date));
      }
      await renderPage(repository, WEDNESDAY);

      await waitFor(() => expect(region("Dans le vert")).toBeInTheDocument());
      const unknown = region("Signaux sans données");
      const shown = `${region("À rattraper").textContent}${region("Dans le vert").textContent}`;
      expect(shown).toContain("Pomodoris");
      expect(shown).toContain("Tâches réalisées");
      expect(within(unknown).queryByText("Pomodoris")).not.toBeInTheDocument();
      expect(within(unknown).queryByText("Tâches réalisées")).not.toBeInTheDocument();
    });

    it("shows the Sunday state without current-week verdicts", async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      await renderPage(repository, SUNDAY);

      expect(await screen.findByTestId("midweek-sunday")).toBeInTheDocument();
      expect(screen.queryByRole("region", { name: "Où j'en suis" })).not.toBeInTheDocument();
      expect(screen.queryByRole("region", { name: "Dans le vert" })).not.toBeInTheDocument();
      expect(screen.getAllByText(/semaine précédente/).length).toBeGreaterThan(0);
    });

    it("renders entry-derived signals with the missing-key banner and settings link", async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      await seedPomodoros(repository, [8, 0, 0]);
      await renderPage(repository, WEDNESDAY);

      const unknown = await waitFor(() => region("Signaux sans données"));
      expect(within(unknown).getByText(/Clé RescueTime manquante/)).toBeInTheDocument();
      expect(within(unknown).getByRole("link", { name: "Paramètres" })).toHaveAttribute(
        "href",
        "/parametres?section=connexions",
      );
      expect(await within(region("À rattraper")).findByText("Pomodoris")).toBeInTheDocument();
    });

    it("folds the signals without data into one line instead of a card each", async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      await renderPage(repository, WEDNESDAY);

      const unknown = await waitFor(() => region("Signaux sans données"));
      const summary = await within(unknown).findByText(/sans assez de données$/);
      expect(summary.closest("details")).not.toHaveAttribute("open");
      expect(unknown.querySelectorAll(".midweek-signal")).toHaveLength(0);
    });

    it("shows RescueTime failures without hiding other signals", async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      await seedPomodoros(repository, [8, 0, 0]);
      vi.spyOn(RescueTimeGoalsService.prototype, "computeGoalsSnapshot").mockResolvedValue({
        weekStartDate: WEEK,
        weekEndDate: "2026-08-08",
        items: [],
        totalAchievement: 0,
        score: null,
        rescuetimeConfigured: true,
        fetchError: "RescueTime hors ligne",
      });
      await renderPage(repository, WEDNESDAY, keyedSettings());

      expect(await screen.findByText("RescueTime hors ligne")).toBeInTheDocument();
      expect(await within(region("À rattraper")).findByText("Pomodoris")).toBeInTheDocument();
    });

    it("uses a neutral notice for cached RescueTime data", async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      vi.spyOn(RescueTimeGoalsService.prototype, "computeGoalsSnapshot").mockResolvedValue({
        weekStartDate: WEEK,
        weekEndDate: "2026-08-08",
        items: [],
        totalAchievement: 0,
        score: null,
        rescuetimeConfigured: true,
        cachedAt: "2026-08-05T09:00:00.000Z",
      });
      vi.spyOn(RescueTimeGoalsService.prototype, "computeProductivityPulse").mockResolvedValue({
        weekStartDate: WEEK,
        weekEndDate: "2026-08-08",
        pulse: null,
        rescuetimeConfigured: true,
      });
      vi.spyOn(
        WeeklyObjectivesService.prototype,
        "computeWeeklyObjectivesSnapshot",
      ).mockResolvedValue({
        weekStartDate: WEEK,
        weekEndDate: "2026-08-08",
        items: [],
        totalAchievement: 0,
        score: null,
        rescuetimeConfigured: true,
      });
      await renderPage(repository, WEDNESDAY, keyedSettings());

      expect(await screen.findByText(/Données RescueTime de/)).toBeInTheDocument();
      expect(screen.queryByText(/injoignable/)).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Actualiser" })).toBeInTheDocument();
    });

    it("lists only non-empty journal fields, newest first", async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      const monday = createEmptyDailyEntry("2026-08-03");
      monday.morningIntention = "Intention lundi";
      const tuesday = createEmptyDailyEntry("2026-08-04");
      tuesday.nightReflection = "Réflexion mardi";
      await repository.saveDailyEntry(monday);
      await repository.saveDailyEntry(tuesday);
      await renderPage(repository, WEDNESDAY);

      const journal = await waitFor(() => {
        const section = region("Journal de la semaine");
        expect(within(section).getByText("Réflexion mardi")).toBeInTheDocument();
        return section;
      });
      const text = journal.textContent ?? "";
      expect(text.indexOf("Réflexion mardi")).toBeLessThan(text.indexOf("Intention lundi"));
      expect(within(journal).queryByText(/Focus de demain/)).not.toBeInTheDocument();
    });
  });

  describe("AI steering", () => {
    const aiSettings = (): AppSettings => ({
      ...defaultAppSettings(),
      aiEnabled: true,
      aiApiKey: "secret",
    });

    it("hydrates then auto-runs once the loads settle, and shows the steering", async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      await seedPomodoros(repository, [8, 0, 0]);
      const generate = vi
        .spyOn(GatewayAiProvider.prototype, "generateStructured")
        .mockImplementation(async () => ({
          text: JSON.stringify({
            headline: "Le focus décroche",
            read: "Pomodoris en retard.",
            focusShift: "Deux blocs demain",
            actions: [
              {
                signalKey: "metric:pomodoris",
                title: "Bloquer deux blocs",
                why: "En retard",
                effort: "medium",
              },
            ],
          }),
          model: "test",
          usage: { tokensPrompt: 1, tokensCompletion: 1, latencyMs: 1 },
        }));
      await renderPage(repository, WEDNESDAY, aiSettings());

      expect(await screen.findByText("Le focus décroche")).toBeInTheDocument();
      expect(screen.getByText("Bloquer deux blocs")).toBeInTheDocument();
      expect(generate).toHaveBeenCalledOnce();
      expect(await repository.listAiMessages("mid_week_steering")).toHaveLength(1);
    });

    it("persists a skipped local message when AI is unconfigured", async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      await seedPomodoros(repository, [8, 0, 0]);
      const generate = vi.spyOn(GatewayAiProvider.prototype, "generateStructured");
      await renderPage(repository, WEDNESDAY);

      await waitFor(async () => {
        const rows = await repository.listAiMessages("mid_week_steering");
        expect(rows).toHaveLength(1);
        expect(rows[0].status).toBe("skipped");
      });
      expect(generate).not.toHaveBeenCalled();
    });

    const mockLoadsWithGatedRefresh = () => {
      const base = {
        weekStartDate: WEEK,
        weekEndDate: "2026-08-08",
      };
      let calls = 0;
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      vi.spyOn(RescueTimeGoalsService.prototype, "computeGoalsSnapshot").mockImplementation(
        async () => {
          calls += 1;
          if (calls > 1) {
            await gate;
          }
          return {
            ...base,
            items: [],
            totalAchievement: 0,
            score: null,
            rescuetimeConfigured: true,
          };
        },
      );
      vi.spyOn(RescueTimeGoalsService.prototype, "computeProductivityPulse").mockResolvedValue({
        ...base,
        pulse: null,
        rescuetimeConfigured: true,
      });
      vi.spyOn(
        WeeklyObjectivesService.prototype,
        "computeWeeklyObjectivesSnapshot",
      ).mockResolvedValue({
        ...base,
        items: [],
        totalAchievement: 0,
        score: null,
        rescuetimeConfigured: true,
      });
      vi.spyOn(GatewayAiProvider.prototype, "generateStructured").mockImplementation(async () => ({
        text: JSON.stringify({
          headline: "Cap",
          read: "Lecture",
          focusShift: "Focus",
          actions: [],
        }),
        model: "test",
        usage: { tokensPrompt: 1, tokensCompletion: 1, latencyMs: 1 },
      }));
      return { release: () => release() };
    };

    it("does not steer stale data after Actualiser until the refreshed loads settle", async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      await seedPomodoros(repository, [8, 0, 0]);
      const gated = mockLoadsWithGatedRefresh();
      const build = vi.spyOn(MidWeekSteeringService.prototype, "buildSteering");
      const user = userEvent.setup();
      await renderPage(repository, WEDNESDAY, { ...aiSettings(), rescuetimeApiKey: "rt-key" });

      await waitFor(() => expect(build).toHaveBeenCalledTimes(1));
      await user.click(await screen.findByRole("button", { name: "Actualiser" }));
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(build).toHaveBeenCalledTimes(1);

      await act(async () => gated.release());
      await waitFor(() => expect(build).toHaveBeenCalledTimes(2));
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(build).toHaveBeenCalledTimes(2);
    });

    it("does not steer the previous day's data when calendarDay changes mid-week", async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      await seedPomodoros(repository, [8, 0, 0]);
      const gated = mockLoadsWithGatedRefresh();
      const build = vi.spyOn(MidWeekSteeringService.prototype, "buildSteering");
      await repository.saveSettings({ ...aiSettings(), rescuetimeApiKey: "rt-key" });
      let base: AppContextValue | null = null;
      const Capture = () => {
        base = useAppContext();
        return null;
      };
      const captured = await renderWithApp(<Capture />, { repository });
      captured.unmount();
      let setDay: (day: string) => void = () => undefined;
      const Harness = () => {
        const [day, setCurrent] = useState(WEDNESDAY);
        setDay = setCurrent;
        return (
          <AppContext.Provider
            value={{
              ...(base as unknown as AppContextValue),
              settings: { ...aiSettings(), rescuetimeApiKey: "rt-key" },
              calendarDay: day,
            }}
          >
            <MidWeekReviewPage />
          </AppContext.Provider>
        );
      };
      render(
        <MemoryRouter>
          <Harness />
        </MemoryRouter>,
      );

      await waitFor(() => expect(build).toHaveBeenCalledTimes(1));
      act(() => setDay("2026-08-06"));
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(build).toHaveBeenCalledTimes(1);

      await act(async () => gated.release());
      await waitFor(() => expect(build).toHaveBeenCalledTimes(2));
    });

    it("does not steer until the decisions read succeeds, then steers once", async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      await seedPomodoros(repository, [8, 0, 0]);
      await repository.saveMidWeekDecisions({
        weekStartDate: WEEK,
        decisions: "Stocké",
        decidedOnDate: "2026-08-04",
        updatedAt: "2026-08-04T10:00:00.000Z",
      });
      vi.spyOn(repository, "getMidWeekDecisions").mockRejectedValueOnce(new Error("boom"));
      const build = vi.spyOn(MidWeekSteeringService.prototype, "buildSteering");
      const user = userEvent.setup();
      await renderPage(repository, WEDNESDAY, aiSettings());

      const alert = await screen.findByRole("alert");
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(build).not.toHaveBeenCalled();

      await user.click(within(alert).getByRole("button", { name: "Réessayer" }));
      await waitFor(() => expect(build).toHaveBeenCalledTimes(1));
      expect(build.mock.calls[0][1].snapshotInputs.decisions).toBe("Stocké");
    });

    it("shows a non-loading alert when the steering run fails on the repository", async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      await seedPomodoros(repository, [8, 0, 0]);
      vi.spyOn(repository, "listAiMemories").mockRejectedValue(new Error("db"));
      await renderPage(repository, WEDNESDAY, aiSettings());

      expect(await screen.findByText(/n'a pas pu être préparé/)).toBeInTheDocument();
    });

    it("uses no AI at all on Sunday: no provider call, no ai_messages row, one line", async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      const generate = vi.spyOn(GatewayAiProvider.prototype, "generateStructured");
      const fetchSpy = vi.spyOn(globalThis, "fetch");
      await renderPage(repository, SUNDAY, aiSettings());

      expect(await screen.findByText("Le coach de mi-semaine reprend lundi.")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /demander au coach/i })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /régénérer/i })).not.toBeInTheDocument();
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(generate).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(await repository.listAiMessages("mid_week_steering")).toEqual([]);
    });
  });

  describe("decisions editor", () => {
    it("saves typed decisions with decidedOnDate and a lagging snapshot, never touching the weekly review", async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      await seedPomodoros(repository, [8, 0, 0]);
      const save = vi.spyOn(repository, "saveMidWeekDecisions");
      const weeklySave = vi.spyOn(repository, "saveWeeklyReview");
      const user = userEvent.setup();
      await renderPage(repository, WEDNESDAY);

      await user.type(await waitFor(editorEnabled, { timeout: 6000 }), "Moins de téléphone");
      await waitFor(() => expect(save).toHaveBeenCalled(), { timeout: 5000 });

      const saved = save.mock.calls[0][0];
      expect(saved).toMatchObject({
        weekStartDate: WEEK,
        decisions: "Moins de téléphone",
        decidedOnDate: WEDNESDAY,
      });
      expect(saved.laggingSnapshot?.signals.map((signal) => signal.key)).toContain(
        "metric:pomodoris",
      );
      expect(weeklySave).not.toHaveBeenCalled();
    });

    it("gates the editor on the decisions read", async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      await seedRow(repository, { decisions: "X" });
      const original = repository.getMidWeekDecisions.bind(repository);
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      vi.spyOn(repository, "getMidWeekDecisions").mockImplementation(async (week) => {
        await gate;
        return original(week);
      });
      const save = vi.spyOn(repository, "saveMidWeekDecisions");
      const user = userEvent.setup();
      await renderPage(repository, WEDNESDAY);

      const busy = editor();
      expect(busy).toBeDisabled();
      expect(busy).toHaveAttribute("aria-busy", "true");
      await user.type(busy, "abc");
      expect(save).not.toHaveBeenCalled();

      await act(async () => release());
      await waitFor(() => expect(editor()).toHaveValue("X"));
      expect(editor()).toBeEnabled();
    });

    it("shows an alert with a retry when the read fails, and no editor", async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      await seedRow(repository, { decisions: "Stocké" });
      vi.spyOn(repository, "getMidWeekDecisions").mockRejectedValueOnce(new Error("boom"));
      const user = userEvent.setup();
      await renderPage(repository, WEDNESDAY);

      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("Impossible de charger tes décisions");
      expect(
        screen.queryByRole("textbox", { name: "Décisions de mi-semaine" }),
      ).not.toBeInTheDocument();

      await user.click(within(alert).getByRole("button", { name: "Réessayer" }));
      await waitFor(() => expect(editor()).toHaveValue("Stocké"));
    });

    it("renders a seeded row's text", async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      await seedRow(repository, { decisions: "Déjà décidé" });
      await renderPage(repository, WEDNESDAY);
      await waitFor(() => expect(editor()).toHaveValue("Déjà décidé"));
    });

    describe("rejected saves", () => {
      it("keeps the text on a rejected debounce save and saves on Réessayer", async () => {
        const repository = new MemoryRepository();
        await repository.initialize();
        const save = vi
          .spyOn(repository, "saveMidWeekDecisions")
          .mockRejectedValueOnce(new Error("disk"));
        const user = userEvent.setup();
        await renderPage(repository, WEDNESDAY);

        await user.type(await waitFor(editorEnabled, { timeout: 6000 }), "Texte");
        const alert = await screen.findByRole("alert", {}, { timeout: 6000 });
        expect(alert).toHaveTextContent("Décisions non enregistrées");
        expect(editor()).toHaveValue("Texte");

        await user.click(within(alert).getByRole("button", { name: "Réessayer" }));
        await waitFor(() => expect(save).toHaveBeenCalledTimes(2), { timeout: 5000 });
        await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
        await expect(repository.getMidWeekDecisions(WEEK)).resolves.toMatchObject({
          decisions: "Texte",
        });
      }, 15000);

      it("keeps the text on a rejected blur save and saves on Réessayer", async () => {
        const repository = new MemoryRepository();
        await repository.initialize();
        vi.spyOn(repository, "saveMidWeekDecisions").mockRejectedValueOnce(new Error("disk"));
        const user = userEvent.setup();
        await renderPage(repository, WEDNESDAY);

        await user.type(await waitFor(editorEnabled, { timeout: 6000 }), "Blur");
        await user.tab();
        const alert = await screen.findByRole("alert", {}, { timeout: 6000 });
        expect(editor()).toHaveValue("Blur");
        await user.click(within(alert).getByRole("button", { name: "Réessayer" }));
        await waitFor(
          async () => expect((await repository.getMidWeekDecisions(WEEK))?.decisions).toBe("Blur"),
          { timeout: 5000 },
        );
      }, 15000);

      it("restores an unmount-time failed draft on remount and clears it after a retry", async () => {
        const repository = new MemoryRepository();
        await repository.initialize();
        vi.spyOn(repository, "saveMidWeekDecisions").mockRejectedValueOnce(new Error("disk"));
        const user = userEvent.setup();
        const first = await renderPage(repository, WEDNESDAY);

        await user.type(await waitFor(editorEnabled, { timeout: 6000 }), "Perdu");
        first.unmount();
        await waitFor(() => expect(getFailedMidWeekDraft(WEEK)?.text).toBe("Perdu"), {
          timeout: 6000,
        });

        const user2 = userEvent.setup();
        await renderPage(repository, WEDNESDAY);
        await waitFor(() => expect(editor()).toHaveValue("Perdu"));
        const alert = await screen.findByRole("alert");
        await user2.click(within(alert).getByRole("button", { name: "Réessayer" }));
        await waitFor(() => expect(getFailedMidWeekDraft(WEEK)).toBeUndefined(), {
          timeout: 6000,
        });
        await expect(repository.getMidWeekDecisions(WEEK)).resolves.toMatchObject({
          decisions: "Perdu",
        });
      }, 20000);
    });

    it("keeps the newer text when an earlier save is still waiting on the snapshot", async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      vi.spyOn(
        WeeklyObjectivesService.prototype,
        "computeWeeklyObjectivesSnapshot",
      ).mockImplementation(() => new Promise(() => undefined));
      const user = userEvent.setup();
      const first = await renderPage(repository, WEDNESDAY, keyedSettings());
      await user.type(await waitFor(editorEnabled, { timeout: 6000 }), "ancien");
      first.unmount(); // flushes "ancien": queued, waiting for the snapshot

      const user2 = userEvent.setup();
      await renderPage(repository, WEDNESDAY, keyedSettings());
      await user2.type(await waitFor(editorEnabled, { timeout: 6000 }), "nouveau");
      await user2.tab();

      await waitFor(
        async () =>
          expect((await repository.getMidWeekDecisions(WEEK))?.decisions).toContain("nouveau"),
        { timeout: 9000 },
      );
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect((await repository.getMidWeekDecisions(WEEK))?.decisions).toContain("nouveau");
    }, 20000);

    it("gates a quick remount on the pending unmount save and shows the newer text", async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      await seedRow(repository, { decisions: "vieux" });
      vi.spyOn(
        WeeklyObjectivesService.prototype,
        "computeWeeklyObjectivesSnapshot",
      ).mockImplementation(() => new Promise(() => undefined));
      const user = userEvent.setup();
      const first = await renderPage(repository, WEDNESDAY, keyedSettings());
      await waitFor(() => expect(editor()).toHaveValue("vieux"));
      await user.type(editor(), " neuf");
      first.unmount(); // the flush waits up to 2 s for the snapshot

      await renderPage(repository, WEDNESDAY, keyedSettings());
      expect(editor()).toBeDisabled();
      expect(editor()).toHaveAttribute("aria-busy", "true");
      await waitFor(() => expect(editor()).toBeEnabled(), { timeout: 6000 });
      expect(editor()).toHaveValue("vieux neuf");
    }, 20000);

    it("shows a rejected pending save's draft and alert on a quick remount", async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      vi.spyOn(
        WeeklyObjectivesService.prototype,
        "computeWeeklyObjectivesSnapshot",
      ).mockImplementation(() => new Promise(() => undefined));
      vi.spyOn(repository, "saveMidWeekDecisions").mockRejectedValueOnce(new Error("disk"));
      const user = userEvent.setup();
      const first = await renderPage(repository, WEDNESDAY, keyedSettings());
      await user.type(await waitFor(editorEnabled, { timeout: 6000 }), "Brouillon");
      first.unmount();

      await renderPage(repository, WEDNESDAY, keyedSettings());
      expect(editor()).toBeDisabled();
      await waitFor(() => expect(editor()).toBeEnabled(), { timeout: 6000 });
      expect(editor()).toHaveValue("Brouillon");
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("Décisions non enregistrées");
      expect(within(alert).getByRole("button", { name: "Réessayer" })).toBeInTheDocument();
    }, 20000);

    it("waits for a coalesced follow-up save before showing the editor on a quick remount", async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      vi.spyOn(
        WeeklyObjectivesService.prototype,
        "computeWeeklyObjectivesSnapshot",
      ).mockImplementation(() => new Promise(() => undefined));
      const user = userEvent.setup();
      const first = await renderPage(repository, WEDNESDAY, keyedSettings());
      await user.type(await waitFor(editorEnabled, { timeout: 6000 }), "A");
      await new Promise((resolve) => setTimeout(resolve, 600)); // debounce fires: "A" in flight
      await user.type(editor(), "B");
      first.unmount();

      await renderPage(repository, WEDNESDAY, keyedSettings());
      expect(editor()).toBeDisabled();
      await waitFor(() => expect(editor()).toBeEnabled(), { timeout: 10000 });
      expect(editor()).toHaveValue("AB");
      expect((await repository.getMidWeekDecisions(WEEK))?.decisions).toBe("AB");
    }, 25000);

    it("restores the draft and alert when the coalesced follow-up save rejects", async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      vi.spyOn(
        WeeklyObjectivesService.prototype,
        "computeWeeklyObjectivesSnapshot",
      ).mockImplementation(() => new Promise(() => undefined));
      const realSave = repository.saveMidWeekDecisions.bind(repository);
      vi.spyOn(repository, "saveMidWeekDecisions").mockImplementation(async (input) => {
        if (input.decisions === "AB") {
          throw new Error("disk");
        }
        return realSave(input);
      });
      const user = userEvent.setup();
      const first = await renderPage(repository, WEDNESDAY, keyedSettings());
      await user.type(await waitFor(editorEnabled, { timeout: 6000 }), "A");
      await new Promise((resolve) => setTimeout(resolve, 600));
      await user.type(editor(), "B");
      first.unmount();

      await renderPage(repository, WEDNESDAY, keyedSettings());
      expect(editor()).toBeDisabled();
      await waitFor(() => expect(editor()).toBeEnabled(), { timeout: 10000 });
      expect(editor()).toHaveValue("AB");
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("Décisions non enregistrées");
      expect(within(alert).getByRole("button", { name: "Réessayer" })).toBeInTheDocument();
    }, 25000);

    it("does not leak an old week's save state onto the new week's editor (in-place day change)", async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      await repository.saveSettings(defaultAppSettings());
      let base: AppContextValue | null = null;
      const Capture = () => {
        base = useAppContext();
        return null;
      };
      const captured = await renderWithApp(<Capture />, { repository });
      captured.unmount();

      let setDay: (day: string) => void = () => undefined;
      const Harness = () => {
        const [day, setCurrent] = useState("2026-08-08");
        setDay = setCurrent;
        return (
          <AppContext.Provider
            value={{ ...(base as unknown as AppContextValue), calendarDay: day }}
          >
            <MidWeekReviewPage />
          </AppContext.Provider>
        );
      };
      vi.spyOn(repository, "saveMidWeekDecisions").mockRejectedValueOnce(new Error("disk"));
      const user = userEvent.setup();
      render(
        <MemoryRouter>
          <Harness />
        </MemoryRouter>,
      );
      await user.type(await waitFor(editorEnabled, { timeout: 6000 }), "Avant minuit");
      await user.tab();
      await screen.findByRole("alert", {}, { timeout: 6000 });

      act(() => setDay("2026-08-10"));
      await waitFor(() => expect(editor()).toBeEnabled());
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.queryByText(/Enregistré/)).not.toBeInTheDocument();
      expect(editor()).toHaveValue("");
    }, 20000);

    it("does not reload the decisions resource after a save and updates the last-update line", async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      const read = vi.spyOn(repository, "getMidWeekDecisions");
      const user = userEvent.setup();
      await renderPage(repository, WEDNESDAY);

      await user.type(await waitFor(editorEnabled, { timeout: 6000 }), "Encore");
      await user.tab();
      await waitFor(
        async () => expect((await repository.getMidWeekDecisions(WEEK))?.decisions).toBe("Encore"),
        { timeout: 5000 },
      );
      read.mockClear();
      await waitFor(() => expect(screen.getByText(/dernière mise à jour le/)).toBeInTheDocument());
      expect(read).not.toHaveBeenCalled();
      expect(editor()).toHaveValue("Encore");
    }, 15000);

    describe("snapshot preservation", () => {
      const editAndRead = async (
        repository: MemoryRepository,
        calendarDay: string,
        settings: AppSettings,
        week = WEEK,
      ) => {
        const user = userEvent.setup();
        await renderPage(repository, calendarDay, settings);
        await user.type(await waitFor(editorEnabled, { timeout: 6000 }), " modif");
        await user.tab();
        await waitFor(
          async () =>
            expect((await repository.getMidWeekDecisions(week))?.decisions).toContain("modif"),
          { timeout: MID_WEEK_SNAPSHOT_WAIT_MS + 4000 },
        );
        return repository.getMidWeekDecisions(week);
      };

      const seeded = async () => {
        const repository = new MemoryRepository();
        await repository.initialize();
        await seedPomodoros(repository, [8, 0, 0, 0, 0]);
        await seedRow(repository);
        return repository;
      };

      it("keeps the Wednesday snapshot when an external load hangs", async () => {
        const repository = await seeded();
        vi.spyOn(RescueTimeGoalsService.prototype, "computeGoalsSnapshot").mockImplementation(
          () => new Promise(() => undefined),
        );
        const row = await editAndRead(repository, FRIDAY, keyedSettings());
        expect(row?.laggingSnapshot?.asOfDate).toBe(WEDNESDAY);
      }, 20000);

      it("keeps it when no summary is ready", async () => {
        const repository = await seeded();
        vi.spyOn(repository, "getDailyEntry").mockImplementation(
          () => new Promise(() => undefined),
        );
        const row = await editAndRead(repository, FRIDAY, defaultAppSettings());
        expect(row?.laggingSnapshot?.asOfDate).toBe(WEDNESDAY);
      }, 20000);

      it("keeps it when RescueTime fails with no cache", async () => {
        const repository = await seeded();
        vi.spyOn(RescueTimeGoalsService.prototype, "computeGoalsSnapshot").mockResolvedValue({
          weekStartDate: WEEK,
          weekEndDate: "2026-08-08",
          items: [],
          totalAchievement: 0,
          score: null,
          rescuetimeConfigured: true,
          fetchError: "offline",
        });
        const row = await editAndRead(repository, FRIDAY, keyedSettings());
        expect(row?.laggingSnapshot?.asOfDate).toBe(WEDNESDAY);
      }, 20000);

      it("keeps the stored snapshot on Sunday", async () => {
        const repository = new MemoryRepository();
        await repository.initialize();
        await seedRow(repository, { weekStartDate: SUNDAY });
        const row = await editAndRead(repository, SUNDAY, defaultAppSettings(), SUNDAY);
        expect(row?.laggingSnapshot?.asOfDate).toBe(WEDNESDAY);
        expect(row?.decidedOnDate).toBe(SUNDAY);
      }, 20000);

      it("replaces the snapshot after a complete load", async () => {
        const repository = await seeded();
        const row = await editAndRead(repository, FRIDAY, defaultAppSettings());
        expect(row?.laggingSnapshot?.asOfDate).toBe(FRIDAY);
      }, 20000);

      it("keeps the stored snapshot when a save happens during an Actualiser refresh", async () => {
        const repository = await seeded();
        let calls = 0;
        vi.spyOn(RescueTimeGoalsService.prototype, "computeGoalsSnapshot").mockImplementation(
          () => {
            calls += 1;
            return calls === 1
              ? Promise.resolve({
                  weekStartDate: WEEK,
                  weekEndDate: "2026-08-08",
                  items: [],
                  totalAchievement: 0,
                  score: null,
                  rescuetimeConfigured: true,
                })
              : new Promise(() => undefined);
          },
        );
        const user = userEvent.setup();
        await renderPage(repository, FRIDAY, keyedSettings());
        await user.click(await screen.findByRole("button", { name: "Actualiser" }));
        await user.type(await waitFor(editorEnabled, { timeout: 6000 }), " modif");
        await user.tab();
        await waitFor(
          async () =>
            expect((await repository.getMidWeekDecisions(WEEK))?.decisions).toContain("modif"),
          { timeout: 8000 },
        );
        expect((await repository.getMidWeekDecisions(WEEK))?.laggingSnapshot?.asOfDate).toBe(
          WEDNESDAY,
        );
      }, 20000);
    });

    it("targets the right week for two different calendar days", async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      await seedRow(repository, { decisions: "Semaine A" });
      await seedRow(repository, { weekStartDate: NEXT_WEEK, decisions: "Semaine B" });
      const first = await renderPage(repository, WEDNESDAY);
      await waitFor(() => expect(editor()).toHaveValue("Semaine A"));
      first.unmount();
      await renderPage(repository, "2026-08-12");
      await waitFor(() => expect(editor()).toHaveValue("Semaine B"));
    });

    it("saves the text without a snapshot patch when the loads never settle", async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      vi.spyOn(repository, "getDailyEntry").mockImplementation(() => new Promise(() => undefined));
      const user = userEvent.setup();
      await renderPage(repository, WEDNESDAY);

      await user.type(await waitFor(editorEnabled, { timeout: 6000 }), "Coincé");
      await user.tab();
      await waitFor(
        async () => expect((await repository.getMidWeekDecisions(WEEK))?.decisions).toBe("Coincé"),
        { timeout: MID_WEEK_SNAPSHOT_WAIT_MS + 4000 },
      );
      expect((await repository.getMidWeekDecisions(WEEK))?.laggingSnapshot).toBeNull();
    }, 20000);

    it("writes text typed before midnight to the old week without the new week's snapshot", async () => {
      const repository = new MemoryRepository();
      await repository.initialize();
      const user = userEvent.setup();
      const first = await renderPage(repository, "2026-08-08");
      await user.type(await waitFor(editorEnabled, { timeout: 6000 }), "Avant minuit");
      first.unmount();
      await renderPage(repository, "2026-08-10");

      await waitFor(
        async () =>
          expect((await repository.getMidWeekDecisions(WEEK))?.decisions).toBe("Avant minuit"),
        { timeout: 8000 },
      );
      expect(await repository.getMidWeekDecisions(NEXT_WEEK)).toBeNull();
      const stored = await repository.getMidWeekDecisions(WEEK);
      expect(
        stored?.laggingSnapshot === null || stored?.laggingSnapshot?.asOfDate !== "2026-08-10",
      ).toBe(true);
    }, 20000);
  });
});

function editorEnabled() {
  const box = screen.getByRole("textbox", { name: "Décisions de mi-semaine" });
  expect(box).toBeEnabled();
  return box;
}
