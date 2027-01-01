import { describe, expect, it } from "vitest";
import { normalizeYearPlan } from "../../domain/commitments";
import {
  createEmptyDailyEntry,
  updatePrinciple,
  updatePrincipleDetail,
} from "../../domain/daily-entry";
import { diffDailyEntry } from "../../domain/field-patch";
import type { DailyEntry } from "../../domain/types";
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
});
