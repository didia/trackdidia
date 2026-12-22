import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useGtdWorkspace } from "../../app/use-gtd";
import { MemoryRepository } from "../../lib/storage/memory-repository";
import { renderWithApp } from "../../test/test-utils";
import { ClarifyInbox } from "./ClarifyInbox";

const Harness = () => {
  const workspace = useGtdWorkspace();
  const tasks = workspace.tasks.filter((task) => task.bucket === "inbox");
  return workspace.loading ? null : (
    <ClarifyInbox tasks={tasks} workspace={workspace} onClose={() => undefined} />
  );
};

describe("ClarifyInbox", () => {
  it("decides one item at a time with a key and moves to the next", async () => {
    const user = userEvent.setup();
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.createTask({ title: "Premier", bucket: "inbox" });
    await repository.createTask({ title: "Second", bucket: "inbox" });

    await renderWithApp(<Harness />, { repository });

    const first = await screen.findByRole("heading", { level: 2 });
    const firstTitle = first.textContent ?? "";
    await user.keyboard("n");
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 2 })).not.toHaveTextContent(firstTitle),
    );
    await user.keyboard("u");
    expect(await screen.findByText("Inbox vide")).toBeInTheDocument();

    const tasks = await repository.listTasks();
    const decided = tasks.filter((task) => ["Premier", "Second"].includes(task.title));
    expect(decided.map((task) => task.bucket).sort()).toEqual(["next_action", "someday_maybe"]);
  });
});
