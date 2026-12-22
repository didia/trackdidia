import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { renderWithApp } from "../test/test-utils";
import { SettingsPage } from "./SettingsPage";

describe("SettingsPage unsaved marker", () => {
  it("appears only while a field differs from what is stored", async () => {
    await renderWithApp(<SettingsPage />);
    const key = await screen.findByLabelText(/clé api rescuetime/i);
    expect(screen.queryByText("Non enregistré")).not.toBeInTheDocument();

    await userEvent.type(key, "x");
    expect(screen.getByText("Non enregistré")).toBeInTheDocument();

    await userEvent.clear(key);
    expect(screen.queryByText("Non enregistré")).not.toBeInTheDocument();
  });
});
