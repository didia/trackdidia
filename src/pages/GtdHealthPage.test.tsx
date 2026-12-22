import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { GtdHealthStrip } from "../components/gtd/GtdHealthStrip";
import { addDays, getTodayDate } from "../lib/date";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { renderWithApp } from "../test/test-utils";
import { GtdHealthPage } from "./GtdHealthPage";

const overdue = async () => {
  const repository = new MemoryRepository();
  await repository.initialize();
  await repository.createTask({
    title: "Payer",
    bucket: "next_action",
    deadline: addDays(getTodayDate(), -2),
  });
  return repository;
};

describe("GtdHealthPage", () => {
  it("shows what to watch, linked to its list, and groups what lacks data", async () => {
    await renderWithApp(<GtdHealthPage />, { repository: await overdue() });

    expect(await screen.findByRole("heading", { name: "Échéances dépassées" })).toBeTruthy();
    const link = screen.getAllByRole("link", { name: "Payer" })[0];
    expect(link.getAttribute("href")).toBe("/next-actions");
    expect(screen.getByText(/Pas assez de données/)).toBeTruthy();
  });

  it("puts one line above a list only when something needs watching", async () => {
    const empty = new MemoryRepository();
    const quiet = await renderWithApp(<GtdHealthStrip revision={0} />, { repository: empty });
    expect(quiet.container.textContent).toBe("");
    quiet.unmount();

    await renderWithApp(<GtdHealthStrip revision={0} />, { repository: await overdue() });

    expect((await screen.findByRole("link", { name: "Voir" })).getAttribute("href")).toBe(
      "/gtd-health",
    );
  });
});
