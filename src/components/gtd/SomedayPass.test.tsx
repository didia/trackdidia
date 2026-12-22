import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";
import type { Task } from "../../domain/types";
import { SomedayPass } from "./SomedayPass";

const task = (id: string, title: string) => ({ id, title, notes: "" }) as Task;

describe("SomedayPass", () => {
  it("goes through ideas one at a time", async () => {
    const onActivate = vi.fn(async () => {});
    const onDrop = vi.fn(async () => {});
    render(
      <SomedayPass
        tasks={[task("a", "Apprendre le piano"), task("b", "Repeindre"), task("c", "Voyager")]}
        onActivate={onActivate}
        onDrop={onDrop}
        onClose={() => {}}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Garder" }));
    await userEvent.click(screen.getByRole("button", { name: "Activer" }));
    expect(onActivate).toHaveBeenCalledWith("b");
    await userEvent.click(screen.getByRole("button", { name: "Abandonner" }));
    expect(onDrop).toHaveBeenCalledWith("c");
    expect(screen.getByText("Tri terminé.")).toBeInTheDocument();
  });
});
