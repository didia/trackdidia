import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { renderWithApp } from "../test/test-utils";
import { CompletedPage } from "./CompletedPage";

const seed = async () => {
  const repository = new MemoryRepository();
  await repository.initialize();
  const first = await repository.createTask({ title: "Payer Hydro", bucket: "next_action" });
  const second = await repository.createTask({ title: "Appeler Paul", bucket: "next_action" });
  await repository.createTask({ title: "Encore ouverte", bucket: "next_action" });
  await repository.completeTask(first.id);
  await repository.completeTask(second.id);
  return repository;
};

describe("CompletedPage", () => {
  it("lists and searches finished tasks only", async () => {
    const user = userEvent.setup();
    await renderWithApp(<CompletedPage />, { repository: await seed() });

    expect(await screen.findByText("Payer Hydro")).toBeInTheDocument();
    expect(screen.queryByText("Encore ouverte")).not.toBeInTheDocument();

    await user.type(screen.getByLabelText("Chercher dans les tâches terminées"), "paul");
    expect(screen.queryByText("Payer Hydro")).not.toBeInTheDocument();
    expect(screen.getByText("Appeler Paul")).toBeInTheDocument();
  });

  it("redoes a task as a new Next Action and leaves the finished one alone", async () => {
    const user = userEvent.setup();
    const repository = await seed();
    await renderWithApp(<CompletedPage />, { repository });

    await user.click(await screen.findByRole("button", { name: "Refaire Payer Hydro" }));

    await waitFor(async () => {
      const all = await repository.listTasks({ includeCompleted: true });
      expect(
        all
          .filter((task) => task.title === "Payer Hydro")
          .map((task) => task.status)
          .sort(),
      ).toEqual(["active", "completed"]);
    });
  });
});
