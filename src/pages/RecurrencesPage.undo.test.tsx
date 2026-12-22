import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ToastProvider, UNDO_WINDOW_MS } from "../app/toast";
import { createRecurringTemplate } from "../lib/recurring/engine";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { renderWithApp } from "../test/test-utils";
import { RecurrencesPage } from "./RecurrencesPage";

describe("RecurrencesPage stopping a series", () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => vi.useRealTimers());

  const setup = async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveRecurringTaskTemplate(
      createRecurringTemplate({
        id: "recurring-template:1",
        title: "Reviewer la semaine",
        ruleType: "daily",
        startDate: "2026-01-01",
        targetBucket: "next_action",
      }),
    );
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await renderWithApp(
      <ToastProvider>
        <RecurrencesPage />
      </ToastProvider>,
      { repository },
    );
    await screen.findByText("Reviewer la semaine");
    await user.click(screen.getByRole("button", { name: "Arrêter la série" }));
    return { repository, user };
  };

  it("hides the series and stops it only after the undo window", async () => {
    const { repository } = await setup();

    expect(screen.queryByText("Reviewer la semaine", { selector: "strong, h3" })).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Série arrêtée : Reviewer la semaine");
    expect((await repository.listRecurringTaskTemplates())[0].status).toBe("active");

    await act(async () => {
      vi.advanceTimersByTime(UNDO_WINDOW_MS + 10);
    });
    await waitFor(async () =>
      expect((await repository.listRecurringTaskTemplates())[0].status).toBe("cancelled"),
    );
  });

  it("keeps the series running when undone", async () => {
    const { repository, user } = await setup();

    await user.click(screen.getByRole("button", { name: "Annuler" }));
    await act(async () => {
      vi.advanceTimersByTime(UNDO_WINDOW_MS + 10);
    });

    expect(await screen.findByText("Reviewer la semaine")).toBeInTheDocument();
    expect((await repository.listRecurringTaskTemplates())[0].status).toBe("active");
  });
});
