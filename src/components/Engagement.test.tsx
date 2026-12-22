import { screen, waitFor } from "@testing-library/react";
import { Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createEmptyDailyEntry, defaultAppSettings } from "../domain/daily-entry";
import { addDays, getTodayDate } from "../lib/date";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { renderWithApp } from "../test/test-utils";
import { AbsenceReminder, REMINDER_KEY, RepriseRedirect } from "./Engagement";

const notify = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../lib/pomodoro/sound", () => ({ notifyPomodoroCompletion: notify }));

const awayFor = async (days: number) => {
  const repository = new MemoryRepository();
  await repository.initialize();
  await repository.saveDailyEntry({
    ...createEmptyDailyEntry(addDays(getTodayDate(), -days)),
    status: "closed",
  });
  return repository;
};

const Where = () => <p>{useLocation().pathname}</p>;

const render = async (repository: MemoryRepository, loops = true) =>
  renderWithApp(
    <Routes>
      <Route
        path="*"
        element={
          <>
            <RepriseRedirect />
            <AbsenceReminder />
            <Where />
          </>
        }
      />
    </Routes>,
    {
      repository,
      contextOverrides: {
        settings: { ...defaultAppSettings(), assistantLoopsEnabled: loops },
      },
    },
  );

describe("coming back", () => {
  beforeEach(() => {
    notify.mockClear();
    localStorage.clear();
  });

  it("opens the restart screen after an absence, and reminds once", async () => {
    await render(await awayFor(5));

    expect(await screen.findByText("/reprise")).toBeInTheDocument();
    await waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    expect(localStorage.getItem(REMINDER_KEY)).toContain(":3");
  });

  it("does neither with the routines off", async () => {
    await render(await awayFor(5), false);

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByText("/")).toBeInTheDocument();
    expect(notify).not.toHaveBeenCalled();
  });
});
