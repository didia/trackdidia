import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { defaultAppSettings } from "../domain/settings";
import type { WeightMilestonePlan } from "../domain/weight-milestones";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { renderWithApp } from "../test/test-utils";
import { WeightMilestonesCard } from "./WeightMilestonesCard";
import { WeightRewardsCard } from "./WeightRewardsCard";

const TODAY = "2026-12-31";
const plan: WeightMilestonePlan = {
  startKg: 80,
  targetKg: 70,
  count: 20,
  startedOn: "2026-12-01",
  rewards: ["Glace", "Biscuits"],
  unlocked: [{ weightKg: 79.5, reachedOn: "2026-12-20", reward: "Glace", claimedOn: null }],
};

const render = async (
  weightMilestones: WeightMilestonePlan | null,
  { trendKg = 79.4, today = false } = {},
) => {
  const repository = new MemoryRepository();
  await repository.initialize();
  await repository.updateSettings((current) => ({ ...current, weightMilestones }));
  const latest = { date: TODAY, weightKg: trendKg, trendKg, reachDays: 0, weeklyChangeKg: null };
  await renderWithApp(today ? <WeightRewardsCard /> : <WeightMilestonesCard latest={latest} />, {
    repository,
    contextOverrides: {
      calendarDay: TODAY,
      settings: { ...defaultAppSettings(), weightMilestones },
    },
  });
  return async () => (await repository.getSettings()).weightMilestones;
};

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("WeightMilestonesCard", () => {
  it("sets an objective in 20 milestones from the current trend", async () => {
    const stored = await render(null, { trendKg: 80.04 });
    fireEvent.click(screen.getByRole("button", { name: "Définir mon objectif" }));
    expect(screen.getByLabelText("Poids de départ (kg)")).toHaveValue("80");
    expect(screen.getByLabelText("Nombre de jalons")).toHaveValue("20");
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    expect(screen.getByRole("alert")).toHaveTextContent("un objectif valides");

    type("Objectif (kg)", "69,5");
    expect(screen.getByText(/Un jalon tous les 0,53/)).toBeInTheDocument();
    type("Objectif (kg)", "70");
    type("Récompenses, une par ligne", "Glace\nBiscuits");
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(async () =>
      expect(await stored()).toEqual({ ...plan, startedOn: TODAY, unlocked: [] }),
    );
  });

  it("shows the next milestone, its reward and the history", async () => {
    await render(plan);
    expect(screen.getByText("Prochain jalon").parentElement).toHaveTextContent(/79\skg.*0,4\skg/);
    expect(screen.getByText("1 sur 20")).toBeInTheDocument();
    const rows = screen.getAllByRole("row", { hidden: true });
    expect(rows).toHaveLength(21);
    expect(rows[1]).toHaveTextContent("Débloquée le 20 déc. 2026");
    expect(rows[2]).toHaveTextContent("Biscuits");
    expect(rows[2]).toHaveTextContent("À venir");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("never shows nothing left before a milestone that is not reached", async () => {
    // Milestones every 0.25 kg: the next one is 79.25, and 79.26 displays as 79.3.
    await render({ ...plan, count: 40 }, { trendKg: 79.26 });
    expect(screen.getByText(/encore 0,05/)).toBeInTheDocument();
  });

  it("says that a milestone just touched still has to be confirmed", async () => {
    await render(plan, { trendKg: 78.9 });
    expect(screen.getByRole("status")).toHaveTextContent("3 jours avant et 3 jours après");
  });

  it("marks a reward as enjoyed", async () => {
    const stored = await render(plan);
    fireEvent.click(screen.getByRole("button", { name: /J'en ai profité : Glace/ }));
    await waitFor(async () => expect((await stored())?.unlocked[0].claimedOn).toBe(TODAY));
  });

  it("asks before deleting the objective", async () => {
    const stored = await render(plan);
    fireEvent.click(screen.getByRole("button", { name: "Modifier" }));
    fireEvent.click(screen.getByRole("button", { name: "Supprimer l'objectif" }));
    expect(await stored()).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Oui, supprimer" }));
    await waitFor(async () => expect(await stored()).toBeNull());
  });
});

describe("WeightRewardsCard", () => {
  it("shows on Today only while a reward waits", async () => {
    await render(plan, { today: true });
    expect(screen.getByRole("heading", { name: "Récompenses débloquées" })).toBeInTheDocument();
    expect(screen.getByText("Glace")).toBeInTheDocument();
  });

  it("stays away once every reward is enjoyed", async () => {
    await render(
      { ...plan, unlocked: [{ ...plan.unlocked[0], claimedOn: TODAY }] },
      { today: true },
    );
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
  });
});
