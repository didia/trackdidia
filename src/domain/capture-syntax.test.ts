import { parseCapture } from "./capture-syntax";

const projects = [
  { id: "p1", name: "Maison neuve" },
  { id: "p2", name: "Mariage" },
];
const contexts = [{ id: "c1", name: "@téléphone" }];
// A Tuesday.
const read = (line: string) => parseCapture(line, "2026-12-22", projects, contexts);

describe("parseCapture", () => {
  it("reads a project, a context and a date, leaving a clean title", () => {
    expect(read("Appeler le notaire #maisonneuve @telephone lundi")).toEqual({
      title: "Appeler le notaire",
      project: projects[0],
      contexts: [contexts[0]],
      date: "2026-12-28",
    });
  });

  it("keeps in the title what it cannot resolve", () => {
    // "ma" starts two projects.
    expect(read("Voir #ma @inconnu").title).toBe("Voir #ma @inconnu");
    expect(read("Demain matin appeler").date).toBeNull();
    expect(read("demain")).toMatchObject({ title: "demain", date: null });
  });

  it("understands relative and numbered dates", () => {
    expect(read("A aujourd'hui").date).toBe("2026-12-22");
    expect(read("A après-demain").date).toBe("2026-12-24");
    expect(read("A dans 3 jours").date).toBe("2026-12-25");
    expect(read("A mardi").date).toBe("2026-12-29");
    expect(read("A le 05/01").date).toBe("2027-01-05");
    expect(read("A le 31/02").date).toBeNull();
  });
});
