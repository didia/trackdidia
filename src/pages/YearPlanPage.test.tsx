import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { defaultAppSettings } from "../domain/settings";
import type { AppSettings } from "../domain/types";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { renderWithApp } from "../test/test-utils";
import { YearPlanPage } from "./YearPlanPage";

const file = (content: unknown) =>
  Object.assign(new File([], "plan.json"), { text: async () => JSON.stringify(content) });
const content = {
  format: "trackdidia-year-plan",
  version: 1,
  year: 2027,
  principles: { hidden: ["ecriture"] },
  plan: {
    mission: "Tenir parole",
    commitments: [{ id: "a", label: "Prier", keys: ["priereDuSoir"] }],
    budget: [{ id: "job", label: "Emploi", hours: 40, kind: "work" }],
  },
  goals: [
    { id: "annual-goal:x", title: "But", measurementType: "binary", dimension: "intellectuelle" },
    { id: "annual-goal:y", title: "Déjà là", measurementType: "binary", dimension: "physique" },
  ],
  weeks: [
    { weekStartDate: "2027-01-03", lineId: "job", plannedHours: 20 },
    { weekStartDate: "2027-01-10", lineId: "job", plannedHours: 20 },
  ],
};

let repository: MemoryRepository;
const open = async (settings: AppSettings = defaultAppSettings()) => {
  await renderWithApp(<YearPlanPage />, {
    repository,
    contextOverrides: { settings, calendarDay: "2026-12-31" },
  });
  return settings;
};
const choose = (chosen: File) =>
  fireEvent.change(screen.getByLabelText("Fichier du plan"), { target: { files: [chosen] } });

describe("YearPlanPage", () => {
  beforeEach(async () => {
    repository = new MemoryRepository();
    await repository.initialize();
  });

  it("writes nothing before you confirm, then keeps what was already there", async () => {
    const [, existing] = content.goals;
    const { createEmptyAnnualGoal } = await import("../domain/annual-goals");
    await repository.saveAnnualGoal(
      createEmptyAnnualGoal({ id: existing.id, title: "Mon texte", dimension: "physique" }),
    );
    await repository.patchWeeklyCommitment("2027-01-03", "job", {
      plannedHours: 35,
      actualHours: 30,
      promisedResult: "Le mien",
      done: true,
    });
    await open();
    choose(file(content));
    expect(await screen.findByText(/Objectifs annuels à créer : But$/)).toBeInTheDocument();
    expect(screen.getByText("1 ligne de semaine à préparer.")).toBeInTheDocument();
    expect(await repository.listAnnualGoals()).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Importer le plan" }));
    expect(await screen.findByText("Plan importé.")).toBeInTheDocument();
    const settings = await repository.getSettings();
    expect(settings.yearPlans["2027"].mission).toBe("Tenir parole");
    expect(settings.yearLists["2027"].principles.hidden).toEqual(["ecriture"]);
    expect((await repository.listAnnualGoals()).map(({ title }) => title).sort()).toEqual([
      "But",
      "Mon texte",
    ]);
    expect(await repository.listWeeklyCommitments("2027-01-03")).toMatchObject([
      { plannedHours: 35, promisedResult: "Le mien", done: true },
    ]);
    expect(await repository.listWeeklyCommitments("2027-01-10")).toMatchObject([
      { plannedHours: 20 },
    ]);
  });

  it("writes over nothing saved between the preview and the import", async () => {
    await open();
    choose(file(content));
    await screen.findByRole("button", { name: "Importer le plan" });
    await repository.patchWeeklyCommitment("2027-01-03", "job", { actualHours: 30, done: true });
    const { createEmptyAnnualGoal } = await import("../domain/annual-goals");
    await repository.saveAnnualGoal(
      createEmptyAnnualGoal({ id: "annual-goal:x", title: "Écrit depuis", dimension: "physique" }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Importer le plan" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "2 éléments existaient déjà et n'ont pas été modifiés.",
    );
    expect(await repository.listWeeklyCommitments("2027-01-03")).toMatchObject([
      { actualHours: 30, done: true },
    ]);
    expect((await repository.listAnnualGoals()).map(({ title }) => title)).toContain(
      "Écrit depuis",
    );
  });

  it("keeps every year with a plan in the picker", async () => {
    await open();
    choose(file({ ...content, year: 2029, goals: [], weeks: [] }));
    fireEvent.click(await screen.findByRole("button", { name: "Importer le plan" }));
    await screen.findByText("Plan importé.");
    expect(screen.getByRole("option", { name: "2029" })).toBeInTheDocument();
  });

  it("imports the file chosen last, however slow the one before", async () => {
    await open();
    let finish: (text: string) => void = () => undefined;
    const slow = Object.assign(new File([], "a.json"), {
      text: () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    });
    choose(slow);
    choose(file({ ...content, plan: { ...content.plan, mission: "Le second" } }));
    await screen.findByRole("button", { name: "Importer le plan" });
    await act(async () => finish(JSON.stringify(content)));
    fireEvent.click(screen.getByRole("button", { name: "Importer le plan" }));
    await screen.findByText("Plan importé.");
    expect((await repository.getSettings()).yearPlans["2027"].mission).toBe("Le second");
  });

  it("says why a file is refused", async () => {
    await open();
    choose(file({ ...content, version: 9 }));
    expect(await screen.findByRole("alert")).toHaveTextContent("pas un plan d'année");
    expect(screen.queryByRole("button", { name: "Importer le plan" })).not.toBeInTheDocument();
  });

  it("changes one number without touching the rest", async () => {
    const { normalizeYearPlan } = await import("../domain/commitments");
    const settings = {
      ...defaultAppSettings(),
      yearPlans: { "2027": normalizeYearPlan(content.plan) },
    };
    await repository.updateSettings(() => settings);
    await open(settings);
    // Opens on the coming year when only it has a plan.
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Plan de 2027");
    const january = screen.getByLabelText("Engagements tenus (%), janv.");
    fireEvent.change(january, { target: { value: "65" } });
    fireEvent.blur(january);
    fireEvent.click(screen.getByLabelText("Confirmé : Emploi"));
    await waitFor(async () => {
      const plan = (await repository.getSettings()).yearPlans["2027"];
      expect(plan.adherenceTargets[0]).toBe(65);
      expect(plan.budget[0]).toMatchObject({ hours: 40, confirmed: true });
      expect(plan.mission).toBe("Tenir parole");
    });
  });
});
