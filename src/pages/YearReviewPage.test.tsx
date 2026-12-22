import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createEmptyAnnualGoal } from "../domain/annual-goals";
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
});
