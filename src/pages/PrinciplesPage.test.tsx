import { screen, within } from "@testing-library/react";
import { createEmptyDailyEntry } from "../domain/daily-entry";
import { addDays, getTodayDate } from "../lib/date";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { renderWithApp } from "../test/test-utils";
import { PrinciplesPage } from "./PrinciplesPage";

describe("PrinciplesPage", () => {
  it("counts kept days over answered days in the last 28", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const today = getTodayDate();
    for (const [offset, value] of [
      [0, true],
      [-1, false],
      [-2, true],
      [-40, true],
    ] as const) {
      const entry = createEmptyDailyEntry(addDays(today, offset));
      entry.principleChecks.priereDuMatin = value;
      await repository.saveDailyEntry(entry);
    }

    await renderWithApp(<PrinciplesPage />, { repository });

    const row = (await screen.findByText("Prière du matin")).closest("li") as HTMLElement;
    // The day 40 days ago is outside the window.
    expect(within(row).getByText("2 sur 3 jours répondus")).toBeInTheDocument();
    expect(row.querySelectorAll("i")).toHaveLength(28);
    expect(row.querySelectorAll('i[data-mark="missed"]')).toHaveLength(1);
  });
});
