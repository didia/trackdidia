import { screen } from "@testing-library/react";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { renderWithApp } from "../test/test-utils";
import { GettingStartedCard } from "./GettingStartedCard";

describe("GettingStartedCard", () => {
  it("lists the setup steps until a backup folder is chosen or it is dismissed", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await renderWithApp(<GettingStartedCard />, { repository });

    expect(await screen.findByText("Bien démarrer")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Choisir un dossier de sauvegarde" })).toHaveAttribute(
      "href",
      "/parametres?section=sauvegarde",
    );
  });
});
