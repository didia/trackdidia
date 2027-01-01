import { describe, expect, it } from "vitest";
import { createEmptyAnnualGoal } from "../../domain/annual-goals";
import { normalizeYearPlan, stampAfter } from "../../domain/commitments";
import {
  createEmptyDailyEntry,
  updatePrinciple,
  updatePrincipleDetail,
} from "../../domain/daily-entry";
import { yearListFor } from "../../domain/definitions";
import { diffDailyEntry } from "../../domain/field-patch";
import type { DailyEntry, YearList } from "../../domain/types";
import { encodeHlc } from "./hlc";
import { mergeSettingEntry } from "./merge-entity";
import { SETTINGS_REGISTRY, type SettingRule } from "./registry";
import {
  createSyncHarness,
  readConflicts,
  type SyncDevice,
  type SyncHarness,
} from "./test-support/two-device-harness";

const DATE = "2027-01-04";
const KEY = "priereDuSoir";

const read = async (device: SyncDevice) =>
  (await device.repo.getDailyEntry(DATE)) ?? createEmptyDailyEntry(DATE);

const write = async (device: SyncDevice, change: (entry: DailyEntry) => DailyEntry) => {
  const entry = await read(device);
  await device.repo.patchDailyEntry(DATE, diffDailyEntry(entry, change(entry)));
};

const skip = (entry: DailyEntry) => updatePrinciple(entry, KEY, "not_applicable");
const yes = (entry: DailyEntry) => updatePrinciple(entry, KEY, true);
const no = (entry: DailyEntry) => updatePrinciple(entry, KEY, false);
const clear = (entry: DailyEntry) => updatePrinciple(entry, KEY, null);
const why = (entry: DailyEntry) => updatePrincipleDetail(entry, KEY, { reason: "voyage" });

/** Lets the next write on any laptop be later than everything written so far. */
const tick = (sim: SyncHarness) => {
  const now = Math.max(...sim.devices.map(({ clock }) => clock.now)) + 60_000;
  for (const device of sim.devices) device.clock.set(now);
};

/** A day both laptops already have, then each change on its laptop, one after the other. */
const harness = async (names: string[]) => {
  const sim = await createSyncHarness(names);
  await write(sim.devices[0], (entry) => ({ ...entry, morningIntention: "x" }));
  await sim.syncAll("personal");
  tick(sim);
  return sim;
};

const expectDay = async (sim: SyncHarness, check: boolean | null, skipped: boolean) => {
  await sim.expectConverged("personal");
  for (const device of sim.devices) {
    const entry = await read(device);
    expect(entry.principleChecks[KEY]).toBe(check);
    expect(entry.principleDetails?.[KEY]?.notApplicable === true).toBe(skipped);
  }
};

