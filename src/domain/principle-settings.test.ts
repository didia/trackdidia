import {
  computeDisciplineScore,
  createEmptyDailyEntry,
  findUnansweredPrincipleKeys,
} from "./daily-entry";
import {
  applyDefinitionSettings,
  metricDefinitions,
  metricsFor,
  principleDefinitions,
  principlesFor,
} from "./definitions";
import type { YearList } from "./types";

describe("applyDefinitionSettings", () => {
  afterEach(() => applyDefinitionSettings(undefined));

  it("renames, reorders and drops untracked principles from the score", () => {
    const entry = createEmptyDailyEntry("2027-01-04");
    entry.principleChecks.ecriture = true;

    applyDefinitionSettings({
      names: { ecriture: "Journal du matin" },
      order: ["ecriture"],
      hidden: principleDefinitions.map(({ key }) => key).filter((key) => key !== "ecriture"),
    });

    expect(principleDefinitions.map(({ label }) => label)).toEqual(["Journal du matin"]);
    expect(computeDisciplineScore(entry)).toBe(1);

    applyDefinitionSettings(undefined);
    expect(principleDefinitions).toHaveLength(14);
    expect(principleDefinitions[0].key).toBe("priereDuMatin");
    expect(principleDefinitions.find(({ key }) => key === "ecriture")?.label).toBe("Écriture");
  });

  it("keeps each year on its own list, with added principles and metrics", () => {
    const list: YearList = {
      principles: {
        names: {},
        order: [],
        hidden: [],
        added: [{ key: "custom_marche", label: "Marcher dehors" }],
      },
      metrics: {
        names: {},
        order: [],
        hidden: ["course"],
        added: [{ key: "custom_eau", label: "Verres d'eau" }],
      },
    };
    applyDefinitionSettings(undefined, { "2027": list }, "2027-01-04");

    expect(principlesFor("2027-01-04")).toHaveLength(15);
    expect(principlesFor("2026-12-31")).toHaveLength(14);
    expect(principlesFor("2028-01-01")).toHaveLength(15);
    expect(metricsFor("2027-01-04").map(({ key }) => key)).toContain("custom_eau");
    expect(metricDefinitions.map(({ key }) => key)).not.toContain("course");
    expect(metricsFor("2026-12-31").map(({ key }) => key)).toContain("course");

    // A day saved before the principle existed reads it as unanswered, not as answered.
    const entry = createEmptyDailyEntry("2027-01-04");
    delete (entry.principleChecks as Record<string, unknown>).custom_marche;
    expect(findUnansweredPrincipleKeys(entry)).toContain("custom_marche");
    entry.principleChecks.custom_marche = true;
    expect(computeDisciplineScore(entry)).toBeCloseTo(1 / 15);
  });
});
