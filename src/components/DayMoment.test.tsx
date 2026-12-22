import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { vi } from "vitest";
import { createEmptyDailyEntry } from "../domain/daily-entry";
import { DayMoment } from "./DayMoment";

const context = vi.hoisted(() => ({
  pomodoro: {
    sessions: [{ kind: "focus", status: "completed" }],
    currentTask: null,
    taskOptions: [
      { id: "a", title: "Rédiger" },
      { id: "b", title: "Appeler" },
    ],
  },
  settings: { todayPriorities: { date: "2027-01-05", taskIds: ["a", "b"] } },
}));

vi.mock("../app/app-context", () => ({ useAppContext: () => context }));

const show = (hour: number) =>
  render(
    <MemoryRouter>
      <DayMoment entry={createEmptyDailyEntry("2027-01-05")} hour={hour} />
    </MemoryRouter>,
  );

describe("DayMoment", () => {
  it("says what is now and next at midday", () => {
    show(13);
    expect(screen.getByText("Maintenant : Rédiger")).toBeInTheDocument();
    expect(screen.getByText("Ensuite : Appeler")).toBeInTheDocument();
  });

  it("sums up the day in the evening, and stays quiet in the morning", () => {
    show(8);
    expect(screen.queryByText(/Maintenant/)).not.toBeInTheDocument();
    show(19);
    expect(screen.getByText(/Pomodoros terminés : 1/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Fermer la journée" })).toBeInTheDocument();
  });
});
