import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { MemoryRepository } from "../../lib/storage/memory-repository";
import { renderWithApp } from "../../test/test-utils";
import { TimeAllocationSection } from "./TimeAllocationSection";

const render = async (deviceProfile: "personal" | "work" = "personal") => {
  const repository = new MemoryRepository();
  await renderWithApp(<TimeAllocationSection />, {
    repository,
    contextOverrides: { deviceProfile },
  });
  return { repository, user: userEvent.setup() };
};

const save = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole("button", { name: "Enregistrer le suivi du temps" }));

describe("TimeAllocationSection", () => {
  it("saves the settings, with the AI opt-in off by default", async () => {
    const { repository, user } = await render();
    expect(screen.getByRole("checkbox")).not.toBeChecked();

    await user.type(screen.getByLabelText("Chemin absolu d'un dépôt"), "/work/atlas-app");
    await user.click(screen.getByRole("button", { name: "Ajouter" }));
    await user.clear(screen.getByLabelText("Conserver les titres de fenêtres, en jours"));
    await user.type(screen.getByLabelText("Conserver les titres de fenêtres, en jours"), "0");
    await save(user);

    expect(await screen.findByText("Réglages du suivi du temps enregistrés.")).toBeInTheDocument();
    await expect(repository.getSettings()).resolves.toMatchObject({
      timeAllocationGitRepos: ["/work/atlas-app"],
      timeAllocationEvidenceRetentionDays: 0,
      timeAllocationRecentDays: 7,
      timeAllocationAiEnabled: false,
    });
  });

  it("rejects an unknown time zone without saving", async () => {
    const { repository, user } = await render();
    await user.clear(screen.getByLabelText("Fuseau horaire du compte RescueTime"));
    await user.type(screen.getByLabelText("Fuseau horaire du compte RescueTime"), "Nowhere/City");
    await save(user);
    expect(await screen.findByText(/Fuseau horaire inconnu/)).toBeInTheDocument();
    await expect(repository.getSettings()).resolves.toMatchObject({
      timeAllocationTimeZone: "America/Toronto",
    });
  });

  it("offers the key field only where the RescueTime section is hidden", async () => {
    await render("work");
    expect(screen.getByLabelText("Clé API RescueTime de ce poste de travail")).toHaveAttribute(
      "type",
      "password",
    );
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });
});
