// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildEntryDrafts } from "./drafts";
import { buildDayProposal } from "./engine";
import { dayInput, entry, rows, rule } from "./test-fixtures";
import type { AllocationDayInput } from "./types";

const DM = "Priya Quill (DM) - Example Co - Slack";
const UNMARKED = "Slack | Priya Quill | Example Co";

/** What outlives the title retention. */
const stored = (input: AllocationDayInput) =>
  buildEntryDrafts(buildDayProposal(input), { keepEvidence: false });

const expectNoName = (input: AllocationDayInput, reasonDetail: string) => {
  const drafts = stored(input);
  expect(drafts).toHaveLength(1);
  expect(drafts[0].reasonDetail).toBe(reasonDetail);
  expect(drafts[0].evidence).toBeNull();
  expect(JSON.stringify(drafts).toLowerCase()).not.toMatch(/priya|quill/);
};

describe("what a confirmed private conversation leaves behind", () => {
  it("learns from the hashed key without storing the name", () => {
    const first = stored(
      dayInput({
        rows: rows("09:00", 3, "Slack", DM),
        rules: [rule("channel", "priya quill", "p-ic")],
      }),
    );
    expect(first[0].reasonDetail).toBe("conversation privée");
    const [key] = Object.keys(first[0].signals);
    expect(key).toMatch(/^channel:private:/);

    const history = [
      entry("2026-11-09T14:00:00.000Z", "2026-11-09T15:00:00.000Z", "p-atlas", { [key]: 3600 }),
    ];
    const input = dayInput({ rows: rows("09:00", 3, "Slack", DM), history });
    expect(buildDayProposal(input).blocks[0]).toMatchObject({
      projectId: "p-atlas",
      reason: "history",
      reasonDetail: "conversation privée",
    });
    expectNoName(input, "conversation privée");
  });

  it("stores no name through channel, keyword or rule reasons", () => {
    expectNoName(
      dayInput({
        rows: rows("09:00", 3, "Slack", UNMARKED),
        projects: [{ id: "p-person", title: "Priya Quill", status: "active" }],
      }),
      "conversation privée",
    );
    expectNoName(
      dayInput({
        rows: rows("09:00", 3, "Slack", DM),
        tasks: [{ id: "t1", title: "Coach Priya Quill", notes: "", projectId: "p-atlas" }],
        dayTaskIds: ["t1"],
      }),
      "mots-clés",
    );
    expectNoName(
      dayInput({ rows: rows("09:00", 3, "Slack", DM), rules: [rule("title", "Priya", "p-ic")] }),
      "title",
    );
    for (const field of ["title", "channel"] as const) {
      expectNoName(
        dayInput({
          rows: rows("09:00", 3, "Slack", DM),
          rules: [rule(field, "priya quill", null, { action: "ignore" })],
        }),
        field === "title" ? "title" : "conversation privée",
      );
    }
  });
});
