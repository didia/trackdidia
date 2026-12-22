import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type PropsWithChildren } from "react";
import { AppContext, useAppContext } from "../app/app-context";
import { createEmptyDailyEntry, defaultAppSettings } from "../domain/daily-entry";
import type { HealthDailyRecord } from "../domain/health";
import { addDays, getTodayDate } from "../lib/date";
import { makeRecord } from "../lib/health-sync/test-helpers";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { renderWithApp } from "../test/test-utils";
import { EveningClosurePage } from "./EveningClosurePage";
import { HistoryPage } from "./HistoryPage";
import { MorningRoutinePage } from "./MorningRoutinePage";
import { WeeklyReviewPage } from "./WeeklyReviewPage";

const today = getTodayDate();

const repositoryWith = async (records: HealthDailyRecord[]) => {
  const repository = new MemoryRepository();
  await repository.initialize();
  await repository.upsertHealthDailyRecords(records);
  return repository;
};

/** Re-provides the app context with a `healthRevision` the test can bump, like a sync would. */
const createHealthRevisionHarness = () => {
  let bump: () => void = () => undefined;
  const WithHealthRevision = ({ children }: PropsWithChildren) => {
    const context = useAppContext();
    const [healthRevision, setHealthRevision] = useState(0);
    bump = () => setHealthRevision((current) => current + 1);
    return (
      <AppContext.Provider value={{ ...context, healthRevision }}>{children}</AppContext.Provider>
    );
  };
  return { WithHealthRevision, notify: () => act(() => bump()) };
};

const steps = () => screen.getByRole("spinbutton", { name: /^marche/i });

describe("health suggestions on the daily screens", () => {
  it("shows the suggested value, its source and the disagreement in words", async () => {
    const repository = await repositoryWith([
      makeRecord("google_health", today, { steps: 9000 }),
      makeRecord("oura", today, { steps: 4000 }),
    ]);

    await renderWithApp(<EveningClosurePage />, { repository });

    expect(await screen.findByTestId("fact-marche")).toHaveTextContent("9000");
    expect(
      screen.getByText(/Source : Google Health\. Désaccord entre les sources\./),
    ).toBeVisible();
  });

  it("drops the provenance once an explicit value is typed", async () => {
    const user = userEvent.setup();
    const repository = await repositoryWith([makeRecord("oura", today, { steps: 4000 })]);

    await renderWithApp(<EveningClosurePage />, { repository });

    await screen.findByText(/Source : Oura/);
    await user.click(screen.getByRole("button", { name: /corriger marche/i }));
    await user.type(steps(), "1200");
    expect(steps()).toHaveValue(1200);
    expect(screen.queryByText(/Source : Oura/)).not.toBeInTheDocument();
    await waitFor(async () => {
      expect((await repository.getDailyEntry(today))?.metrics.marche).toBe(1200);
    });
  });

  it("shows nothing new without health data", async () => {
    await renderWithApp(<EveningClosurePage />, { repository: await repositoryWith([]) });

    await screen.findByRole("spinbutton", { name: /^marche/i });
    expect(steps()).not.toHaveAttribute("placeholder");
    expect(screen.queryByText(/Source :/)).not.toBeInTheDocument();
  });

  it("offers the sleep score on the morning screen", async () => {
    const repository = await repositoryWith([makeRecord("oura", today, { sleepScore: 82 })]);

    // Yesterday's catch-up card has its own copy of the field; mark it done.
    await renderWithApp(<MorningRoutinePage />, {
      repository,
      contextOverrides: {
        settings: { ...defaultAppSettings(), previousDayReviewDoneDate: addDays(today, -1) },
      },
    });

    expect(await screen.findByTestId("fact-qualiteSommeil")).toHaveTextContent("82");
    expect(screen.getByText(/Source : Oura/)).toBeInTheDocument();
  });

  it("covers a history day with no entry and keeps unsaved edits across a health sync", async () => {
    const user = userEvent.setup();
    const past = addDays(today, -3);
    const repository = await repositoryWith([makeRecord("oura", past, { steps: 4000 })]);
    await repository.saveDailyEntry(createEmptyDailyEntry(addDays(today, -10)));
    const { WithHealthRevision, notify } = createHealthRevisionHarness();

    await renderWithApp(
      <WithHealthRevision>
        <HistoryPage />
      </WithHealthRevision>,
      { repository, route: `/historique?date=${past}` },
    );

    await screen.findByText(/Source : Oura/);
    expect(screen.getByTestId("fact-marche")).toHaveTextContent("4000");
    await user.type(screen.getByRole("spinbutton", { name: /^pushups/i }), "15");

    await repository.upsertHealthDailyRecords([
      makeRecord("oura", past, { steps: 5000, fetchedAt: "2026-01-01T00:00:00.000Z" }),
    ]);
    notify();

    await waitFor(() => expect(screen.getByTestId("fact-marche")).toHaveTextContent("5000"));
    expect(screen.getByRole("spinbutton", { name: /^pushups/i })).toHaveValue(15);
  });

  it("picks up data a sync stores while the daily screen is open", async () => {
    const repository = await repositoryWith([]);
    const { WithHealthRevision, notify } = createHealthRevisionHarness();
    await renderWithApp(
      <WithHealthRevision>
        <EveningClosurePage />
      </WithHealthRevision>,
      { repository },
    );
    await screen.findByRole("spinbutton", { name: /^marche/i });

    await repository.upsertHealthDailyRecords([makeRecord("oura", today, { steps: 4321 })]);
    notify();

    await waitFor(() => expect(screen.getByTestId("fact-marche")).toHaveTextContent("4321"));
    expect(screen.getByText(/Source : Oura/)).toBeInTheDocument();
  });

  it("recomputes the weekly review aggregates after a sync", async () => {
    const repository = await repositoryWith([]);
    const { WithHealthRevision, notify } = createHealthRevisionHarness();
    await renderWithApp(
      <WithHealthRevision>
        <WeeklyReviewPage />
      </WithHealthRevision>,
      { repository, route: `/semaine?date=${today}` },
    );
    await screen.findByRole("rowheader", { name: "Activité physique" });
    expect(screen.queryByText("400 kcal")).not.toBeInTheDocument();

    await repository.upsertHealthDailyRecords([
      makeRecord("google_health", today, { totalCalories: 2800 }),
    ]);
    notify();

    expect(await screen.findByText("400 kcal")).toBeInTheDocument();
  });
});
