import { describe, expect, it } from "vitest";
import { computeGtdHealthFindings } from "../../domain/insights/gtd-health";
import type { Project, Task } from "../../domain/types";
import { buildIsoFromLocalDateAndTime } from "../date";

/** The AI snapshots rest on these six findings: the health report must not have moved them. */
const at = (date: string) => buildIsoFromLocalDateAndTime(date, "12:00") as string;

const task = (id: string, overrides: Partial<Task>): Task =>
  ({
    id,
    status: "active",
    bucket: "next_action",
    projectId: null,
    deadline: null,
    completedAt: null,
    createdAt: at("2026-03-10"),
    updatedAt: at("2026-03-10"),
    ...overrides,
  }) as Task;

describe("computeGtdHealthFindings", () => {
  it("keeps its six findings as they were", () => {
    const tasks = [
      task("inbox", { bucket: "inbox" }),
      task("planned", { bucket: "planned", projectId: "planned-only" }),
      task("stale", { updatedAt: at("2026-03-01") }),
      task("waiting", { bucket: "waiting_for", updatedAt: at("2026-02-01") }),
      task("overdue", { deadline: "2026-03-09" }),
      task("scheduled", { bucket: "scheduled" }),
      task("done", { status: "completed", completedAt: at("2026-03-08") }),
    ];
    const projects = [{ id: "planned-only", status: "active" } as Project];

    const findings = computeGtdHealthFindings(tasks, projects, at("2026-03-10"));

    expect(
      findings.map(({ kind, severity, value, sampleSize, taskIds, projectIds }) => ({
        kind,
        severity,
        value,
        sampleSize,
        taskIds,
        projectIds,
      })),
    ).toMatchInlineSnapshot(`
      [
        {
          "kind": "inbox_backlog",
          "projectIds": [],
          "sampleSize": 6,
          "severity": "watch",
          "taskIds": [
            "inbox",
          ],
          "value": 1,
        },
        {
          "kind": "projects_without_next_action",
          "projectIds": [
            "planned-only",
          ],
          "sampleSize": 1,
          "severity": "watch",
          "taskIds": [],
          "value": 1,
        },
        {
          "kind": "stale_next_actions",
          "projectIds": [],
          "sampleSize": 2,
          "severity": "watch",
          "taskIds": [
            "stale",
          ],
          "value": 1,
        },
        {
          "kind": "aging_waiting_for",
          "projectIds": [],
          "sampleSize": 1,
          "severity": "watch",
          "taskIds": [
            "waiting",
          ],
          "value": 1,
        },
        {
          "kind": "overdue_deadlines",
          "projectIds": [],
          "sampleSize": 1,
          "severity": "watch",
          "taskIds": [
            "overdue",
          ],
          "value": 1,
        },
        {
          "kind": "scheduled_vs_completed_ratio",
          "projectIds": [],
          "sampleSize": 2,
          "severity": "info",
          "taskIds": [
            "scheduled",
            "done",
          ],
          "value": 1,
        },
      ]
    `);
  });
});
