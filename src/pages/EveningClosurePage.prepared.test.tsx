import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { createEmptyDailyEntry, defaultAppSettings } from "../domain/daily-entry";
import type { AppSettings, Task } from "../domain/types";
import { addDays, getTodayDate } from "../lib/date";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { renderWithApp } from "../test/test-utils";
import { EveningClosurePage } from "./EveningClosurePage";

const today = getTodayDate();
const stamp = new Date().toISOString();

const task = (id: string, title: string, overrides: Partial<Task> = {}): Task => ({
  id,
  title,
  notes: "",
  status: "active",
  bucket: "next_action",
  contextIds: [],
  projectId: null,
  parentTaskId: null,
  scheduledFor: null,
  deadline: null,
  recurringTemplateId: null,
  recurrenceDueDate: null,
  isRecurringInstance: false,
  completedAt: null,
  recurrenceGroupId: null,
  pendingPastRecurrences: 0,
  plannedOrder: null,
  source: "manual",
  sourceExternalId: null,
  sourceUrl: null,
  createdAt: stamp,
  updatedAt: stamp,
  ...overrides,
});

const open = async (loops: boolean) => {
  const repository = new MemoryRepository();
  await repository.initialize();
  await repository.saveTask(task("task:late", "Dossier en retard", { deadline: "2020-01-01" }));
  const settings: AppSettings = { ...defaultAppSettings(), assistantLoopsEnabled: loops };
  await renderWithApp(<EveningClosurePage />, {
    repository,
    route: "/fermeture-soir",
    contextOverrides: { settings },
  });
  await screen.findByRole("button", { name: "Clôturer la journée" });
  return repository;
};

describe("EveningClosurePage, prepared", () => {
  it("keeps the usual page while the routines are off", async () => {
    await open(false);

    expect(screen.getByText("Métriques du jour")).toBeInTheDocument();
    expect(screen.queryByText("Ce qu'on sait déjà")).not.toBeInTheDocument();
  });

  it("opens on what is known, what is missing and what stays open", async () => {
    await open(true);

    expect(await screen.findByText("Ce qu'on sait déjà")).toBeInTheDocument();
    expect(screen.getByText("Ce qui manque")).toBeInTheDocument();
    expect(await screen.findByText("Dossier en retard")).toBeInTheDocument();
    expect(screen.queryByText("Métriques du jour")).not.toBeInTheDocument();
  });

  it("writes tomorrow's focus only on a tap", async () => {
    const repository = await open(true);
    const offer = await screen.findByRole("button", {
      name: "Reprendre ce qui est en retard : Dossier en retard",
    });
    expect((await repository.getDailyEntry(today))?.tomorrowFocus ?? "").toBe("");

    await userEvent.setup().click(offer);

    await waitFor(async () => {
      expect((await repository.getDailyEntry(today))?.tomorrowFocus).toBe("Dossier en retard");
    });
    expect(screen.getByDisplayValue("Dossier en retard")).toBeInTheDocument();
  });

  it("suggests an answer with its reason and stores nothing until the tap", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveTask(
      task("task:priority", "Priorité", { status: "completed", completedAt: stamp }),
    );
    const settings: AppSettings = {
      ...defaultAppSettings(),
      assistantLoopsEnabled: true,
      todayPriorities: { date: today, taskIds: ["task:priority"] },
    };
    await renderWithApp(<EveningClosurePage />, {
      repository,
      route: "/fermeture-soir",
      contextOverrides: { settings },
    });

    expect(await screen.findByText(/Priorités terminées : 1 sur 1/)).toBeInTheDocument();
    expect(
      (await repository.getDailyEntry(today))?.principleChecks.objectifsAtteints ?? null,
    ).toBeNull();

    const group = screen.getByRole("group", { name: "Objectifs atteints" });
    await userEvent.setup().click(within(group).getByRole("button", { name: "Oui" }));

    await waitFor(async () => {
      expect((await repository.getDailyEntry(today))?.principleChecks.objectifsAtteints).toBe(true);
    });
  });

  it("asks for one line after days of work without closing one", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveDailyEntry({
      ...createEmptyDailyEntry(addDays(today, -4)),
      status: "closed",
    });
    const done = await repository.createTask({ title: "Faite", bucket: "next_action" });
    await repository.completeTask(done.id);
    await renderWithApp(<EveningClosurePage />, {
      repository,
      route: "/fermeture-soir",
      contextOverrides: { settings: { ...defaultAppSettings(), assistantLoopsEnabled: true } },
    });
    const user = userEvent.setup();

    expect(await screen.findByText("Un mot sur la journée ?")).toBeInTheDocument();
    expect(screen.queryByText("Ce qui manque")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Voir toute la page" }));
    expect(await screen.findByText("Ce qui manque")).toBeInTheDocument();
  });
});
