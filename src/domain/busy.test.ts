import { describe, expect, it } from "vitest";
import { defaultBusyTimes, mergeBusyRanges, normalizeBusyTimes } from "./busy";

const range = (start: string, end: string) => ({
  start: `2026-03-02T${start}:00.000Z`,
  end: `2026-03-02T${end}:00.000Z`,
});

describe("busy times", () => {
  it("sorts and joins overlapping or touching ranges", () => {
    expect(
      mergeBusyRanges([
        range("13:00", "14:00"),
        range("09:00", "10:00"),
        range("10:00", "10:30"),
        range("09:30", "09:45"),
        range("15:00", "15:00"),
      ]),
    ).toEqual([range("09:00", "10:30"), range("13:00", "14:00")]);
  });

  it("reads anything unexpected as not connected", () => {
    expect(normalizeBusyTimes(undefined)).toEqual(defaultBusyTimes());
    expect(
      normalizeBusyTimes({ state: "yes", ranges: [{ start: "a", end: "b" }], calendarIds: [1] }),
    ).toEqual(defaultBusyTimes());
  });
});
