import { describe, expect, it } from "vitest";
import { monthlyStepProposals, weeklyStepProposals } from "./review-drafts";
import type { AssistantAction, AssistantRequest, AssistantRun } from "./types";

const action = (id: string, runId: string, request: AssistantRequest) =>
  ({ id, runId, request, status: "proposed" }) as AssistantAction;
const run = (id: string, kind: AssistantRun["kind"], scopeKey: string) =>
  ({ id, kind, scopeKey }) as AssistantRun;

const cover: AssistantRequest = {
  type: "cover_overspending",
  monthKey: "2026-03",
  fromCategoryId: "category:a",
  toCategoryId: "category:b",
};

describe("where a proposal waits in a review", () => {
  const runs = [run("w", "weekly", "2026-03-01"), run("m", "monthly", "2026-02")];
  const actions = [
    action("bilan", "w", {
      type: "draft_note",
      target: { review: "weekly", weekStart: "2026-03-01", section: "bilan" },
      text: "a",
    }),
    action("kickoff", "w", {
      type: "draft_note",
      target: { review: "weekly", weekStart: "2026-03-08", section: "dimanche" },
      text: "b",
    }),
    action("objective", "w", {
      type: "add_weekly_objective",
      weekStart: "2026-03-08",
      title: "c",
    }),
    action("cover", "w", cover),
    action("budget", "m", cover),
  ];
  const ids = (list: AssistantAction[]) => list.map((item) => item.id);

  it("puts drafts in their section, the week to come on Sunday and money in the budget", () => {
    const step = (section: "bilan" | "budget" | "dimanche") =>
      ids(weeklyStepProposals(actions, runs, "2026-03-01", section));

    expect(step("bilan")).toEqual(["bilan"]);
    expect(step("budget")).toEqual(["cover"]);
    expect(step("dimanche")).toEqual(["kickoff", "objective"]);
  });

  it("puts the monthly run's money in the finances step", () => {
    expect(ids(monthlyStepProposals(actions, runs, "2026-02", "finances"))).toEqual(["budget"]);
    expect(ids(monthlyStepProposals(actions, runs, "2026-02", "bilan"))).toEqual([]);
  });
});
