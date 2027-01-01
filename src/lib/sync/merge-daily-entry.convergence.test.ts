import { describe, expect, it } from "vitest";
import {
  createEmptyDailyEntry,
  updatePrinciple,
  updatePrincipleDetail,
} from "../../domain/daily-entry";
import { diffDailyEntry } from "../../domain/field-patch";
import type { DailyEntry } from "../../domain/types";
import { createSyncHarness, type SyncDevice } from "./test-support/two-device-harness";

const DATE = "2027-01-04";
const KEY = "priereDuSoir";

const read = async (device: SyncDevice) =>
  (await device.repo.getDailyEntry(DATE)) ?? createEmptyDailyEntry(DATE);

const write = async (device: SyncDevice, change: (entry: DailyEntry) => DailyEntry) => {
  const entry = await read(device);
  await device.repo.patchDailyEntry(DATE, diffDailyEntry(entry, change(entry)));
  device.clock.advance();
};

const skip = (entry: DailyEntry) => updatePrinciple(entry, KEY, "not_applicable");
const yes = (entry: DailyEntry) => updatePrinciple(entry, KEY, true);
const no = (entry: DailyEntry) => updatePrinciple(entry, KEY, false);
const why = (entry: DailyEntry) => updatePrincipleDetail(entry, KEY, { reason: "voyage" });

describe("a principle answer and its not-applicable flag", () => {
  it.each([
    ["yes after not applicable", [skip, "A"], [yes, "B"], true, null],
    ["not applicable after yes", [yes, "B"], [skip, "A"], null, { notApplicable: true }],
    ["no after not applicable", [skip, "A"], [no, "B"], false, null],
    ["not applicable after no", [no, "B"], [skip, "A"], null, { notApplicable: true }],
  ] as const)("keeps one decision: %s", async (_name, first, second, check, detail) => {
    for (const reversed of [false, true]) {
      const sim = await createSyncHarness(["A", "B"]);
      const [a, b] = sim.devices;
      await write(a, (entry) => ({ ...entry, morningIntention: "x" }));
      await sim.syncAll("personal");
      a.clock.advance();
      b.clock.set(a.clock.now);
      for (const [change, on] of [first, second]) {
        const device = on === "A" ? a : b;
        await write(device, change);
        a.clock.set(Math.max(a.clock.now, b.clock.now));
        b.clock.set(a.clock.now);
      }
      if (reversed) await sim.exchange(b, a, "personal");
      else await sim.exchange(a, b, "personal");
      await sim.syncAll("personal");
      await sim.expectConverged("personal");
      for (const device of [a, b]) {
        const entry = await read(device);
        expect(entry.principleChecks[KEY]).toBe(check);
        expect(entry.principleDetails?.[KEY] ?? null).toEqual(detail);
      }
    }
  });

  it("lets a reason added after the other answer keep the principle skipped", async () => {
    const sim = await createSyncHarness(["A", "B"]);
    const [a, b] = sim.devices;
    await write(a, skip);
    b.clock.set(a.clock.now);
    await write(b, yes);
    a.clock.set(b.clock.now);
    await write(a, why);
    await sim.syncAll("personal");
    await sim.expectConverged("personal");
    for (const device of [a, b]) {
      const entry = await read(device);
      expect(entry.principleChecks[KEY]).toBeNull();
      expect(entry.principleDetails?.[KEY]).toEqual({ notApplicable: true, reason: "voyage" });
    }
  });
});
