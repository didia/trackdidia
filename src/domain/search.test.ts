import { searchEverything } from "./search";
import type { Project, Task } from "./types";

const tasks = [
  { id: "t1", title: "Écrire au notaire", status: "active", bucket: "waiting_for" },
  { id: "t2", title: "Écrire le bilan", status: "completed", bucket: "next_action" },
] as Task[];
const projects = [{ id: "p1", title: "Écrire un livre", status: "active" }] as Project[];

describe("searchEverything", () => {
  it("ignores accents and case, and skips finished work", () => {
    const hits = searchEverything(
      "ecrire",
      [{ to: "/journal", label: "Journal" }],
      projects,
      tasks,
    );

    expect(hits.map((hit) => hit.key)).toEqual(["p1", "t1"]);
    expect(hits[1]).toMatchObject({ to: "/waiting-for", focus: '[data-task-id="t1"]' });
  });

  it("finds pages, and waits for two characters", () => {
    const pages = [{ to: "/journal", label: "Journal" }];

    expect(searchEverything("j", pages, [], [])).toEqual([]);
    expect(searchEverything("jou", pages, [], [])[0]).toMatchObject({ to: "/journal" });
  });
});