describe("a principle decision across laptops", () => {
  it.each([
    ["yes after not applicable", skip, yes, true, false],
    ["not applicable after yes", yes, skip, null, true],
    ["no after not applicable", skip, no, false, false],
    ["not applicable after no", no, skip, null, true],
  ] as const)("keeps the later one: %s", async (_name, first, second, check, skipped) => {
    for (const reversed of [false, true]) {
      const sim = await harness(["A", "B"]);
      const [a, b] = sim.devices;
      await write(a, first);
      tick(sim);
      await write(b, second);
      if (reversed) await sim.exchange(b, a, "personal");
      else await sim.exchange(a, b, "personal");
      await sim.syncAll("personal");
      await expectDay(sim, check, skipped);
    }
  });

  it("logs the decision that was replaced", async () => {
    const sim = await harness(["A", "B"]);
    const [a, b] = sim.devices;
    await write(a, skip);
    tick(sim);
    await write(b, yes);
    await sim.syncAll("personal");
    expect(await readConflicts(a)).not.toEqual([]);
  });

  it("does not depend on the order three laptops deliver a cleared skip", async () => {
    for (const clearFirst of [false, true]) {
      const sim = await harness(["A", "B", "C"]);
      const [a, b, c] = sim.devices;
      await write(a, yes);
      tick(sim);
      await write(b, skip);
      const skipped = await b.repo.getDailyEntry(DATE);
      expect(skipped?.principleDetails?.[KEY]?.notApplicable).toBe(true);
      if (!clearFirst) await sim.exchange(b, c, "personal");
      tick(sim);
      await write(b, clear);
      await sim.exchange(b, c, "personal");
      await sim.exchange(a, c, "personal");
      await sim.syncAll("personal");
      await sim.syncAll("personal");
      await expectDay(sim, null, false);
    }
  });

  it("keeps the skip and its reason whatever the other laptop noted beside a miss", async () => {
    const sim = await harness(["A", "B"]);
    const [a, b] = sim.devices;
    await write(a, no);
    await sim.syncAll("personal");
    tick(sim);
    await write(b, (entry) => why(skip(entry)));
    tick(sim);
    // A still shows the miss and only writes when to start again.
    await write(a, (entry) => updatePrincipleDetail(entry, KEY, { resume: "demain" }));
    await sim.syncAll("personal");
    await expectDay(sim, null, true);
    for (const device of sim.devices) {
      expect((await read(device)).principleDetails?.[KEY]).toEqual({
        notApplicable: true,
        reason: "voyage",
        resume: "demain",
      });
    }
  });

  it("is not blanked by the first save of the same day on another laptop", async () => {
    const sim = await createSyncHarness(["A", "B"]);
    const [a, b] = sim.devices;
    await write(a, (entry) => ({
      ...why(skip(entry)),
      metrics: { ...entry.metrics, marche: 8000 },
    }));
    tick(sim);
    await write(b, (entry) => updatePrinciple(entry, "priereDuMatin", true));
    await sim.syncAll("personal");
    await sim.syncAll("personal");
    await expectDay(sim, null, true);
    for (const device of sim.devices) {
      const entry = await read(device);
      expect(entry.metrics.marche).toBe(8000);
      expect(entry.principleChecks.priereDuMatin).toBe(true);
      expect(entry.principleDetails?.[KEY]?.reason).toBe("voyage");
    }
  });
});

