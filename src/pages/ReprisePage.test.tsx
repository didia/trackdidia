import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { getTodayDate } from "../lib/date";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { renderWithApp } from "../test/test-utils";
import { ReprisePage } from "./ReprisePage";

describe("ReprisePage", () => {
  it("keeps what matters, sets the rest aside with an undo, and restarts today", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const keep = await repository.createTask({ title: "À garder", bucket: "next_action" });
    const drop = await repository.createTask({ title: "À laisser", bucket: "next_action" });
    await renderWithApp(<ReprisePage />, { repository, route: "/reprise" });
    const user = userEvent.setup();
    const bucketOf = async (id: string) =>
      (await repository.listTasks()).find((task) => task.id === id)?.bucket;

    await user.click(await screen.findByRole("checkbox", { name: "À garder" }));
    await user.click(screen.getByRole("checkbox", { name: "Mettre de côté : À laisser" }));
    await user.click(screen.getByRole("button", { name: "Mettre 1 tâche de côté" }));
    await waitFor(async () => expect(await bucketOf(drop.id)).toBe("someday_maybe"));

    await user.click(await screen.findByRole("button", { name: "Reprendre 1 tâche" }));
    await waitFor(async () => expect(await bucketOf(drop.id)).toBe("next_action"));

    await user.click(screen.getByRole("button", { name: "Reprendre aujourd'hui" }));
    await waitFor(async () => {
      const settings = await repository.getSettings();
      expect(settings.repriseDoneOn).toBe(getTodayDate());
      expect(settings.todayPriorities.taskIds).toEqual([keep.id]);
    });
  });

  it("never reopens a task finished while the screen was open", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const drop = await repository.createTask({ title: "Finie entre-temps", bucket: "next_action" });
    await renderWithApp(<ReprisePage />, { repository, route: "/reprise" });
    const user = userEvent.setup();

    await user.click(
      await screen.findByRole("checkbox", { name: "Mettre de côté : Finie entre-temps" }),
    );
    await repository.completeTask(drop.id);
    await user.click(screen.getByRole("button", { name: "Mettre 1 tâche de côté" }));

    await waitFor(() =>
      expect(screen.queryByRole("checkbox", { name: "Finie entre-temps" })).not.toBeInTheDocument(),
    );
    const task = (await repository.listTasks({ includeCompleted: true })).find(
      ({ id }) => id === drop.id,
    );
    expect(task).toMatchObject({ status: "completed", bucket: drop.bucket });
  });
});
