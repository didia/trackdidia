import { beforeEach, describe, expect, it } from "vitest";
import {
  EVENING_TIMINGS_KEY,
  noteEveningActivity,
  noteEveningClosed,
  readEveningTimings,
} from "./evening-timing";

describe("evening timing storage", () => {
  beforeEach(() => localStorage.clear());

  it("notes a start and a closing", () => {
    noteEveningActivity("2026-03-02", "2026-03-02T20:30:00.000Z");
    noteEveningClosed("2026-03-02", "2026-03-02T20:32:00.000Z");

    expect(readEveningTimings()).toEqual([
      {
        date: "2026-03-02",
        openedAt: "2026-03-02T20:30:00.000Z",
        seenAt: "2026-03-02T20:30:00.000Z",
        closedAt: "2026-03-02T20:32:00.000Z",
      },
    ]);
  });

  it("reads nothing from a value it cannot understand", () => {
    localStorage.setItem(EVENING_TIMINGS_KEY, "{");
    expect(readEveningTimings()).toEqual([]);
  });
});
