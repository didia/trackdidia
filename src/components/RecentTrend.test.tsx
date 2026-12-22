import { screen } from "@testing-library/react";
import { createEmptyDailyEntry } from "../domain/daily-entry";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { renderWithApp } from "../test/test-utils";
import { MetricGrid } from "./MetricGrid";
import { PrincipleChecklist } from "./PrincipleChecklist";

describe("14-day trends", () => {
  it("sit next to each principle and metric, including the answer on screen", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const past = createEmptyDailyEntry("2026-12-20");
    past.principleChecks.ecriture = false;
    past.metrics.pushups = 10;
    await repository.saveDailyEntry(past);
    const entry = createEmptyDailyEntry("2026-12-22");
    entry.principleChecks.ecriture = true;
    entry.metrics.pushups = 30;

    await renderWithApp(
      <>
        <PrincipleChecklist entry={entry} keys={["ecriture"]} onChange={() => undefined} />
        <MetricGrid entry={entry} keys={["pushups"]} onChange={() => undefined} />
      </>,
      { repository },
    );

    expect(
      await screen.findByRole("img", { name: "Tenu 1 fois sur 2 réponses en 14 jours" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Moyenne sur 14 jours : 20" })).toBeInTheDocument();
  });
});
