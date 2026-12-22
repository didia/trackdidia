import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createEmptyDailyEntry } from "../domain/daily-entry";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { renderWithApp } from "../test/test-utils";
import { HistoryPage } from "./HistoryPage";

describe("HistoryPage", () => {
  it("loads an existing day and saves edits", async () => {
    const user = userEvent.setup();
    const seeded = createEmptyDailyEntry("2026-03-29");
    seeded.morningIntention = "Ancienne intention";
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveDailyEntry(seeded);

    await renderWithApp(<HistoryPage />, { repository });

    const dateInput = await screen.findByLabelText(/date à ouvrir/i);
    await user.clear(dateInput);
    await user.type(dateInput, "2026-03-29");
    await user.click(screen.getByRole("button", { name: /charger la date/i }));

    const field = await screen.findByDisplayValue("Ancienne intention");
    await user.clear(field);
    await user.type(field, "Version corrigee");
    await user.click(screen.getByRole("button", { name: /enregistrer les modifications/i }));

    const saved = await repository.getDailyEntry("2026-03-29");
    expect(saved?.morningIntention).toBe("Version corrigee");
  });

  it("auto-saves note fields on blur", async () => {
    const user = userEvent.setup();
    const seeded = createEmptyDailyEntry("2026-03-29");
    seeded.nightReflection = "Reflexion initiale";
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveDailyEntry(seeded);

    await renderWithApp(<HistoryPage />, { repository });

    const dateInput = await screen.findByLabelText(/date à ouvrir/i);
    await user.clear(dateInput);
    await user.type(dateInput, "2026-03-29");
    await user.click(screen.getByRole("button", { name: /charger la date/i }));

    const field = await screen.findByDisplayValue("Reflexion initiale");
    await user.clear(field);
    await user.type(field, "Reflexion mise a jour");
    await user.tab();

    const saved = await repository.getDailyEntry("2026-03-29");
    expect(saved?.nightReflection).toBe("Reflexion mise a jour");
  });

  it("saves metric edits before another day is opened", async () => {
    const user = userEvent.setup();
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveDailyEntry(createEmptyDailyEntry("2026-03-28"));
    await repository.saveDailyEntry(createEmptyDailyEntry("2026-03-29"));

    await renderWithApp(<HistoryPage />, { repository, route: "/historique?date=2026-03-29" });

    const course = await screen.findByLabelText(/^course/i);
    await user.type(course, "42");
    await user.click(await screen.findByRole("button", { name: /28 mars/i }));

    await waitFor(async () => {
      expect((await repository.getDailyEntry("2026-03-29"))?.metrics.course).toBe(42);
    });
  });

  it("saves a principle answer without clicking save", async () => {
    const user = userEvent.setup();
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveDailyEntry(createEmptyDailyEntry("2026-03-29"));

    await renderWithApp(<HistoryPage />, { repository, route: "/historique?date=2026-03-29" });

    const group = await screen.findByRole("group", { name: /prière du matin/i });
    await user.click(within(group).getByRole("button", { name: /^oui$/i }));

    await waitFor(
      async () => {
        expect((await repository.getDailyEntry("2026-03-29"))?.principleChecks.priereDuMatin).toBe(
          true,
        );
      },
      { timeout: 3000 },
    );
  });

  it("opens the date from the query string", async () => {
    const seeded = createEmptyDailyEntry("2026-03-29");
    seeded.morningIntention = "Intention via lien";
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveDailyEntry(seeded);

    await renderWithApp(<HistoryPage />, {
      repository,
      route: "/historique?date=2026-03-29",
    });

    expect(await screen.findByDisplayValue("Intention via lien")).toBeInTheDocument();
    expect(screen.getByLabelText(/date à ouvrir/i)).toHaveValue("2026-03-29");
  });
});

describe("HistoryPage time allocation", () => {
  it("offers to fill the selected day", async () => {
    const repository = new MemoryRepository();
    await renderWithApp(<HistoryPage />, { repository, route: "/historique?date=2026-03-29" });

    expect(await screen.findByRole("link", { name: "Remplir ma journée" })).toHaveAttribute(
      "href",
      "/temps?date=2026-03-29&run=1",
    );
  });

  it("keeps a note whose save failed when the day is opened again", async () => {
    const user = userEvent.setup();
    const repository = new MemoryRepository();
    await repository.initialize();
    const seeded = createEmptyDailyEntry("2026-03-29");
    seeded.nightReflection = "Reflexion initiale";
    await repository.saveDailyEntry(seeded);
    const patch = vi
      .spyOn(repository, "patchDailyEntry")
      .mockRejectedValueOnce(new Error("disk full"));
    await renderWithApp(<HistoryPage />, { repository, route: "/historique?date=2026-03-29" });
    const field = await screen.findByDisplayValue("Reflexion initiale");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await user.clear(field);
    await user.type(field, "Non enregistree");
    await user.tab();
    await waitFor(() => expect(patch).toHaveBeenCalled());
    await user.click(screen.getByRole("button", { name: /charger/i }));

    expect(await screen.findByDisplayValue("Non enregistree")).toBeInTheDocument();
    await waitFor(async () => {
      expect((await repository.getDailyEntry("2026-03-29"))?.nightReflection).toBe(
        "Non enregistree",
      );
    });
    warn.mockRestore();
  });
});
