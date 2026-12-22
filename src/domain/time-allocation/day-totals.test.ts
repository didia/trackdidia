import { describe, expect, it } from "vitest";
import { dayTotalsByProject, safeBlocks } from "./day-totals";
import { buildDayProposal } from "./engine";
import { dayInput, entry, PROJECTS, rows, rule, TEST_DATE } from "./test-fixtures";

const rules = [rule("domain", "github.com", "p-atlas")];

describe("day totals", () => {
  it("counts a block with a guess inside, but does not call it sure", () => {
    const proposal = buildDayProposal(
      dayInput({
        rows: [
          ...rows("09:00", 6, "github.com", "atlas pull request"),
          ...rows("09:30", 2, "unknown-tool", "untitled"),
          ...rows("09:40", 4, "github.com", "atlas pull request"),
        ],
        projects: PROJECTS,
        rules,
      }),
    );

    expect(proposal.blocks).toHaveLength(1);
    expect(proposal.blocks[0].confidence).toBe("high");
    expect(safeBlocks(proposal)).toEqual([]);
    expect(dayTotalsByProject(proposal, [])).toEqual([{ projectId: "p-atlas", minutes: 60 }]);
  });

  it("adds what is already confirmed for that day only", () => {
    const input = dayInput({
      rows: rows("09:00", 6, "github.com", "atlas pull request"),
      projects: PROJECTS,
      rules,
    });
    const proposal = buildDayProposal(input);
    const confirmed = entry(`${TEST_DATE}T20:00:00.000Z`, `${TEST_DATE}T20:45:00.000Z`, null);

    expect(safeBlocks(proposal)).toHaveLength(1);
    expect(dayTotalsByProject(proposal, [confirmed, { ...confirmed, date: "2026-11-09" }])).toEqual(
      [
        { projectId: null, minutes: 45 },
        { projectId: "p-atlas", minutes: 30 },
      ],
    );
  });
});
