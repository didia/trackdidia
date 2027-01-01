import { describe, expect, it } from "vitest";
import { defaultAppSettings } from "./settings";
import { applyYearPlanSettings, parseYearPlanFile } from "./year-plan-file";

const content = {
  format: "trackdidia-year-plan",
  version: 1,
  year: 2027,
  principles: {
    added: [{ key: "custom_move", label: "Bouger" }],
    hidden: ["ecriture", "priereDuSoir"],
    order: ["custom_move"],
  },
  plan: {
    mission: "Tenir parole",
    commitments: [{ id: "move", label: "Bouger", keys: ["custom_move"] }],
    aims: [{ key: "priereDuSoir", months: [3] }],
    budget: [{ id: "job", label: "Emploi", hours: 40 }],
  },
  goals: [
    { id: "annual-goal:x", title: "But", measurementType: "binary", dimension: "intellectuelle" },
  ],
  weeks: [{ weekStartDate: "2027-01-03", lineId: "job", plannedHours: 20 }],
};
const settings = defaultAppSettings();
const parse = (change: object = {}) =>
  parseYearPlanFile(JSON.stringify({ ...content, ...change }), settings);
const error = (result: ReturnType<typeof parseYearPlanFile>) =>
  "error" in result ? result.error : null;

describe("year plan file", () => {
  it("refuses a file it cannot bring in whole", () => {
    expect(error(parseYearPlanFile("{", settings))).toBe("json");
    expect(error(parse({ version: 2 }))).toBe("format");
    expect(error(parse({ principles: {} }))).toBe("keys");
    expect(error(parse({ goals: [{ id: "x" }] }))).toBe("goals");
    expect(error(parse({ weeks: [{ weekStartDate: "2027-01-03", lineId: "?" }] }))).toBe("weeks");
  });

  it("takes from a goal only what a plan may set", () => {
    const [goal] = content.goals;
    const result = parse({
      goals: [{ ...goal, milestones: ["Revue", 3], evaluations: "x", status: "achieved" }],
    });
    if ("error" in result) throw new Error(result.error);
    expect(result.file.goals[0]).toMatchObject({
      status: "active",
      evaluations: {},
      milestones: [
        { id: "annual-goal:x:milestone:1", title: "Revue", completedAt: null, sortOrder: 0 },
      ],
    });
  });

  it("adds the year's plan and principles, leaves other years alone and never hides a read one", () => {
    const result = parse();
    if ("error" in result) throw new Error(result.error);
    const before = {
      ...settings,
      yearLists: {
        "2026": {
          principles: { names: {}, order: [], hidden: [], added: [] },
          metrics: { names: {}, order: [], hidden: [], added: [] },
        },
      },
    };
    const next = applyYearPlanSettings(before, result.file, { onlyPlanned: true });
    expect(next.yearPlans["2027"].mission).toBe("Tenir parole");
    expect(next.yearLists["2026"]).toBe(before.yearLists["2026"]);
    expect(next.yearLists["2027"].principles.hidden).toEqual(["ecriture"]);
    expect(
      applyYearPlanSettings(before, result.file, { onlyPlanned: false }).yearLists["2027"]
        .principles.hidden,
    ).toEqual([]);
    // Twice is once.
    expect(applyYearPlanSettings(next, result.file, { onlyPlanned: true })).toEqual(next);
  });
});
