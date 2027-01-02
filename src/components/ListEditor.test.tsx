import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";
import { normalizeYearPlan } from "../domain/commitments";
import { defaultAppSettings } from "../domain/settings";
import type { AppSettings } from "../domain/types";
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

  const planned: AppSettings = {
    ...defaultAppSettings(),
    yearPlans: {
      "2027": normalizeYearPlan({
        commitments: [
          { id: "first", label: "Démarrer", keys: ["ecriture"], implies: ["priereDuMatin"] },
          { id: "close", label: "Fermer", keys: ["priereDuSoir", "ecriture"] },
        ],
      }),
    },
    yearLists: {
      "2027": {
        principles: { names: {}, order: [], added: [], hidden: ["priereDuSoir"] },
        metrics: { names: {}, order: [], added: [], hidden: [] },
      },
    },
  };
  const row = (name: string) =>
    within(screen.getByRole("checkbox", { name: `Suivre ${name}` }).closest("li") as HTMLElement);

  it("names the commitments that keep asking a principle, tracked or not", async () => {
    await renderWithApp(<ListEditor kind="principles" />, {
      contextOverrides: { calendarDay: "2027-01-04", settings: planned },
    });
    await userEvent.setup().click(screen.getByText("Modifier les principes"));

    // Two commitments read it.
    expect(row("Écriture").getByText(/reste demandé/)).toHaveTextContent(
      "par les engagements « Démarrer », « Fermer ».",
    );
    // Only implied by one.
    expect(
      screen.getByRole("checkbox", { name: "Suivre Prière du matin" }),
    ).toHaveAccessibleDescription(
      "Même décoché, ce principe reste demandé par l'engagement « Démarrer ».",
    );
    // Already unchecked: still asked.
    expect(screen.getByRole("checkbox", { name: "Suivre Prière du soir" })).not.toBeChecked();
    expect(row("Prière du soir").getByText(/reste demandé/)).toHaveTextContent("« Fermer »");
    expect(row("Apprentissage").queryByText(/reste demandé/)).not.toBeInTheDocument();
  });

  it("follows the plan of the edited year", async () => {
    const user = userEvent.setup();
    await renderWithApp(<ListEditor kind="principles" />, {
      contextOverrides: { calendarDay: "2026-12-22", settings: planned },
    });
    await user.click(screen.getByText("Modifier les principes"));
    expect(screen.queryByText(/reste demandé/)).not.toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText("Année"), "2027");
    expect(screen.getAllByText(/reste demandé/)).toHaveLength(3);
  });

  it("says nothing about commitments beside metrics", async () => {
    await renderWithApp(<ListEditor kind="metrics" />, {
      contextOverrides: { calendarDay: "2027-01-04", settings: planned },
    });
    await userEvent.setup().click(screen.getByText("Modifier les mesures"));

    expect(screen.queryByText(/reste demandé/)).not.toBeInTheDocument();
  });
});
