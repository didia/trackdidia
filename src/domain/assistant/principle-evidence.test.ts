import { describe, expect, it } from "vitest";
import { createEmptyDailyEntry, updatePrinciple } from "../daily-entry";
import { applyDefinitionSettings, builtInNamedPrinciples } from "../definitions";
import type { Task } from "../types";
import { principleEvidence } from "./principle-evidence";

const task = (status: Task["status"]) => ({ id: status, status }) as Task;
const entry = () => createEmptyDailyEntry("2026-03-10");
const input = {
  entry: entry(),
  priorityTasks: [],
  sleepEnd: null,
  wakeTimeTarget: "",
  keys: builtInNamedPrinciples("2026-03-10"),
};
// Local time on purpose: the target is compared with the clock of this computer.
const wokeAt = (hours: number, minutes: number) =>
  new Date(2026, 2, 10, hours, minutes).toISOString();

describe("principleEvidence", () => {
  it("suggests nothing when the app knows nothing", () => {
    expect(principleEvidence(input)).toEqual({});
  });

  it("answers from the reflection, the priorities and the wake time", () => {
    const evidence = principleEvidence({
      ...input,
      entry: { ...entry(), nightReflection: "Une phrase." },
      priorityTasks: [task("completed"), task("active"), task("cancelled")],
      sleepEnd: wokeAt(6, 0),
      wakeTimeTarget: "06:00",
    });

    expect(evidence).toEqual({
      retroJournalier: { answer: true, reason: "reflectionWritten" },
      ecriture: { answer: true, reason: "reflectionWritten" },
      objectifsAtteints: { answer: false, reason: "prioritiesDone", done: 1, total: 2 },
      respectReveil: { answer: true, reason: "wokeAt", time: "06:00", target: "06:00" },
    });
  });

  it("says no to a late wake-up", () => {
    const evidence = principleEvidence({
      ...input,
      sleepEnd: wokeAt(6, 1),
      wakeTimeTarget: "06:00",
    });
    expect(evidence.respectReveil).toMatchObject({ answer: false, time: "06:01" });
  });

  it("leaves an answered principle alone", () => {
    const answered = updatePrinciple(entry(), "objectifsAtteints", false);
    expect(
      principleEvidence({ ...input, entry: answered, priorityTasks: [task("completed")] }),
    ).toEqual({});
  });

  it("never suggests anything about faith, family or a relationship", () => {
    const evidence = principleEvidence({
      ...input,
      entry: { ...entry(), nightReflection: "Une phrase.", morningIntention: "Une autre." },
      priorityTasks: [task("completed")],
      sleepEnd: wokeAt(5, 30),
      wakeTimeTarget: "06:00",
    });
    for (const key of [
      "priereDuMatin",
      "priereDuSoir",
      "respectDeVieCommeJesus",
      "tempsDeQualiteAvecEnfants",
      "attentionAMonEpouse",
      "oxytocineDuMatin",
    ] as const) {
      expect(evidence[key]).toBeUndefined();
    }
  });

  it("assumes nothing about a principle you renamed", () => {
    applyDefinitionSettings(
      { names: { ecriture: "Lecture" }, order: [], hidden: [] },
      {},
      "2026-03-10",
    );
    const keys = builtInNamedPrinciples("2026-03-10");
    applyDefinitionSettings(undefined, {}, "2026-03-10");

    expect(keys).not.toContain("ecriture");
    expect(
      principleEvidence({ ...input, keys, entry: { ...entry(), nightReflection: "Une phrase." } }),
    ).toEqual({ retroJournalier: { answer: true, reason: "reflectionWritten" } });
  });
});
