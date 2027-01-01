import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { AppContextValue } from "../app/app-context";
import { emptyHealthDailyRecord } from "../domain/health";
import { addDays } from "../lib/date";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { renderWithApp } from "../test/test-utils";
import { WeightPage } from "./WeightPage";

const TODAY = "2026-12-31";

/** Invented weights, one a day, `weights[0]` being today's. */
const render = async (
  weights: number[],
  options: { connection?: Record<string, unknown>; context?: Partial<AppContextValue> } = {},
) => {
  const repository = new MemoryRepository();
  await repository.initialize();
  await repository.upsertHealthDailyRecords(
    weights.map((weightKg, index) => ({
      ...emptyHealthDailyRecord("renpho", addDays(TODAY, -index), "2026-12-31T12:00:00.000Z"),
      weightKg,
    })),
  );
  if (options.connection) {
    await repository.saveHealthConnection({
      ...(await repository.getHealthConnection("renpho")),
      enabled: true,
      connected: true,
      ...options.connection,
    });
  }
  return renderWithApp(<WeightPage />, {
    repository,
    contextOverrides: { calendarDay: TODAY, ...options.context },
  });
};

const figure = (label: string) =>
  screen.getByText(label, { selector: "dt" }).parentElement as HTMLElement;

describe("WeightPage", () => {
  it("points to Settings while there is no weigh-in", async () => {
    await render([]);
    expect(await screen.findByText("Aucune pesée")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ouvrir les paramètres" })).toHaveAttribute(
      "href",
      "/parametres?section=connexions",
    );
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  it("leads with the trend, then the weekly rate and the last weigh-in", async () => {
    // Steadily down 0.1 kg a day to 80: the trend follows the line.
    await render(Array.from({ length: 40 }, (_, index) => 80 + index / 10));
    await screen.findByText("Où j'en suis");
    expect(figure("Tendance")).toHaveTextContent("80,0 kg");
    expect(figure("Dernière pesée")).toHaveTextContent("80,0 kg");
    expect(figure("Rythme")).toHaveTextContent("−0,7 kg par semaine");
    expect(
      screen.getByRole("img", { name: /tendance de 83,9\skg à 80,0\skg/ }),
    ).toBeInTheDocument();
  });

  it("says when there are too few days for a rate", async () => {
    await render([80, 81]);
    await screen.findByText("Où j'en suis");
    expect(figure("Rythme")).toHaveTextContent("Il faut 14 jours de pesées");
  });

  it("narrows the chart and the table to the range, without changing the trend", async () => {
    const { container } = await render(Array.from({ length: 60 }, (_, index) => 80 + index / 10));
    await screen.findByText("Où j'en suis");
    const dots = () => container.querySelectorAll(".weight-chart__dot").length;
    const trend = figure("Tendance").textContent;
    expect(dots()).toBe(60);
    fireEvent.click(screen.getByRole("button", { name: "1 mois" }));
    expect(dots()).toBe(30);
    expect(container.querySelectorAll(".weight-table tbody tr")).toHaveLength(30);
    expect(figure("Tendance").textContent).toBe(trend);
  });

  it("reads each day with the arrow keys", async () => {
    await render([80, 81]);
    const chart = await screen.findByRole("img");
    const readout = () => screen.getByRole("status").textContent?.replace(/\u00a0/g, " ");
    expect(readout()).toContain("pesée 80,0 kg");
    fireEvent.keyDown(chart, { key: "ArrowLeft" });
    expect(readout()).toContain("pesée 81,0 kg, tendance 81,0 kg");
    fireEvent.keyDown(chart, { key: "ArrowRight" });
    expect(readout()).toContain("pesée 80,0 kg");
  });

  it("dates the axis with the year once the range covers two", async () => {
    const { container } = await render(Array<number>(400).fill(80));
    await screen.findByRole("img");
    const labels = () =>
      [...container.querySelectorAll(".weight-chart svg > text")].map((node) => node.textContent);
    expect(labels()).toHaveLength(3);
    expect(labels()[2]).toBe("31 déc.");
    fireEvent.click(screen.getByRole("button", { name: "Tout" }));
    expect(labels()).toHaveLength(3);
    expect(labels()[0]).toBe("27 nov. 2025");
    expect(labels()[2]).toBe("31 déc. 2026");
  });

  it("draws a single weigh-in", async () => {
    const { container } = await render([80]);
    await screen.findByRole("img");
    expect(container.innerHTML).not.toContain("NaN");
  });

  it("syncs RENPHO only, and not once the session has ended", async () => {
    const triggerHealthSync = vi.fn(async () => null);
    const first = await render([80], { connection: {}, context: { triggerHealthSync } });
    fireEvent.click(await screen.findByRole("button", { name: "Synchroniser" }));
    expect(triggerHealthSync).toHaveBeenCalledWith({ force: true, sources: ["renpho"] });
    first.unmount();

    await render([80], { connection: { needsReconnect: true }, context: { triggerHealthSync } });
    expect(await screen.findByText(/La connexion RENPHO a expiré/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ouvrir les paramètres" })).toHaveAttribute(
      "href",
      "/parametres?section=connexions",
    );
    expect(screen.getByRole("button", { name: "Synchroniser" })).toBeDisabled();
  });

  it("offers a retry when the weigh-ins cannot be read", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    vi.spyOn(repository, "listHealthDailyRecords").mockRejectedValueOnce(new Error("boom"));
    await renderWithApp(<WeightPage />, { repository, contextOverrides: { calendarDay: TODAY } });
    const alert = await screen.findByRole("alert");
    expect(alert).not.toHaveTextContent("boom");
    fireEvent.click(within(alert).getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(screen.getByText("Aucune pesée")).toBeInTheDocument());
  });
});
