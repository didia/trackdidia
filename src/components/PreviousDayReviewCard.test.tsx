import { act, screen, waitFor, within } from "@testing-library/react";
import { notifyGtdExternalChange } from "../app/gtd-external-change";
import userEvent from "@testing-library/user-event";
import { createEmptyDailyEntry, defaultAppSettings, updateNote } from "../domain/daily-entry";
import { getTodayDate } from "../lib/date";
import { addDays } from "../lib/date";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { MorningRoutinePage } from "../pages/MorningRoutinePage";
import { renderWithApp } from "../test/test-utils";

const yesterday = addDays(getTodayDate(), -1);

describe("PreviousDayReviewCard", () => {
  it("shows only the fields still missing for yesterday", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const seeded = createEmptyDailyEntry(yesterday);
    seeded.metrics.qualiteSommeil = 80;
    seeded.principleChecks.priereDuSoir = false;
    seeded.principleChecks.retroJournalier = null;
    seeded.nightReflection = "";
    await repository.saveDailyEntry(seeded);

    await renderWithApp(<MorningRoutinePage />, { repository });

    const card = await screen.findByRole("region", { name: /finaliser hier/i });
    const yesterdayCard = within(card);

    expect(yesterdayCard.getByText("Marche")).toBeInTheDocument();
    expect(yesterdayCard.getByText("Dépense calorique")).toBeInTheDocument();
    expect(yesterdayCard.getByText("Rétro journalier")).toBeInTheDocument();
    expect(yesterdayCard.getByText("Réflexion du soir")).toBeInTheDocument();

    expect(yesterdayCard.queryByText("Qualité du sommeil")).not.toBeInTheDocument();
    expect(yesterdayCard.queryByText("Prière du soir")).not.toBeInTheDocument();
  });

  it("saves only the missing fields for yesterday and flags the settings, without touching today", async () => {
    const user = userEvent.setup();
    const repository = new MemoryRepository();
    await repository.initialize();
    const seeded = createEmptyDailyEntry(yesterday);
    seeded.metrics.qualiteSommeil = 80;
    seeded.principleChecks.priereDuSoir = false;
    seeded.principleChecks.retroJournalier = null;
    seeded.nightReflection = "";
    await repository.saveDailyEntry(seeded);

    let savedSettings: unknown = null;
    const settings = defaultAppSettings();
    const updateSettings = vi.fn(async (updater: (current: typeof settings) => typeof settings) => {
      const next = updater(settings);
      savedSettings = next;
      return next;
    });

    await renderWithApp(<MorningRoutinePage />, {
      repository,
      contextOverrides: { settings, updateSettings },
    });

    await screen.findByText("Finaliser hier");

    const marcheInput = screen.getByText("Marche").closest("label")?.querySelector("input")!;
    await user.type(marcheInput, "8000");

    const retroGroup = screen.getByRole("group", { name: /rétro journalier/i });
    await user.click(within(retroGroup).getByRole("button", { name: /oui/i }));

    const reflection = screen
      .getByText("Réflexion du soir")
      .closest("label")
      ?.querySelector("textarea")!;
    await user.type(reflection, "Bonne journee.");

    await user.click(screen.getByRole("button", { name: /enregistrer hier/i }));

    const savedYesterday = await repository.getDailyEntry(yesterday);
    expect(savedYesterday?.metrics.marche).toBe(8000);
    expect(savedYesterday?.principleChecks.retroJournalier).toBe(true);
    expect(savedYesterday?.nightReflection).toBe("Bonne journee.");

    const savedToday = await repository.getDailyEntry(getTodayDate());
    expect(savedToday).toBeNull();

    expect(updateSettings).toHaveBeenCalled();
    expect(
      (savedSettings as { previousDayReviewDoneDate: string } | null)?.previousDayReviewDoneDate,
    ).toBe(yesterday);
  });

  it("does not persist a carried intention when saving yesterday catch-up fields", async () => {
    const user = userEvent.setup();
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveDailyEntry(
      updateNote(
        createEmptyDailyEntry(addDays(yesterday, -1)),
        "tomorrowFocus",
        "Focus de dimanche",
      ),
    );
    const seeded = createEmptyDailyEntry(yesterday);
    seeded.metrics.qualiteSommeil = 80;
    seeded.principleChecks.priereDuSoir = false;
    seeded.nightReflection = "";
    await repository.saveDailyEntry(seeded);

    await renderWithApp(<MorningRoutinePage />, { repository });

    await screen.findByText("Finaliser hier");
    const reflection = screen
      .getByText("Réflexion du soir")
      .closest("label")
      ?.querySelector("textarea")!;
    await user.type(reflection, "Bonne journee.");
    await user.click(screen.getByRole("button", { name: /enregistrer hier/i }));

    const savedYesterday = await repository.getDailyEntry(yesterday);
    expect(savedYesterday?.nightReflection).toBe("Bonne journee.");
    expect(savedYesterday?.morningIntention).toBe("");
  });

  it("hides the card when the flag already covers yesterday", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const seeded = createEmptyDailyEntry(yesterday);
    seeded.nightReflection = "";
    await repository.saveDailyEntry(seeded);

    await renderWithApp(<MorningRoutinePage />, {
      repository,
      contextOverrides: {
        settings: { ...defaultAppSettings(), previousDayReviewDoneDate: yesterday },
      },
    });

    await screen.findByRole("textbox", { name: /intention/i });
    expect(screen.queryByText("Finaliser hier")).not.toBeInTheDocument();
  });

  it("auto-hides when nothing is missing for yesterday", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const seeded = createEmptyDailyEntry(yesterday);
    seeded.metrics.course = 30;
    seeded.metrics.marche = 8000;
    seeded.metrics.depenseCalorique = 2200;
    seeded.metrics.pushups = 20;
    seeded.metrics.qualiteSommeil = 80;
    seeded.metrics.tempsEcranTelephone = 60;
    for (const key of Object.keys(seeded.principleChecks) as Array<
      keyof typeof seeded.principleChecks
    >) {
      seeded.principleChecks[key] = true;
    }
    seeded.nightReflection = "Journee cloturee.";
    await repository.saveDailyEntry(seeded);

    await renderWithApp(<MorningRoutinePage />, { repository });

    await screen.findByRole("textbox", { name: /intention/i });
    expect(screen.queryByText("Finaliser hier")).not.toBeInTheDocument();
  });

  it("asks nothing about yesterday before the app has been used", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();

    await renderWithApp(<MorningRoutinePage />, { repository });

    await screen.findByRole("spinbutton", { name: /pushups/i });
    expect(screen.queryByText("Finaliser hier")).not.toBeInTheDocument();
  });

  it("keeps what was answered elsewhere while the card was open", async () => {
    const user = userEvent.setup();
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveDailyEntry(createEmptyDailyEntry(yesterday));
    await renderWithApp(<MorningRoutinePage />, { repository });
    await screen.findByText("Finaliser hier");

    await repository.patchDailyEntry(yesterday, {
      principleChecks: { priereDuSoir: "not_applicable" },
      principleDetails: { priereDuSoir: { reason: "voyage" } },
      metrics: { marche: 8000 },
    });
    act(() => notifyGtdExternalChange());
    await new Promise((resolve) => setTimeout(resolve, 50));

    const retroGroup = screen.getByRole("group", { name: /rétro journalier/i });
    await user.click(within(retroGroup).getByRole("button", { name: /oui/i }));
    await user.click(screen.getByRole("button", { name: /enregistrer hier/i }));

    await waitFor(async () =>
      expect((await repository.getDailyEntry(yesterday))?.principleChecks.retroJournalier).toBe(
        true,
      ),
    );
    const saved = await repository.getDailyEntry(yesterday);
    expect(saved?.metrics.marche).toBe(8000);
    expect(saved?.principleDetails?.priereDuSoir).toEqual({
      notApplicable: true,
      reason: "voyage",
    });
  });
});
