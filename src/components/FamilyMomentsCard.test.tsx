import { screen } from "@testing-library/react";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { renderWithApp } from "../test/test-utils";
import { FamilyMomentsCard } from "./FamilyMomentsCard";

describe("FamilyMomentsCard", () => {
  it("shows drawn activities and nothing else", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.createTask({ title: "Payer la facture", bucket: "next_action" });
    await repository.createTask({
      title: "Avec les enfants : lire une histoire",
      bucket: "next_action",
      sourceExternalId: "relationship-draw:children:2027-01-05",
    });

    await renderWithApp(<FamilyMomentsCard />, { repository });

    expect(await screen.findByText("Avec les enfants : lire une histoire")).toBeInTheDocument();
    expect(screen.queryByText("Payer la facture")).not.toBeInTheDocument();
  });
});
