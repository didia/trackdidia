// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildDayProposal } from "./engine";
import { buildEntryDrafts } from "./drafts";
import { agreementRate, EVALUATION_TARGET, evaluateDay } from "./evaluate";
import { dayInput, rows, rule, TEST_ZONE } from "./test-fixtures";
import { resolveWallTime } from "./timezone";
import type { AllocationDayInput, TimeEntry } from "./types";

/** A day whose "truth" is what the user confirmed: wall-time ranges per project. */
const confirmedDay = (
  date: string,
  ranges: [string, string, string | null, Record<string, number>][],
): TimeEntry[] =>
  ranges.map(([from, to, projectId, signals]) => {
    const instant = (time: string) =>
      new Date(resolveWallTime(`${date}T${time}:00`, TEST_ZONE).earlier).toISOString();
    return {
      id: `entry:${date}:${from}`,
      date,
      startAt: instant(from),
      endAt: instant(to),
      projectId,
      taskId: null,
      kind: projectId ? "work" : "ignored",
      reason: "manual",
      reasonDetail: "",
      confidence: "high",
      signals,
      evidence: null,
      batchId: `batch:${date}`,
      createdAt: instant(to),
      updatedAt: instant(to),
    };
  });

const dayRows = (date: string) => [
  ...rows("09:00", 6, "linear.app", "ATL-12 Sync", { date }),
  ...rows("09:30", 6, "Slack", "client-room (Channel) - Example Co - Slack", { date }),
  ...rows("10:00", 4, "Claude", "No Details", { date }),
  ...rows("10:20", 2, "linear.app", "ATL-13", { date }),
  ...rows("11:00", 6, "github.com", "Pull Request #3 · demo-org/borealis", { date }),
  ...rows("13:00", 4, "youtube.com", "Music", { date, category: "Video" }),
];

const truth = (date: string): TimeEntry[] =>
  confirmedDay(date, [
    ["09:00", "09:30", "p-ic", { "domain:linear.app": 1800 }],
    ["09:30", "10:00", "p-atlas", { "channel:client-room": 1800 }],
    ["10:00", "10:30", "p-ic", { "domain:linear.app": 600 }],
    ["11:00", "11:30", "p-borealis", { "repo:borealis": 1800 }],
  ]);

describe("evaluation bench", () => {
  const history = ["2026-11-02", "2026-11-03", "2026-11-04"].flatMap(truth);
  const inputs: AllocationDayInput[] = ["2026-11-05", "2026-11-06"].map((date) =>
    dayInput({
      date,
      rows: dayRows(date),
      rules: [rule("domain", "linear.app", "p-ic")],
      history: [...history, ...truth(date)],
      entries: truth(date),
    }),
  );

  it("replays confirmed days and reaches the 80 % target on a synthetic week", () => {
    const results = inputs.map(evaluateDay);
    expect(results.every((day) => day.totalSlots === 24)).toBe(true);
    expect(agreementRate(results)).toBeGreaterThanOrEqual(EVALUATION_TARGET);
  });

  it("does not let a day vouch for itself", () => {
    const [input] = inputs;
    const alone = evaluateDay({
      ...input,
      rules: [],
      projects: input.projects,
      history: truth(input.date),
    });
    expect(alone.agreeingSlots).toBeLessThan(alone.totalSlots / 2);
  });

  it("agrees completely with a day confirmed from its own proposal", () => {
    const [input] = inputs;
    const drafts = buildEntryDrafts(buildDayProposal({ ...input, entries: [] }), {
      keepEvidence: false,
    });
    const entries = drafts.map((draft, index) => ({
      ...draft,
      id: `e${index}`,
      batchId: "b",
      createdAt: draft.startAt,
      updatedAt: draft.startAt,
    }));
    expect(agreementRate([evaluateDay({ ...input, entries })])).toBe(1);
  });

  it("reports nothing to compare as null", () => {
    expect(agreementRate([])).toBeNull();
  });
});
