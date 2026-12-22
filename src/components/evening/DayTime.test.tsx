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
  // Mostly sure, but the end is another tool between two rule hits: not all of it is certain.
  ...rows("14:00", 6, "github.com", "atlas pull request"),
  ...rows("14:30", 2, "unknown-tool", "untitled"),
  ...rows("14:40", 4, "github.com", "atlas pull request"),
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

  it("keeps the undo and offers to retry when the activity cannot be read again", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    let broken = false;
    await renderWithApp(
      <DayTime
        date={TEST_DATE}
        load={async (...args) => {
          if (broken) throw new Error("offline");
          return load(...args);
        }}
      />,
      {
        repository,
        contextOverrides: {
          settings: { ...defaultAppSettings(), rescuetimeApiKey: "test-key" },
        },
      },
    );
    const user = userEvent.setup();
    const confirm = await screen.findByRole("button", { name: /Confirmer les blocs sûrs/ });

    broken = true;
    await user.click(confirm);

    expect(await screen.findByRole("button", { name: "Réessayer" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Annuler/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Confirmer/ })).not.toBeInTheDocument();

    broken = false;
    await user.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(await screen.findByText("Atlas")).toBeInTheDocument();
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
    // The block with a guess inside stays for the time page.
    expect(await entries(repository)).toHaveLength(1);
    expect(screen.getByText(/Proposé sans être sûr/)).toBeInTheDocument();
    expect(screen.getByText(/À vérifier/)).toBeInTheDocument();

    await user.click(await screen.findByRole("button", { name: /Annuler/ }));

    await waitFor(async () => expect(await entries(repository)).toEqual([]));
  });
});