describe("a plan imported on two laptops", () => {
  const goal = createEmptyAnnualGoal({
    id: "annual-goal:x",
    title: "But",
    dimension: "intellectuelle",
    measurementType: "numeric",
    manualCurrentValue: 0,
    milestones: [{ id: "m1", title: "Revue", completedAt: null, sortOrder: 0 }],
  });
  const week = {
    weekStartDate: "2027-01-03",
    lineId: "job",
    plannedHours: 10,
    actualHours: null,
    promisedResult: "Livrer",
    done: null,
    blocker: "",
    nextAction: "",
    updatedAt: "",
  };
  /** Sync is on before the file is imported, as on a laptop that already syncs. */
  const laptops = async () => {
    const sim = await createSyncHarness(["A", "B"]);
    await sim.syncAll("personal");
    return sim;
  };
  const importOn = async (device: SyncDevice) => {
    await device.repo.createAnnualGoalIfAbsent(goal);
    await device.repo.createWeeklyCommitmentIfAbsent(week);
  };

  it.each([
    ["after the edits", false],
    ["before the edits", true],
  ])("keeps what was edited when the second import comes %s", async (_name, early) => {
    const sim = await laptops();
    const [a, b] = sim.devices;
    await importOn(a);
    if (early) {
      tick(sim);
      await importOn(b);
    }
    tick(sim);
    await a.repo.saveAnnualGoal({
      ...goal,
      title: "But revu",
      manualCurrentValue: 25,
      status: "achieved",
      milestones: [{ ...goal.milestones[0], completedAt: "2027-02-01" }],
    });
    await a.repo.patchWeeklyCommitment("2027-01-03", "job", {
      plannedHours: 15,
      promisedResult: "Livrer le tout",
    });
    if (!early) {
      tick(sim);
      await importOn(b);
    }
    await sim.syncAll("personal");
    await sim.syncAll("personal");
    await sim.expectConverged("personal");
    for (const device of sim.devices) {
      expect(await device.repo.listAnnualGoals()).toMatchObject([
        {
          title: "But revu",
          manualCurrentValue: 25,
          status: "achieved",
          milestones: [{ completedAt: "2027-02-01" }],
        },
      ]);
      expect(await device.repo.listWeeklyCommitments("2027-01-03")).toMatchObject([
        { plannedHours: 15, promisedResult: "Livrer le tout" },
      ]);
      expect(await readConflicts(device)).toEqual([]);
    }
  });

  it("keeps the progress of a goal imported again after both laptops saw it deleted", async () => {
    const sim = await laptops();
    const [a, b] = sim.devices;
    await importOn(a);
    await sim.syncAll("personal");
    tick(sim);
    await a.repo.deleteAnnualGoal(goal.id);
    tick(sim);
    await sim.syncAll("personal");
    tick(sim);
    await importOn(a);
    tick(sim);
    await a.repo.saveAnnualGoal({ ...goal, manualCurrentValue: 25 });
    tick(sim);
    await b.repo.createAnnualGoalIfAbsent(goal);
    await sim.syncAll("personal");
    await sim.syncAll("personal");
    await sim.expectConverged("personal");
    for (const device of sim.devices) {
      expect(await device.repo.listAnnualGoals()).toMatchObject([{ manualCurrentValue: 25 }]);
    }
  });

  // [who recorded the progress, who imports again, whether the delete was synced first]. Progress
  // from one laptop imported again on the other is left to the conservative heuristic, which
  // cannot tell whether that progress had been seen.
  it.each([
    ["A", "A", true],
    ["A", "A", false],
    ["A", "B", true],
    ["B", "B", true],
  ] as const)(
    "reports nothing lost: progress on %s, imported again on %s, delete synced first %s",
    async (recorder, importer, syncedFirst) => {
      const sim = await laptops();
      const [a, b] = sim.devices;
      const byName = { A: a, B: b };
      await importOn(a);
      await sim.syncAll("personal");
      tick(sim);
      await byName[recorder].repo.saveAnnualGoal({
        ...goal,
        manualCurrentValue: 25,
        milestones: [{ ...goal.milestones[0], completedAt: "2027-02-01" }],
      });
      await sim.syncAll("personal");
      tick(sim);
      await a.repo.deleteAnnualGoal(goal.id);
      if (syncedFirst) await sim.syncAll("personal");
      tick(sim);
      expect(await byName[importer].repo.createAnnualGoalIfAbsent(goal)).toBe(true);
      await sim.syncAll("personal");
      await sim.syncAll("personal");
      await sim.expectConverged("personal");
      for (const device of sim.devices) {
        expect(await device.repo.listAnnualGoals()).toMatchObject([
          { manualCurrentValue: 0, milestones: [{ completedAt: null }] },
        ]);
        expect(await readConflicts(device)).toEqual([]);
      }
    },
  );

  it("still reports progress that the laptop deleting and importing again had not seen", async () => {
    const sim = await laptops();
    const [a, b] = sim.devices;
    await importOn(a);
    await sim.syncAll("personal");
    tick(sim);
    await b.repo.saveAnnualGoal({ ...goal, manualCurrentValue: 25 });
    tick(sim);
    await a.repo.deleteAnnualGoal(goal.id);
    tick(sim);
    await importOn(a);
    await sim.syncAll("personal");
    await sim.syncAll("personal");
    await sim.expectConverged("personal");
    expect(await readConflicts(b)).not.toEqual([]);
  });

  it("keeps progress recorded by a laptop whose clock is behind after a second import", async () => {
    const sim = await laptops();
    const [a, b] = sim.devices;
    await importOn(a);
    await sim.syncAll("personal");
    tick(sim);
    await a.repo.deleteAnnualGoal(goal.id);
    await sim.syncAll("personal");
    b.clock.set(a.clock.now - 120_000);
    await b.repo.createAnnualGoalIfAbsent(goal);
    await b.repo.saveAnnualGoal({ ...goal, manualCurrentValue: 25 });
    await a.repo.createAnnualGoalIfAbsent(goal);
    await sim.syncAll("personal");
    await sim.syncAll("personal");
    await sim.expectConverged("personal");
    for (const device of sim.devices) {
      expect(await device.repo.listAnnualGoals()).toMatchObject([{ manualCurrentValue: 25 }]);
    }
  });

  it("does not bring back a goal deleted on the other laptop", async () => {
    const sim = await laptops();
    const [a, b] = sim.devices;
    await importOn(a);
    await sim.syncAll("personal");
    tick(sim);
    await a.repo.deleteAnnualGoal(goal.id);
    tick(sim);
    await sim.syncAll("personal");
    await sim.syncAll("personal");
    expect(await b.repo.listAnnualGoals()).toEqual([]);
  });

  it("keeps a milestone removed by deleting and recreating the goal", async () => {
    const sim = await laptops();
    const [a, b] = sim.devices;
    await a.repo.saveAnnualGoal(goal);
    await sim.syncAll("personal");
    tick(sim);
    await a.repo.deleteAnnualGoal(goal.id);
    tick(sim);
    await a.repo.saveAnnualGoal({ ...goal, milestones: [] });
    await sim.syncAll("personal");
    await sim.syncAll("personal");
    expect((await b.repo.listAnnualGoals())[0]?.milestones).toEqual([]);
  });
});

