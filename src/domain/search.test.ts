import type { DailyEntry } from "./types";
import { searchEverything } from "./search";
import type { Project, Task } from "./types";

const tasks = [
  { id: "t1", title: "Écrire au notaire", status: "active", bucket: "waiting_for" },
  { id: "t2", title: "Écrire le bilan", status: "completed", bucket: "next_action" },
] as Task[];
const projects = [{ id: "p1", title: "Écrire un livre", status: "active" }] as Project[];

describe("searchEverything", () => {
  it("ignores accents and case, and lists finished work after open work", () => {
    const hits = searchEverything(
      "ecrire",
      [{ to: "/journal", label: "Journal" }],
      projects,
      tasks,
    );

    expect(hits.map((hit) => hit.key)).toEqual(["p1", "t1", "t2"]);
    expect(hits[1]).toMatchObject({ to: "/waiting-for", focus: '[data-task-id="t1"]' });
  });

  it("finds pages, and waits for two characters", () => {
    const pages = [{ to: "/journal", label: "Journal" }];

    expect(searchEverything("j", pages, [], [])).toEqual([]);
    expect(searchEverything("jou", pages, [], [])[0]).toMatchObject({ to: "/journal" });
  });
});

describe("searchEverything in finished work and the journal", () => {
  it("finds completed tasks and journal notes", () => {
    const hits = searchEverything(
      "plombier",
      [],
      [],
      [{ id: "t", title: "Appeler le plombier", status: "completed", bucket: "inbox" } as Task],
      [
        {
          date: "2027-01-04",
          morningIntention: "",
          nightReflection: "Le plombier est venu.",
        } as DailyEntry,
      ],
    );

    expect(hits.map((hit) => [hit.kind, hit.to])).toEqual([
      ["done", "/terminees"],
      ["journal", "/journal"],
    ]);
  });
});
