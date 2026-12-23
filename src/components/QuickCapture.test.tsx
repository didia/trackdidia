import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { renderWithApp } from "../test/test-utils";
import { QuickCapture } from "./QuickCapture";

const inbox = async (repository: MemoryRepository) =>
  (await repository.listTasks({ bucket: "inbox" })).map((task) => task.title);

describe("QuickCapture", () => {
  const setup = async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await renderWithApp(<QuickCapture />, { repository });
    return { repository, user: userEvent.setup() };
  };

  it("opens with the shortcut, captures several items to the Inbox, closes with Escape", async () => {
    const { repository, user } = await setup();

    await user.keyboard("{Meta>}k{/Meta}");
    expect(screen.getByRole("dialog", { name: "Capturer une idée" })).toBeInTheDocument();
    await user.keyboard("Appeler le notaire{Enter}");
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Appeler le notaire"));
    await user.keyboard("Racheter des piles{Enter}");

    await waitFor(async () =>
      expect(await inbox(repository)).toEqual(
        expect.arrayContaining(["Appeler le notaire", "Racheter des piles"]),
      ),
    );
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("opens from the sidebar button and returns focus to it on close", async () => {
    const { user } = await setup();
    const opener = screen.getByRole("button", { name: /capturer/i });

    await user.click(opener);
    await user.keyboard("{Meta>}k{/Meta}");
    await user.click(screen.getByRole("button", { name: "Fermer" }));

    expect(opener).toHaveFocus();
  });

  it("renders the dialog in <body>, outside the sidebar's stacking context", async () => {
    const { user } = await setup();

    await user.keyboard("{Meta>}k{/Meta}");

    expect(screen.getByRole("dialog").parentElement?.parentElement).toBe(document.body);
  });

  it("finds an open task and closes on picking it", async () => {
    const { repository, user } = await setup();
    await repository.createTask({ title: "Appeler le notaire", bucket: "next_action" });

    await user.keyboard("{Meta>}k{/Meta}");
    await user.keyboard("notaire");
    await user.click(await screen.findByRole("button", { name: /appeler le notaire/i }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("schedules a line that ends with a date", async () => {
    const { repository, user } = await setup();

    await user.keyboard("{Meta>}k{/Meta}");
    await user.keyboard("Payer le loyer demain");
    expect(screen.getByText(/Payer le loyer → planifié/)).toBeInTheDocument();
    await user.keyboard("{Enter}");

    await waitFor(async () =>
      expect(await repository.listTasks({ bucket: "scheduled" })).toMatchObject([
        { title: "Payer le loyer" },
      ]),
    );
  });
});
