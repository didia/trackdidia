import { fireEvent, screen, waitFor } from "@testing-library/react";
import { buildIsoFromLocalDateAndTime, getTodayDate, toLocalDateInputValue } from "../lib/date";
import { addDays } from "../lib/date";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { renderWithApp } from "../test/test-utils";
import { ScheduledPage } from "./ScheduledPage";

describe("ScheduledPage planned-bucket exclusion", () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  it("shows a Scheduled task with scheduledFor but excludes Planned tasks from every group", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();

    const today = getTodayDate();
    const tomorrow = addDays(today, 1);
    const projectId = "project:scheduled-exclusion";
    await repository.saveProject({
      id: projectId,
      title: "Projet",
      status: "active",
      statusChangedAt: `${today}T00:00:00.000Z`,
      notes: "",
      contextIds: [],
      source: "manual",
      sourceExternalId: null,
      createdAt: `${today}T00:00:00.000Z`,
      updatedAt: `${today}T00:00:00.000Z`,
    });
    // Block auto-promotion so the Planned fixtures below stay Planned.
    await repository.createTask({
      title: "Bloqueur next action",
      bucket: "next_action",
      projectId,
    });

    await repository.createTask({
      title: "Tache vraiment planifiee (bucket scheduled)",
      bucket: "scheduled",
      scheduledFor: `${tomorrow}T12:00:00`,
    });

    await repository.createTask({
      title: "Tache projet avec date reutilisee",
      bucket: "planned",
      projectId,
      scheduledFor: `${today}T09:00:00.000Z`,
    });

    await repository.createTask({
      title: "Tache projet avec deadline correspondante",
      bucket: "planned",
      projectId,
      deadline: today,
    });

    await renderWithApp(<ScheduledPage />, { repository });

    fireEvent.click(screen.getByRole("button", { name: "Jour" }));
    fireEvent.change(screen.getByDisplayValue(today), { target: { value: tomorrow } });

    await waitFor(() => {
      expect(screen.getByText("Tache vraiment planifiee (bucket scheduled)")).toBeInTheDocument();
    });

    expect(screen.queryByText("Tache projet avec date reutilisee")).not.toBeInTheDocument();
    expect(screen.queryByText("Tache projet avec deadline correspondante")).not.toBeInTheDocument();
  });

  it("groups a locally entered evening time on the local calendar date when the ISO instant is the next UTC day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 8, 7, 12, 0, 0));

    const repository = new MemoryRepository();
    await repository.initialize();
    const localDate = "2026-09-08";
    const iso = buildIsoFromLocalDateAndTime(localDate, "21:00");
    expect(iso).toBe("2026-09-09T01:00:00.000Z");
    expect(toLocalDateInputValue(iso)).toBe(localDate);

    await repository.createTask({
      title: "Soiree locale",
      bucket: "scheduled",
      scheduledFor: iso,
    });

    await renderWithApp(<ScheduledPage />, { repository });

    fireEvent.click(screen.getByRole("button", { name: "Jour" }));
    fireEvent.change(screen.getByDisplayValue("2026-09-07"), { target: { value: localDate } });

    await waitFor(() => {
      expect(screen.getByText("Soiree locale")).toBeInTheDocument();
    });

    fireEvent.change(screen.getByDisplayValue(localDate), { target: { value: "2026-09-09" } });

    await waitFor(() => {
      expect(screen.queryByText("Soiree locale")).not.toBeInTheDocument();
    });
  });
});

describe("ScheduledPage upcoming view", () => {
  it("opens on what is coming, skipping empty days and past or promoted work", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const today = getTodayDate();
    await repository.createTask({
      title: "Dans trois jours",
      bucket: "scheduled",
      scheduledFor: `${addDays(today, 3)}T10:00:00`,
    });
    await repository.createTask({
      title: "Echeance dans une semaine",
      bucket: "scheduled",
      scheduledFor: `${addDays(today, 40)}T10:00:00`,
      deadline: addDays(today, 7),
    });
    await repository.createTask({
      title: "Hors horizon",
      bucket: "scheduled",
      scheduledFor: `${addDays(today, 60)}T10:00:00`,
    });

    await renderWithApp(<ScheduledPage />, { repository });

    expect(await screen.findByText("Dans trois jours")).toBeInTheDocument();
    expect(screen.getByText("Echeance dans une semaine")).toBeInTheDocument();
    expect(screen.queryByText("Hors horizon")).not.toBeInTheDocument();
    // Only the two days that have something are shown, in date order.
    expect(document.querySelectorAll(".schedule-day-group")).toHaveLength(2);
    // The date picker belongs to the day and week views.
    expect(screen.queryByLabelText("Date")).not.toBeInTheDocument();
  });

  it("explains an empty horizon instead of showing an empty day", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();

    await renderWithApp(<ScheduledPage />, { repository });

    expect(
      await screen.findByText(/rien de prévu dans les 30 prochains jours/i),
    ).toBeInTheDocument();
  });
});

describe("ScheduledPage week calendar", () => {
  it("shows seven days and moves a task to the day it is dropped on", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 8, 7, 12, 0, 0));
    const repository = new MemoryRepository();
    await repository.initialize();
    const task = await repository.createTask({
      title: "Deplacer",
      bucket: "scheduled",
      scheduledFor: buildIsoFromLocalDateAndTime("2026-09-09", "14:30") as string,
    });

    await renderWithApp(<ScheduledPage />, { repository });
    fireEvent.click(screen.getByRole("button", { name: "Semaine" }));

    const item = await screen.findByRole("button", { name: /Deplacer/ });
    expect(document.querySelectorAll(".week-calendar__day")).toHaveLength(7);
    const target = document.querySelectorAll(".week-calendar__day")[4];
    fireEvent.dragStart(item);
    fireEvent.dragOver(target);
    fireEvent.drop(target);

    await waitFor(async () => {
      const saved = (await repository.listTasks()).find((entry) => entry.id === task.id);
      expect(toLocalDateInputValue(saved?.scheduledFor ?? null)).toBe("2026-09-10");
      expect(new Date(saved?.scheduledFor ?? "").getHours()).toBe(14);
    });
    vi.useRealTimers();
  });
});
