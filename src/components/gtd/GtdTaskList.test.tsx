import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";
import type { Task } from "../../domain/types";
import { ToastProvider, UNDO_WINDOW_MS } from "../../app/toast";
import { GtdTaskList, type GtdTaskListWorkspace } from "./GtdTaskList";

const now = "2026-03-01T10:00:00.000Z";

const buildTask = (id: string, overrides: Partial<Task> = {}): Task => ({
  id,
  title: `Task ${id}`,
  notes: "",
  status: "active",
  bucket: "next_action",
  contextIds: [],
  projectId: null,
  parentTaskId: null,
  scheduledFor: null,
  deadline: null,
  recurringTemplateId: null,
  recurrenceDueDate: null,
  isRecurringInstance: false,
  completedAt: null,
  recurrenceGroupId: null,
  pendingPastRecurrences: 0,
  plannedOrder: null,
  source: "manual",
  sourceExternalId: null,
  sourceUrl: null,
  createdAt: now,
  updatedAt: now,
  ...overrides,
});

const buildWorkspace = (overrides: Partial<GtdTaskListWorkspace> = {}): GtdTaskListWorkspace => ({
  contexts: [],
  projects: [],
  saveTask: vi.fn(async () => undefined),
  saveContext: vi.fn(async (context) => context),
  applyRecurringEditScope: vi.fn(async () => buildTask("x")),
  completeTask: vi.fn(async () => "ignored"),
  cancelTask: vi.fn(async () => undefined),
  clearPastRecurrences: vi.fn(async () => undefined),
  ...overrides,
});

