import { describe, expect, it } from "vitest";
import type { Task } from "../../domain/types";
import { groupFocusTasks } from "./task-picker";

const task = (id: string, title: string, scheduledFor: string | null = null) =>
  ({ id, title, scheduledFor, deadline: null }) as Task;

const tasks = [
  task("a", "Écrire la revue"),
  task("b", "Appeler la banque", "2027-01-04"),
  task("c", "Ranger", "2027-02-01"),
];

describe("groupFocusTasks", () => {
  it("puts what is due today first", () => {
    const groups = groupFocusTasks(tasks, "", "2027-01-05", "");

    expect(groups.today.map((item) => item.id)).toEqual(["b"]);
    expect(groups.other.map((item) => item.id)).toEqual(["a", "c"]);
  });

  it("searches without accents and keeps the selected task", () => {
    const groups = groupFocusTasks(tasks, "ecrire", "2027-01-05", "c");

    expect(groups.other.map((item) => item.id)).toEqual(["a", "c"]);
    expect(groups.today).toEqual([]);
  });
});
