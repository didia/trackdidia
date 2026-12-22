import { describe, expect, it } from "vitest";
import type { Task } from "../types";
import { describeAction } from "./describe";
import type { AssistantAction } from "./types";

const action = (overrides: Partial<AssistantAction>): AssistantAction =>
  ({
    entityId: "task:1",
    changes: null,
    request: { type: "complete_task", taskId: "task:1", expectedUpdatedAt: "" },
    ...overrides,
  }) as AssistantAction;

const task = { id: "task:1", title: "Ranger", status: "active", bucket: "inbox" } as Task;

describe("describeAction", () => {
  it("shows what a waiting change would do to the current task", () => {
    expect(describeAction(action({}), task)).toEqual({
      subject: "Ranger",
      lines: [{ field: "status", before: "active", after: "completed" }],
    });
    expect(
      describeAction(
        action({
          request: {
            type: "update_task",
            taskId: "task:1",
            expectedUpdatedAt: "",
            changes: { title: "Ranger", bucket: "next_action" },
          },
        }),
        task,
      ).lines,
    ).toEqual([{ field: "bucket", before: "inbox", after: "next_action" }]);
  });

  it("lists what a new task was given, its title being the subject", () => {
    expect(
      describeAction(
        action({
          request: { type: "add_task", task: { title: "Appeler", deadline: "2026-03-01" } },
        }),
        null,
      ),
    ).toEqual({
      subject: "Appeler",
      lines: [
        { field: "bucket", after: "inbox" },
        { field: "deadline", after: "2026-03-01" },
      ],
    });
  });

  it("reads what happened from the journal once applied", () => {
    const applied = action({
      changes: [
        {
          table: "gtd_tasks",
          id: "task:1",
          before: { status: "active" },
          after: { status: "completed" },
        },
      ],
    });
    expect(describeAction(applied, null).lines).toEqual([
      { field: "status", before: "active", after: "completed" },
    ]);
  });
});
