import { computeDisciplineScore, createEmptyDailyEntry } from "./daily-entry";
import { applyPrincipleSettings, principleDefinitions } from "./definitions";

describe("applyPrincipleSettings", () => {
  afterEach(() => applyPrincipleSettings(undefined));

  it("renames, reorders and drops untracked principles from the score", () => {
    const entry = createEmptyDailyEntry("2027-01-04");
    entry.principleChecks.ecriture = true;

    applyPrincipleSettings({
      names: { ecriture: "Journal du matin" },
      order: ["ecriture"],
      hidden: principleDefinitions.map(({ key }) => key).filter((key) => key !== "ecriture"),
    });

    expect(principleDefinitions.map(({ label }) => label)).toEqual(["Journal du matin"]);
    expect(computeDisciplineScore(entry)).toBe(1);

    applyPrincipleSettings(undefined);
    expect(principleDefinitions).toHaveLength(14);
    expect(principleDefinitions[0].key).toBe("priereDuMatin");
    expect(principleDefinitions.find(({ key }) => key === "ecriture")?.label).toBe("Écriture");
  });
});
