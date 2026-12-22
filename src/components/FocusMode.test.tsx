import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";
import { FocusMode } from "./FocusMode";

const context = vi.hoisted(() => ({
  pomodoro: {
    state: {
      activeSession: {
        kind: "focus",
        status: "running",
        startedAt: new Date().toISOString(),
        endsAt: new Date(Date.now() + 25 * 60_000).toISOString(),
      },
    },
    currentTask: { title: "Écrire la revue", notes: "Commencer par le plan." },
    currentActivityLabel: null,
    pauseCurrent: vi.fn(async () => {}),
    resumeCurrent: vi.fn(async () => {}),
  },
}));

vi.mock("../app/app-context", () => ({ useAppContext: () => context }));

describe("FocusMode", () => {
  it("shows the task, its notes and the time, and closes with Escape", async () => {
    render(<FocusMode />);
    const opener = screen.getByRole("button", { name: "Mode concentration" });

    await userEvent.click(opener);
    expect(screen.getByRole("dialog")).toHaveTextContent("Écrire la revue");
    expect(screen.getByRole("dialog")).toHaveTextContent("Commencer par le plan.");

    await userEvent.click(screen.getByRole("button", { name: "Mettre en pause" }));
    expect(context.pomodoro.pauseCurrent).toHaveBeenCalled();

    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });
});
