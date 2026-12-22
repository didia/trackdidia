import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";
import { defaultAppSettings } from "../domain/settings";
import { renderWithApp } from "../test/test-utils";
import { ListEditor } from "./ListEditor";

describe("ListEditor", () => {
  it("adds a metric to the chosen year only", async () => {
    const user = userEvent.setup();
    const updateSettings = vi.fn().mockResolvedValue(undefined);
    await renderWithApp(<ListEditor kind="metrics" />, {
      contextOverrides: { calendarDay: "2026-12-22", updateSettings },
    });

    await user.click(screen.getByText("Modifier les mesures"));
    await user.selectOptions(screen.getByLabelText("Année"), "2027");
    await user.type(screen.getByLabelText("Nouvelle mesure"), "Verres d'eau");
    await user.click(screen.getByRole("button", { name: "Ajouter" }));

    await waitFor(() => expect(updateSettings).toHaveBeenCalled());
    const next = updateSettings.mock.calls[0][0](defaultAppSettings());
    expect(Object.keys(next.yearLists)).toEqual(["2027"]);
    expect(next.yearLists["2027"].metrics.added).toEqual([
      { key: expect.stringMatching(/^custom_/), label: "Verres d'eau" },
    ]);
  });
});
