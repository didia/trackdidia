import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { SettingsGroup, SettingsSections } from "./SettingsSections";

describe("SettingsSections", () => {
  it("shows one group at a time and keeps what was typed in the others", async () => {
    render(
      <MemoryRouter>
        <SettingsSections available={["general", "sauvegarde"]}>
          <SettingsGroup id="general">
            <input aria-label="nom" />
          </SettingsGroup>
          <SettingsGroup id="sauvegarde">
            <p>dossier</p>
          </SettingsGroup>
        </SettingsSections>
      </MemoryRouter>,
    );
    expect(screen.getByText("dossier")).not.toBeVisible();
    await userEvent.type(screen.getByLabelText("nom"), "abc");

    await userEvent.click(screen.getByRole("link", { name: "Sauvegarde" }));
    expect(screen.getByText("dossier")).toBeVisible();

    await userEvent.click(screen.getByRole("link", { name: "Général" }));
    expect(screen.getByLabelText("nom")).toHaveValue("abc");
  });
});
