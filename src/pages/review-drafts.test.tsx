import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it } from "vitest";
import { createAssistantClient } from "../lib/assistant/clients";
import { addDays, getTodayDate, getWeekStartSunday } from "../lib/date";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { renderWithApp } from "../test/test-utils";
import { WeeklyReviewPage } from "./WeeklyReviewPage";

describe("drafts inside the weekly review", () => {
  let repository: MemoryRepository;
  const week = addDays(getWeekStartSunday(getTodayDate()), -7);

  beforeEach(async () => {
    repository = new MemoryRepository();
    await repository.initialize();
    await repository.updateSettings((current) => ({ ...current, assistantLoopsEnabled: true }));
    const { client } = await createAssistantClient(repository, { name: "Loop", preset: "loop" });
    const run = await repository.startAssistantRun({
      clientId: client.id,
      kind: "weekly",
      scopeKey: week,
    });
    await repository.submitAssistantAction({
      clientId: client.id,
      runId: run.id,
      idempotencyKey: "bilan",
      reason: "Préparé",
      request: {
        type: "draft_note",
        target: { review: "weekly", weekStart: week, section: "bilan" },
        text: "Brouillon du bilan",
      },
    });
  });

  it("shows a draft in its step and fills the notes once accepted", async () => {
    const user = userEvent.setup();
    await renderWithApp(
      <Routes>
        <Route path="*" element={<WeeklyReviewPage />} />
      </Routes>,
      { repository, route: `/semaine?date=${week}` },
    );

    const draft = await screen.findByText("Brouillon du bilan", {}, { timeout: 10_000 });
    const card = draft.closest("article") as HTMLElement;
    await user.click(within(card).getByRole("button", { name: "Accepter" }));

    await waitFor(async () =>
      expect((await repository.getWeeklyReview(week))?.notes.bilan).toBe("Brouillon du bilan"),
    );
    await waitFor(() => expect(card).not.toBeInTheDocument());
    expect(await screen.findByDisplayValue("Brouillon du bilan")).toBeInTheDocument();
  });

  it("adds the draft after what you just typed, without replacing it", async () => {
    const user = userEvent.setup();
    await renderWithApp(
      <Routes>
        <Route path="*" element={<WeeklyReviewPage />} />
      </Routes>,
      { repository, route: `/semaine?date=${week}` },
    );
    const card = (await screen.findByText("Brouillon du bilan", {}, { timeout: 10_000 })).closest(
      "article",
    ) as HTMLElement;
    let step = card.parentElement as HTMLElement;
    while (!step.querySelector("textarea")) step = step.parentElement as HTMLElement;
    const field = step.querySelector("textarea") as HTMLTextAreaElement;

    await user.type(field, "Mes mots");
    await user.click(within(card).getByRole("button", { name: "Accepter" }));

    await waitFor(async () =>
      expect((await repository.getWeeklyReview(week))?.notes.bilan).toBe(
        "Mes mots\n\nBrouillon du bilan",
      ),
    );
    await waitFor(() => expect(field.value).toBe("Mes mots\n\nBrouillon du bilan"));
  });
});