describe("GtdTaskList", () => {
  it("routes card actions to the workspace handlers", async () => {
    const user = userEvent.setup();
    const workspace = buildWorkspace();
    render(<GtdTaskList tasks={[buildTask("a"), buildTask("b")]} workspace={workspace} />);

    await user.click(screen.getAllByRole("button", { name: "Terminée" })[1]);

    expect(workspace.completeTask).toHaveBeenCalledWith("b");
  });

  it("renders selection checkboxes only when a selection is provided", async () => {
    const user = userEvent.setup();
    const toggleTask = vi.fn();
    const tasks = [buildTask("a")];
    const workspace = buildWorkspace();
    const { rerender } = render(<GtdTaskList tasks={tasks} workspace={workspace} />);
    expect(screen.queryByRole("checkbox")).toBeNull();

    rerender(
      <GtdTaskList
        tasks={tasks}
        workspace={workspace}
        selection={{ isSelected: (id) => id === "a", toggleTask }}
      />,
    );
    const checkbox = screen.getByRole("checkbox");
    expect(checkbox).toBeChecked();
    await user.click(checkbox);
    expect(toggleTask).toHaveBeenCalledWith("a");
  });

  it("shows planned controls with first/last disabled states only when requested", () => {
    const tasks = [
      buildTask("a", { bucket: "planned", projectId: "project:p", plannedOrder: 1 }),
      buildTask("b", { bucket: "planned", projectId: "project:p", plannedOrder: 2 }),
    ];
    const workspace = buildWorkspace({
      promotePlannedTask: vi.fn(async () => undefined),
      movePlannedTask: vi.fn(async () => undefined),
    });
    const { rerender } = render(<GtdTaskList tasks={tasks} workspace={workspace} />);
    expect(screen.queryByRole("button", { name: /Monter/ })).toBeNull();

    rerender(<GtdTaskList tasks={tasks} workspace={workspace} showPlannedControls />);
    const up = screen.getAllByRole("button", { name: /Monter/ });
    expect(up[0]).toBeDisabled();
    expect(up[1]).toBeEnabled();
  });

  describe("with an undo window", () => {
    beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
    afterEach(() => vi.useRealTimers());

    const renderHosted = (workspace: GtdTaskListWorkspace) =>
      render(
        <ToastProvider>
          <GtdTaskList tasks={[buildTask("a"), buildTask("b")]} workspace={workspace} />
        </ToastProvider>,
      );

    it("hides a completed task at once and writes it after the window", async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const workspace = buildWorkspace();
      renderHosted(workspace);

      await user.click(screen.getAllByRole("button", { name: "Terminée" })[0]);

      expect(screen.queryByText("Task a")).not.toBeInTheDocument();
      expect(screen.getByRole("status")).toHaveTextContent("Fait : Task a");
      expect(workspace.completeTask).not.toHaveBeenCalled();

      await act(async () => {
        vi.advanceTimersByTime(UNDO_WINDOW_MS + 10);
      });
      expect(workspace.completeTask).toHaveBeenCalledTimes(1);
      expect(workspace.completeTask).toHaveBeenCalledWith("a");
    });

    it("puts a task back, and writes nothing, when the person undoes", async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const workspace = buildWorkspace();
      renderHosted(workspace);

      await user.click(screen.getAllByRole("button", { name: "Retirer" })[1]);
      expect(screen.queryByText("Task b")).not.toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Annuler" }));

      expect(screen.getByText("Task b")).toBeInTheDocument();
      await act(async () => {
        vi.advanceTimersByTime(UNDO_WINDOW_MS + 10);
      });
      expect(workspace.cancelTask).not.toHaveBeenCalled();
    });

    it("restores the task and says so when the write fails", async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const workspace = buildWorkspace({
        completeTask: vi.fn(async () => {
          throw new Error("disque plein");
        }),
      });
      renderHosted(workspace);

      await user.click(screen.getAllByRole("button", { name: "Terminée" })[0]);
      await act(async () => {
        vi.advanceTimersByTime(UNDO_WINDOW_MS + 10);
      });

      expect(screen.getByText("Task a")).toBeInTheDocument();
      expect(screen.getByRole("alert")).toHaveTextContent("Non enregistré");
    });

    it("keeps every pending removal undoable, however many there are", async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const tasks = ["a", "b", "c", "d", "e"].map((id) => buildTask(id));
      render(
        <ToastProvider>
          <GtdTaskList tasks={tasks} workspace={buildWorkspace()} />
        </ToastProvider>,
      );

      for (let index = 0; index < 5; index += 1) {
        await user.click(screen.getAllByRole("button", { name: "Terminée" })[0]);
      }

      expect(screen.getAllByRole("button", { name: "Annuler" })).toHaveLength(5);
    });

    it("moves keyboard focus to the next task when one leaves", async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      renderHosted(buildWorkspace());

      await user.click(screen.getAllByRole("button", { name: "Terminée" })[0]);
      await act(async () => {
        vi.advanceTimersByTime(50);
      });

      expect(document.activeElement).toBe(screen.getByText("Task b").closest("button"));
    });

    it("writes pending changes when the app is hidden or closed", async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const workspace = buildWorkspace();
      renderHosted(workspace);

      await user.click(screen.getAllByRole("button", { name: "Terminée" })[0]);
      await act(async () => {
        window.dispatchEvent(new Event("pagehide"));
      });

      expect(workspace.completeTask).toHaveBeenCalledTimes(1);
      expect(workspace.completeTask).toHaveBeenCalledWith("a");
    });
  });

  it("moves between rows and completes with the keyboard", async () => {
    const user = userEvent.setup();
    const workspace = buildWorkspace();
    render(<GtdTaskList tasks={[buildTask("a"), buildTask("b")]} workspace={workspace} />);
    const row = (title: string) => screen.getByText(title).closest("button") as HTMLElement;

    row("Task a").focus();
    await user.keyboard("j");
    expect(row("Task b")).toHaveFocus();
    await user.keyboard("k");
    expect(row("Task a")).toHaveFocus();
    await user.keyboard("{ArrowDown}e");

    expect(workspace.completeTask).toHaveBeenCalledWith("b");
  });
});

describe("GtdTaskList move confirmation", () => {
  it("says where a moved task went and can put it back", async () => {
    const user = userEvent.setup();
    const task = buildTask("a");
    const workspace = buildWorkspace();
    render(
      <ToastProvider>
        <GtdTaskList tasks={[task]} workspace={workspace} />
      </ToastProvider>,
    );

    await user.click(screen.getByRole("button", { name: /Task a/ }));
    await user.selectOptions(screen.getByLabelText("Liste"), "someday_maybe");
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));

    expect(await screen.findByText("Déplacée vers Un jour peut-être : Task a")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Annuler" }));
    expect(workspace.saveTask).toHaveBeenLastCalledWith(task);
  });
});