describe("what two laptops write separately", () => {
  it("keeps the results of a week row when the other one plans it", async () => {
    const sim = await harness(["A", "B"]);
    const [a, b] = sim.devices;
    await a.repo.patchWeeklyCommitment("2027-01-03", "job", { actualHours: 30, done: true });
    tick(sim);
    await b.repo.createWeeklyCommitmentIfAbsent({
      weekStartDate: "2027-01-03",
      lineId: "job",
      plannedHours: 20,
      actualHours: null,
      promisedResult: "",
      done: null,
      blocker: "",
      nextAction: "",
      updatedAt: "",
    });
    await sim.syncAll("personal");
    await sim.expectConverged("personal");
    for (const device of sim.devices) {
      expect(await device.repo.listWeeklyCommitments("2027-01-03")).toMatchObject([
        { plannedHours: 20, actualHours: 30, done: true },
      ]);
    }
    tick(sim);
    await b.repo.patchWeeklyCommitment("2027-01-03", "job", { done: null });
    await sim.syncAll("personal");
    expect(await a.repo.listWeeklyCommitments("2027-01-03")).toMatchObject([
      { done: null, actualHours: 30 },
    ]);
  });

  it("keeps the plan of each year", async () => {
    const sim = await harness(["A", "B"]);
    const [a, b] = sim.devices;
    const add = (device: SyncDevice, year: string, mission: string) =>
      device.repo.updateSettings((current) => ({
        ...current,
        yearPlans: {
          ...current.yearPlans,
          [year]: { ...normalizeYearPlan({ mission }), updatedAt: `${year}-${mission}` },
        },
      }));
    await add(a, "2027", "a");
    tick(sim);
    await add(b, "2028", "b");
    await sim.syncAll("personal");
    await sim.syncAll("personal");
    for (const device of sim.devices) {
      const { yearPlans } = await device.repo.getSettings();
      expect(yearPlans["2027"].mission).toBe("a");
      expect(yearPlans["2028"].mission).toBe("b");
    }
  });

  const writePlan = (device: SyncDevice, year: string, mission: string, now: string) =>
    device.repo.updateSettings((current) => ({
      ...current,
      yearPlans: {
        ...current.yearPlans,
        [year]: {
          ...normalizeYearPlan({ mission }),
          updatedAt: stampAfter(current.yearPlans[year]?.updatedAt, now),
        },
      },
    }));

  it("settles a year the same way whatever order three laptops meet in", async () => {
    const missions: string[] = [];
    for (const otherFirst of [false, true]) {
      const sim = await harness(["A", "B", "C"]);
      const [a, b, c] = sim.devices;
      const now = "2027-01-01T10:00:00.000Z";
      await writePlan(a, "2027", "a", now);
      tick(sim);
      await writePlan(b, "2027", "b", now);
      tick(sim);
      await writePlan(c, "2028", "c", now);
      // Either A and B meet first, or A hears from C (the later setting clock) before meeting B.
      if (otherFirst) await sim.exchange(c, a, "personal");
      else await sim.exchange(b, a, "personal");
      await sim.syncAll("personal");
      await sim.syncAll("personal");
      await sim.expectConverged("personal");
      missions.push((await a.repo.getSettings()).yearPlans["2027"].mission);
    }
    expect(missions[0]).toBe(missions[1]);
  });

  it("keeps an edit made after a plan was received, by a laptop whose clock is behind", async () => {
    const sim = await harness(["A", "B"]);
    const [a, b] = sim.devices;
    await writePlan(a, "2027", "a", "2027-01-01T10:00:00.000Z");
    await sim.syncAll("personal");
    tick(sim);
    await writePlan(b, "2027", "b", "2027-01-01T09:59:59.000Z");
    await sim.syncAll("personal");
    await sim.syncAll("personal");
    for (const device of sim.devices) {
      expect((await device.repo.getSettings()).yearPlans["2027"].mission).toBe("b");
    }
  });

  it("does not let a list copied from the year before beat an edit of the year", async () => {
    const sim = await harness(["A", "B"]);
    const [a, b] = sim.devices;
    /** What the list editor writes: the list in force for the year, with one part changed. */
    const edit = (
      device: SyncDevice,
      year: string,
      part: "principles" | "metrics",
      hidden: string,
    ) =>
      device.repo.updateSettings((current) => {
        const base = yearListFor(current.yearLists, year, current.principles);
        return {
          ...current,
          yearLists: {
            ...current.yearLists,
            [year]: {
              ...base,
              [part]: { ...base[part], hidden: [hidden] },
              [`${part}UpdatedAt`]: stampAfter(
                base[`${part}UpdatedAt`],
                new Date(device.clock.now).toISOString(),
              ),
            },
          },
        };
      });
    await edit(a, "2027", "principles", "apprentissage");
    tick(sim);
    await edit(b, "2026", "principles", "ecriture");
    await edit(b, "2027", "metrics", "marche");
    await sim.syncAll("personal");
    await sim.syncAll("personal");
    await sim.expectConverged("personal");
    for (const device of sim.devices) {
      const year = (await device.repo.getSettings()).yearLists["2027"];
      expect(year.principles.hidden).toEqual(["apprentissage"]);
      expect(year.metrics.hidden).toEqual(["marche"]);
    }
  });

  it("does not let a definition copied from the year before beat the year's own", async () => {
    const sim = await harness(["A", "B"]);
    const [a, b] = sim.devices;
    const save = (device: SyncDevice, year: string, change: (base: YearList) => YearList) =>
      device.repo.updateSettings((current) => ({
        ...current,
        yearLists: {
          ...current.yearLists,
          [year]: change(yearListFor(current.yearLists, year, current.principles)),
        },
      }));
    const define = (label: string, at: string) => (base: YearList) => ({
      ...base,
      principles: {
        ...base.principles,
        added: [{ key: "custom_x" as const, label, updatedAt: at }],
      },
      principlesUpdatedAt: at,
    });
    await save(a, "2027", define("of 2027", "2027-01-01T01"));
    tick(sim);
    await save(b, "2026", define("of 2026", "2027-01-01T02"));
    await save(b, "2027", (base) => ({ ...base, metricsUpdatedAt: "2027-01-01T03" }));
    await sim.syncAll("personal");
    await sim.syncAll("personal");
    await sim.expectConverged("personal");
    for (const device of sim.devices) {
      const { yearLists } = await device.repo.getSettings();
      expect(yearLists["2027"].principles.added.map(({ label }) => label)).toEqual(["of 2027"]);
    }
  });

  it("changes nothing when the same year list arrives again", () => {
    const list = {
      names: {},
      order: [],
      hidden: [],
      added: [
        { key: "custom_z", label: "Z" },
        { key: "custom_a", label: "A" },
      ],
    };
    const value = { "2027": { principles: list, metrics: { ...list, added: [] } } };
    const result = mergeSettingEntry(
      SETTINGS_REGISTRY.yearLists as Exclude<SettingRule, { merge: "device" }>,
      { value, clock: null },
      { value: structuredClone(value), rowHlc: encodeHlc(1, 0, "peer") },
    );
    expect(result.valueChanged).toBe(false);
  });

  it("keeps the later definition of a principle whatever order three laptops meet in", async () => {
    for (const newFirst of [false, true]) {
      const sim = await harness(["A", "B", "C"]);
      const [a, b, c] = sim.devices;
      const define = (device: SyncDevice, added: object[], at: string) =>
        device.repo.updateSettings((current) => {
          const base = yearListFor(current.yearLists, "2027", current.principles);
          return {
            ...current,
            yearLists: {
              ...current.yearLists,
              "2027": {
                ...base,
                principles: { ...base.principles, added: added as never },
                principlesUpdatedAt: at,
              },
            },
          };
        });
      const entry = (label: string, updatedAt: string) => ({
        key: "custom_x",
        label,
        updatedAt,
      });
      await define(a, [entry("old", "2027-01-01T01")], "2027-01-01T01");
      await define(b, [entry("new", "2027-01-01T02")], "2027-01-01T02");
      await define(c, [], "2027-01-01T03");
      await sim.exchange(newFirst ? b : a, c, "personal");
      await sim.exchange(newFirst ? a : b, c, "personal");
      await sim.syncAll("personal");
      await sim.syncAll("personal");
      await sim.expectConverged("personal");
      for (const device of sim.devices) {
        const { yearLists } = await device.repo.getSettings();
        expect(yearLists["2027"].principles.added.map(({ label }) => label)).toEqual(["new"]);
      }
    }
  });

  it.each(["metrics", "principles"] as const)(
    "keeps a plan's own principle when the other laptop later changes the %s",
    async (kind) => {
      const sim = await harness(["A", "B"]);
      const [a, b] = sim.devices;
      const change = (device: SyncDevice, part: typeof kind, value: object, now: string) =>
        device.repo.updateSettings((current) => {
          const base = yearListFor(current.yearLists, "2027", current.principles);
          return {
            ...current,
            yearLists: {
              ...current.yearLists,
              "2027": {
                ...base,
                [part]: { ...base[part], ...value },
                [`${part}UpdatedAt`]: now,
              },
            },
          };
        });
      const added = [{ key: "custom_x", label: "Bouger" }];
      await change(a, "principles", { added }, "2027-01-01T10:00:00.000Z");
      tick(sim);
      const hidden = kind === "metrics" ? ["marche"] : ["ecriture"];
      await change(b, kind, { hidden }, "2027-01-01T11:00:00.000Z");
      await sim.syncAll("personal");
      await sim.syncAll("personal");
      await sim.expectConverged("personal");
      for (const device of sim.devices) {
        const list = (await device.repo.getSettings()).yearLists["2027"];
        expect(list.principles.added).toMatchObject(added);
        expect(list[kind].hidden).toEqual(hidden);
      }
    },
  );
});
