import { describe, expect, it } from "vitest";
import { createEmptyDailyEntry } from "./daily-entry";
import { findDailyTruths, MIN_DAYS_PER_SIDE } from "./daily-truth";

const day = (prayed: boolean, wrote: boolean) => {
  const entry = createEmptyDailyEntry("2027-01-01");
  entry.principleChecks.priereDuMatin = prayed;
  entry.principleChecks.ecriture = wrote;
  return entry;
};

describe("findDailyTruths", () => {
  const many = (count: number, prayed: boolean, wrote: boolean) =>
    Array.from({ length: count }, () => day(prayed, wrote));

  it("reports a gap once both sides have enough days", () => {
    const truths = findDailyTruths([
      ...many(MIN_DAYS_PER_SIDE, true, true),
      ...many(MIN_DAYS_PER_SIDE, false, false),
    ]);

    expect(truths[0]).toMatchObject({ withShare: 1, withoutShare: 0 });
  });

  it("stays quiet with too few days or no real gap", () => {
    expect(
      findDailyTruths([
        ...many(MIN_DAYS_PER_SIDE - 1, true, true),
        ...many(MIN_DAYS_PER_SIDE, false, false),
      ]),
    ).toEqual([]);
    expect(
      findDailyTruths([
        ...many(MIN_DAYS_PER_SIDE, true, true),
        ...many(MIN_DAYS_PER_SIDE, false, true),
      ]).map((truth) => truth.key),
    ).not.toContain("priereDuMatin");
  });
});
