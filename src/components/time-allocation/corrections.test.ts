// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildDayProposal } from "../../domain/time-allocation/engine";
import { dayInput, rows } from "../../domain/time-allocation/test-fixtures";
import { matchersFor } from "./corrections";

describe("rule matchers", () => {
  it("offers a private conversation by name, never by its hashed key", () => {
    const [line] = buildDayProposal(
      dayInput({ rows: rows("09:00", 3, "Slack", "Priya Quill (DM) - Example Co - Slack") }),
    ).review;
    expect(matchersFor(line)).toEqual([
      { field: "channel", pattern: "priya quill" },
      { field: "app", pattern: "slack" },
      { field: "title", pattern: "Priya Quill (DM) - Example Co - Slack" },
    ]);
  });
});
