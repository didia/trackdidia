import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { defaultAppSettings } from "../../domain/daily-entry";
import {
  dayInput,
  PROJECTS,
  rows,
  rule,
  TEST_DATE,
} from "../../domain/time-allocation/test-fixtures";
import { MemoryRepository } from "../../lib/storage/memory-repository";
import type { loadDay } from "../../lib/time-allocation/service";
import { renderWithApp } from "../../test/test-utils";
import { DayTime } from "./DayTime";

const activity = [
  // A rule the user made: the engine is sure of it.
  ...rows("09:00", 6, "github.com", "atlas pull request"),
  // Nothing points anywhere: left to check.
  ...rows("11:00", 6, "unknown-tool", "untitled"),
];

const load: typeof loadDay = async (repository) => ({
  failedRepos: [],
  input: dayInput({
    rows: activity,
    projects: PROJECTS,
    rules: [rule("domain", "github.com", "p-atlas")],
    entries: await repository.listTimeEntries({ from: TEST_DATE, to: TEST_DATE }),
  }),
});

const open = async (key = "test-key") => {
  const repository = new MemoryRepository();
  await repository.initialize();
  await renderWithApp(<DayTime date={TEST_DATE} load={load} />, {
    repository,
    contextOverrides: { settings: { ...defaultAppSettings(), rescuetimeApiKey: key } },
  });
  return repository;
};

const entries = (repository: MemoryRepository) =>
  repository.listTimeEntries({ from: TEST_DATE, to: TEST_DATE });

describe("DayTime", () => {
  it("stays out of the way without a RescueTime key", async () => {
    await open("");

    expect(screen.queryByText("Temps de la journée")).not.toBeInTheDocument();
  });

  it("confirms only the sure blocks, as one batch that can be undone", async () => {
    const repository = await open();
    const user = userEvent.setup();
    expect(await screen.findByText("Atlas")).toBeInTheDocument();
    expect(await entries(repository)).toEqual([]);

    await user.click(screen.getByRole("button", { name: /Confirmer les blocs sûrs/ }));

    await waitFor(async () => {
      const saved = await entries(repository);
      expect(saved.length).toBeGreaterThan(0);
      expect(saved.every((entry) => entry.projectId === "p-atlas")).toBe(true);
    });
    expect(screen.getByText(/À vérifier/)).toBeInTheDocument();

    await user.click(await screen.findByRole("button", { name: /Annuler/ }));

    await waitFor(async () => expect(await entries(repository)).toEqual([]));
  });
});
