import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { defaultAppSettings } from "../../domain/daily-entry";
import type { AppSettings } from "../../domain/types";
import { addDays, getTodayDate } from "../../lib/date";
import { MemoryRepository } from "../../lib/storage/memory-repository";
import { renderWithApp } from "../../test/test-utils";
import { EveningFinanceCard } from "./EveningFinanceCard";

const soon = addDays(getTodayDate(), 2);

const open = async (financeEnabled: boolean) => {
  const repository = new MemoryRepository();
  await repository.initialize();
  vi.spyOn(repository, "listFinanceRecurringSeries").mockResolvedValue([
    {
      id: "series:1",
      merchantKey: "facture test",
      accountId: "account:1",
      categoryId: null,
      cadence: "monthly",
      expectedAmountMinor: -1_000,
      amountToleranceMinor: 0,
      dayOfMonth: null,
      lastSeenDate: addDays(soon, -30),
      nextExpectedDate: soon,
      occurrenceCount: 3,
      status: "active",
      confirmedByUser: true,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  ]);
  const settings: AppSettings = { ...defaultAppSettings(), financeEnabled };
  await renderWithApp(<EveningFinanceCard />, { repository, contextOverrides: { settings } });
  return repository;
};

describe("EveningFinanceCard", () => {
  it("names a bill due soon and turns it into a task on a tap", async () => {
    const repository = await open(true);

    expect(await screen.findByText(/facture test/)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "En faire une tâche" }));

    await waitFor(async () => {
      expect(await repository.listTasks()).toMatchObject([
        { title: "Payer facture test", bucket: "inbox", deadline: soon },
      ]);
    });
  });

  it("says nothing when finance is off", async () => {
    await open(false);

    await waitFor(() => expect(screen.queryByText("Argent")).not.toBeInTheDocument());
  });
});
