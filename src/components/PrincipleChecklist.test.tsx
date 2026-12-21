import { render, screen, within } from "@testing-library/react";
import { createEmptyDailyEntry } from "../domain/daily-entry";
import { PrincipleChecklist } from "./PrincipleChecklist";

describe("PrincipleChecklist accessibility", () => {
  it("announces which answer is selected, not only colours it", () => {
    const entry = createEmptyDailyEntry("2026-12-21");
    entry.principleChecks.priereDuMatin = true;
    entry.principleChecks.ecriture = false;

    render(
      <PrincipleChecklist
        entry={entry}
        keys={["priereDuMatin", "ecriture", "apprentissage"]}
        onChange={() => undefined}
      />,
    );

    const answered = within(screen.getByRole("group", { name: "Prière du matin" }));
    expect(answered.getByRole("button", { name: "Oui" })).toHaveAttribute("aria-pressed", "true");
    expect(answered.getByRole("button", { name: "Non" })).toHaveAttribute("aria-pressed", "false");

    const declined = within(screen.getByRole("group", { name: "Écriture" }));
    expect(declined.getByRole("button", { name: "Non" })).toHaveAttribute("aria-pressed", "true");

    const unanswered = within(screen.getByRole("group", { name: "Apprentissage" }));
    expect(unanswered.getByRole("button", { name: "Oui" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(unanswered.getByRole("button", { name: "Non" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });
});
