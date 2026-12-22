import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createEmptyAnnualGoal } from "../domain/annual-goals";
import { createEmptyDailyEntry } from "../domain/daily-entry";
import { MemoryRepository } from "../lib/storage/memory-repository";
import * as dateModule from "../lib/date";
import { renderWithApp } from "../test/test-utils";
import { YearReviewPage } from "./YearReviewPage";

describe("YearReviewPage", () => {
  afterEach(() => vi.restoreAllMocks());

  it("shows the year and records a decision for each goal", async () => {
    vi.spyOn(dateModule, "getTodayDate").mockReturnValue("2026-12-22");
    const user = userEvent.setup();
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveAnnualGoal(
      createEmptyAnnualGoal({ id: "g", title: "Courir", measurementType: "binary" }),
    );

    await renderWithApp(<YearReviewPage />, { repository });

    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent("Bilan 2026");
    await user.selectOptions(await screen.findByLabelText("Décision pour Courir"), "achieved");

    await waitFor(async () =>
      expect((await repository.listAnnualGoals())[0].status).toBe("achieved"),
    );
    expect(screen.getByText("Une intention pour 2027", { selector: "h2" })).toBeInTheDocument();
  });

  it("draws one square per recorded day that opens it", async () => {
    vi.spyOn(dateModule, "getTodayDate").mockReturnValue("2026-12-22");
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveDailyEntry(createEmptyDailyEntry("2026-03-05"));

    await renderWithApp(<YearReviewPage />, { repository });

    await screen.findByText("L'année en une image");
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(screen.getByRole("link")).toHaveAttribute("href", "/historique?date=2026-03-05");
  });
});
